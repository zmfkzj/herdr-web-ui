# Inline images in the terminal

This concerns images inside **Terminal**, not chat attachments, image review or `/gui view` RDP.

## What works

Pictures that pi draws inline in its TUI — the images of **tool results** (`read` of an image,
`generate_image`, MCP or any tool that returns an image block) — also appear inline in the browser
terminal, at the same cells, on this PC and on remote PCs. This needs the pi images extension's
terminal references (below); without them the terminal behaves as before.

Pictures the user pastes (the images extension's preview above the editor, and its `pasted-images`
entry once the message is sent) appear the same way: the extension draws them natively and names
them by their file (`file:` refs, below). A click on any of these pictures opens it in the image
viewer the chat uses (ImageLightbox): enlarge, download, and pi's image comments (ImageReview).

Not covered: images of other programs (any Kitty/SIXEL/iTerm2 output that is not pi's), images of
nested tool calls, and other agents (omp, Claude, Codex...).

## Why it needs a marker

herdr 0.9.5 does not forward graphics. `herdr terminal attach` re-renders the pane as cells, cursor
and OSC 8 hyperlinks ([`render.rs`](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless/render.rs#L760-L811),
[`render_ansi.rs`](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/render_ansi.rs)); Kitty
uploads and placements reach only herdr's own client (reproduced: `scripts/terminal-image-diagnostic.ts`
still exits 2), and xterm.js 5.5 has no Kitty renderer. Switching pi to iTerm2 or SIXEL does not help
(not runtime-verified: herdr's terminal keeps Kitty state only). herdr itself is unchanged.

What herdr does keep is OSC 8. Measured on an isolated herdr 0.9.5 through the server's WebSocket
and a `MachineRelay` (byte-identical): a custom-scheme link on a single blank cell keeps its exact
cell, moves with scrolling, herdr's scrollback view, a resize redraw and a re-attach, and goes with
`clear`; URIs up to ~2 KiB pass (2026 characters kept, 2116 dropped).

## The contract (v1, agreed with the pi images extension)

On each row of a native image except the first (a one-row image: on its only row), the extension
writes one cell right of the image (column `left + c`): U+2800 inside an OSC 8 link

```text
ESC ] 8 ; ; x-pi-image:v1?s=<pct(pi session id)>&ref=<pct("pi:<toolCallId>:<n>")>&h=<32 hex>&c=<cols>&r=<rows>&y=<row> ESC \  U+2800  ESC ] 8 ; ; ESC \
```

`pct` is RFC 3986 percent-encoding: `encodeURIComponent`, plus `!'()*`, which it leaves raw. So the
query holds only unreserved characters, `%`, `:`, `=` and `&`; a `|` travels as `%7C`. `toolCallId`
is the id pi stored for the call, whole and opaque: providers choose it, and pi keeps OpenAI
Responses ids (OpenAI, Codex, Copilot and others) as `<call_id>|<item id>`, such as
`call_…|fc_…` or `toolu_…|fc_…`. Any id of 1–1024 printable ASCII characters other than space is
taken (no control character, no non-ASCII); `n` is the digits after the last colon, so an id may
hold colons. `n` counts the tool result's image blocks with base64 data and type
png/jpeg/gif/webp; `h` is the first 32 hex digits of the SHA-256 of those decoded bytes. The URI is
at most 512 characters, which bounds a marker's id further: an id too long to fit gets no marker
(and no image in the terminal), though the chat still serves it. The marker holds no URL or pixels.

A picture pi drew from a file rather than a tool result (a pasted image) is named
`ref=<pct("file:<absolute path>")>` instead (`parsePiFileRef`): a POSIX or Windows-drive absolute path
of at most 1024 characters, no control character and no `.`/`..` segment; `h` is the digest of the
bytes the extension drew. The image endpoint serves a `file:` ref only for a marker's session- and
digest-bound read (never by ref alone, as the chat's reads are): the pane must run pi on that session
now, the file must be a regular file of at most 8 MiB whose bytes are PNG, JPEG, GIF or WebP (typed by
those bytes), and its bytes must have digest `h`, so a file changed or removed since pi drew it shows
nothing. A watching device is refused it like any file read. A path whose marker would pass 512
characters gets no marker; the extension then draws the text-cell preview instead. Native Kitty output is otherwise unchanged; the first image row carries no marker because
pi's fullscreen mode puts a cropped image line there.

`packages/protocol/terminal-images.ts` parses it strictly (six keys once each, pi's session-id rule, the ref
grammar of the image endpoint, 1–1000 cells); anything else is no marker. Such links are swallowed
like other links this app cannot open, so they are never drawn as links. The image endpoint, the
chat's tool images and a pi tool's whole output take the same id rule (`parsePiImageRef`,
`isPiToolCallId`) and compare the id whole; other agents keep their own, narrower refs.

## What the browser does

`apps/web/src/lib/terminalImages.ts`, wired in `PaneTerminal.tsx`:

- **Which cells are markers.** herdr's attach stream only places the cursor (`CSI row;col H`), sets
  styles and modes, erases (`CSI 2 J` on a full frame) and writes cells; a cell whose text, style or
  link changed is written again, with its link or without one. Measured on herdr 0.9.5
  (`scripts/terminal-image-attach-probe.ts`): a marker cell rewritten as the same U+2800 without the
  link comes as `ESC]8;;ESC\` (the previous link ended), `CSI 9;15 H`, the style and a bare U+2800.
  So a cell is a marker exactly when the last print over it was the single character printed
  first under a marker link. The browser follows the parser as it writes: an OSC 8 opens or ends
  the current link; each print covers the cells between the cursor before and after it, which stop
  being markers, except a lone cell printed first under a fresh marker link, which becomes one.
  Erases are caught by the cell no longer showing U+2800. Anything that moves rows or shifts cells
  (a scroll from a line feed or a wrapping print, `IND`/`NEL`/`RI`, `SU`/`SD`, `IL`/`DL`,
  `ICH`/`DCH`) forgets the markers it may have moved; RIS, a pane switch, a resize and a buffer switch
  forget them all, until herdr's next frame writes them again. At most 2048 marker cells are kept.
  A U+2800 still showing where the marker was proves nothing.
- **Fail closed.** xterm.js 5.5 has no public print hook, so the browser wraps that terminal's own
  `InputHandler.print` (`followTerminalWrites`; the parser calls it through the instance, and the
  wrapper is removed on dispose). Where that internal is missing (another xterm build), no image is
  drawn. The marker link itself never reaches xterm (it is swallowed like other links this app cannot
  open), so it is neither underlined nor clickable.
- **Placement.** Cells of one footprint (`left = x - c`, `top = y - row`) form a placement; the same
  picture can stand in two places. An image shows on the rows that carry its marker and on the row
  above the first of them (the image line), unless that row's marker cell shows a bare U+2800 (a
  marker overwritten there). A picture scrolled off the top or cropped by pi shows only its visible
  rows; a row whose marker was overwritten is not drawn, and the rows around it are drawn apart.
- The image is fetched from **the terminal's own PC and pane** (never from the marker):
  `GET /api[/machines/<id>]/pane/conversation/image?pane_id=…&ref=…&session=<s>&digest=<h>`. The server
  answers only when the pane runs pi now, its transcript header id is `s`, `ref` resolves on the
  active branch, and the bytes' digest is `h`; it echoes `x-herdr-pi-session` and sends `no-store`.
  The browser draws nothing without that echo (an older remote bridge), for another MIME type, over
  8 MiB, over 4096×4096 pixels or 8192 per side (read from the header before decoding), or when
  decoding fails. Two images load at a time; 32 decoded images / 48 MiB are cached per terminal,
  never evicting one on screen. A missing image is asked again after 1, 4 and 15 s (pi may draw a
  result before writing it); a refused one is not, so a forged marker costs one request.
- Images are drawn in a layer inside `.xterm-screen`, clipped to it, below xterm's IME helpers, with
  `pointer-events: none` except on the drawn pictures; each keeps its aspect ratio from the top left
  of its `c × r` cells.
- **Opening a picture.** A click on a drawn picture (any visible row of it, the image line and a
  one-row image included) opens it in the image viewer over the page; a press there starts no
  terminal selection, and the wheel still scrolls the terminal. The viewer is named by the server
  URL the chat uses, never the terminal's decoded copy: a tool image by
  `pane/conversation/image?pane_id&ref` (comments take it as a conversation source), a pasted
  picture by `fs/file?path&pane_id` (as an `@path` mention; comments take it as a file source). The
  comment button shows for a pi pane on an interactive device; feedback goes to the message draft,
  never sent automatically, and the pane switches to its chat lens to show it in the message box. Another pane or PC closes what was open. The
  attach stream stays the only source of the screen: `scrollback: 0`, no `pane.read` rebuild, no
  file or URL reads, and ACKs are never held for an image.

Limits: the browser's cell aspect differs from the one pi assumed, so a picture can leave a margin
in its cells. After pi quits, markers it leaves on screen keep their images while this page has them
(as a native terminal keeps the Kitty image); a reload then finds no pi session and draws nothing
there. Images appear once pi's extension has indexed the result; a just-finished result can take a
second. The marker tracking relies on herdr never scrolling the attach stream (measured on 0.9.5;
any scroll makes it forget, so another herdr that scrolled would hide images until its next frame,
not show stale ones).

## Setup

1. **Web UI / bridge (this repository):** rebuild and restart the server you run (`bun run build`,
   then your usual `bun run start` or service restart; nothing restarts automatically). Remote PCs
   need a bridge bundle built from this branch (see [Remote PCs](remote-pcs.md)); an upstream
   `remote-v29` bundle ignores `session`/`digest`, sends no echo, and its pane shows no images. A
   remote PC resolves its images itself, so a fix to the id rule reaches it only with a new bridge:
   `bun run build:remote <target>` on the connection server, then update that PC's bridge
   (`POST /api/machines/<id>/update-bridge` with `{ "feature": "pi-visual" }`, which installs over the same version).
2. **Pi on every PC (local and remote) where images should show:** pi 1.3.x and the pi images
   extension with terminal references (`oh-my-pi-extensions/images`, `src/terminal-refs.ts`, from
   its commit d264707). It writes markers only when pi uses Kitty images inside a herdr pane
   (`TERM_PROGRAM=herdr`); `PI_IMAGES_TERMINAL_REFS=0` turns it off, `=1` forces it on (still Kitty
   only). A pi session started before the extension was installed loads it on restart or `/reload`.
   Pasted pictures need a version of the extension that names them by `file:` refs (`markFileImage`);
   an older one keeps its text-cell previews, which do not open on click.
   herdr's pi integration (installed by herdr) must report the session, as it does for Chat. That
   extension already escapes `|`; an id with `!'()*` gets a marker only from a version that escapes
   those too (RFC 3986). Ids such as `call_…|fc_…` need no extension update and no pi restart:
   images that came up blank for them show once this server (and a remote PC's bridge) runs the
   fixed build.
3. herdr: unchanged (0.9.5 verified).

## Checks

- `bun test packages/protocol/terminal-images.test.ts apps/web/src/lib/terminalImages.test.ts`: contract parsing, forged
  and oversized markers, placement, clipping and split rows, loader limits, retries and PC/pane keys;
  marker tracking on a real (headless) xterm 5.5: overwrites by a bare U+2800, another link or a run,
  erase, scroll, inserted characters and reset; and herdr 0.9.5's own captured attach bytes for a
  marker rewritten without its link, fed whole and one character per write.
- `apps/host/agents/pi/pi.contract.test.ts`, `apps/host/agents/pi/pi.test.ts`, `apps/host/routes/machine-proxy.test.ts`: session/digest
  binding, a reused tool call id in another session, the echo through a PC's proxy; provider ids
  (`call_…|fc_…`, `toolu_…|fc_…`, punctuation, quotes and backslashes, the 1024-character bound)
  for the chat's images and whole output and for a marker's read, here and through a PC.
- `bun run check run bun scripts/terminal-image-attach-probe.ts`: captures what herdr sends for
  markers drawn, rewritten bare and restored (server WebSocket and a loopback relay), and what the
  tracking makes of it.
- End to end, with a real pi and the extension (both read-only), an isolated herdr and Chromium:

  ```sh
  PI_IMAGES_EXTENSION=/path/to/oh-my-pi-extensions/images/src/index.ts \
    bun run check run --build bun scripts/terminal-image-regression.ts   # PI_TUI_MODE=regular too
  ```

  It checks pixels and placement against the marker cells locally and through a remote PC's bridge
  (a loopback fake SSH forward, not a real SSH host), after resize, scroll, reload and a dropped
  socket; then, after pi quits, overwrites one image's marker cells with a bare U+2800 (the glyph
  stays, the image and its pixels go, the others stay), overwrites another's middle marker (it is
  drawn in two parts), writes the markers again (the image is back); removal on `clear`; forged
  markers; a later session reusing a tool call id; and that herdr's attach stream never scrolled or
  shifted cells in the whole run. Screenshots and `result.json` go to `TERMINAL_IMAGE_EVIDENCE_DIR`.
- End to end for the ids providers give, with pi started fresh at its default image width and the
  extension loaded as an installed package:

  ```sh
  PI_IMAGES_PACKAGE=/path/to/oh-my-pi-extensions \
    bun run check run --build bun scripts/terminal-image-provider-regression.ts   # PI_TUI_MODE=regular too
  ```

  The model is simulated (a loopback server speaking the OpenAI Responses stream with a dummy key,
  `scripts/fixtures/responses-provider.ts`); pi itself builds and stores the ids `call_…|fc_…` and
  `toolu_…|fc_…` while its `read` tool opens a PNG and a JPEG. With the browser on the terminal
  before the reads, it checks pixels and placement locally and through a remote PC's bridge (loopback
  fake SSH), the chat's images and whole output for those ids, and the pictures again after pi's
  `/reload` plus a read after it. `PI_IMAGES_PUNCTUATION=1` also expects an id with `!'()*` to draw
  (an extension that escapes them); otherwise it must draw nothing.
- `scripts/terminal-image-diagnostic.ts` still documents that raw Kitty bytes never reach the attach
  stream (exit 2 is the expected result on herdr 0.9.5).
