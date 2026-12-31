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
viewer the chat uses: enlarge, download, and Pi's image comments.

Not covered: images of other programs (any Kitty/SIXEL/iTerm2 output that is not pi's), images of
nested tool calls, and other agents (omp, Claude, Codex...).

## Why it needs a marker

herdr 0.9.5 does not forward graphics. `herdr terminal attach` re-renders the pane as cells, cursor
and OSC 8 hyperlinks ([`render.rs`](https://github.com/herdrdev/herdr/blob/v0.9.5/src/server/headless/render.rs#L760-L811),
[`render_ansi.rs`](https://github.com/herdrdev/herdr/blob/v0.9.5/src/protocol/render_ansi.rs)); Kitty
uploads and placements reached only herdr's own client in that version. The new browser terminal
uses libghostty and can draw native graphics when a runtime forwards them. Marker pictures are
separate: they also work when the attachment carries no graphics payload at all.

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
grammar of the image endpoint, 1–1000 cells); anything else is no marker. The terminal keeps
the link on its cell but never treats this scheme as a clickable URL. The image endpoint, the
chat's tool images and a pi tool's whole output take the same id rule (`parsePiImageRef`,
`isPiToolCallId`) and compare the id whole; other agents keep their own, narrower refs.

## What the browser does

`apps/web/client/terminal/box.ts` watches the pane list for the same owner as the image viewer.
Only an interactive, live Pi pane in the PC-served browser gets a layer. It supports this PC
(`""`) and one paired PC (`/pc/<encoded id>`). Nested PCs, invalid addresses and a remote `local`
are not mapped to a different PC. Explicitly disabling terminal pictures disables these too.

- **Which cells are markers.** `packages/terminal/index.ts` and `terminalImages.ts` watch OSC 8
  without consuming it. The hook is installed only for Pi. libghostty keeps the current link on
  the cell, including in scrollback. Once a marker passes, the layer reads the visible rows after
  output, resize and scrolling. If the first screen arrived before Pi was reported, the layer
  checks that screen too. A lone linked U+2800 is required: two adjacent blanks under the same
  link are not markers. At most 2,048 marker cells are read.
- **Invalidation.** Overwriting a marker with a bare U+2800 or another link removes it even
  though the glyph is unchanged. Erasing removes it; scrolling, inserting cells and reflow move
  it with its row. The resize paint comparison includes the marker links. A replacement screen,
  server or pane change, leaving Pi or closing the terminal drops the old layer, cancels its
  requests and releases its blob URLs. A late response cannot put back an erased image.
- **Placement.** Cells of one footprint (`left = x - c`, `top = y - row`) form a placement; the same
  picture can stand in two places. An image shows on the rows that carry its marker and on the row
  above the first of them (the image line), unless that row's marker cell shows a bare U+2800 (a
  marker overwritten there). A picture scrolled off the top or cropped by pi shows only its visible
  rows; a row whose marker was overwritten is not drawn, and the rows around it are drawn apart.
- The image is fetched from **the terminal's own PC and pane** (never from the marker):
  `GET /api[/machines/<id>]/pane/conversation/image?pane_id=…&ref=…&session=<s>&digest=<h>`. The server
  checks that the pane runs Pi, its transcript header id is `s` and the bytes' digest is `h`.
  Tool results must be on the active branch; files follow the rules above. The server echoes
  `x-herdr-pi-session` and sends `no-store`. A missing or different echo, unsupported content
  type, oversized response, implausible header or decode failure leaves the cells blank. Where
  Web Crypto is available, the browser also checks the digest of the received bytes.
- **Limits.** Each image is at most 8 MiB, 16,777,216 pixels and 8,192 pixels on either side.
  Dimensions are checked before and after decoding. Two images load at a time. The terminal
  keeps up to 32 decoded images and 48 MiB of encoded data, discarding off-screen images first.
  A missing result may not have been written yet: retries are spaced 1, 4 and 15 seconds apart.
  Permanent refusals are remembered, up to 256 keys. The attach stream and its acknowledgements
  do not wait for image requests or decoding.
- **Placement on the page.** The `.terminal-image-layer` sits inside `.xterm-screen`, clipped
  to the grid and below the input helpers. Each picture keeps its aspect ratio from the top left
  of its `c × r` cells; a different cell aspect can leave a margin. A view that folds a wide grid
  into extra text lines hides the layer rather than covering unrelated text. Choose the original
  or fitted grid to see the pictures there.
- **Opening a picture.** Only the picture takes a click, including its first visible row or a
  one-row image. A press starts no text selection; the wheel still scrolls the terminal.
  `apps/web/client/terminal/pi-images.ts` sends `ovis-pi-image` with the PC address, stable v1
  pane id, ref, type, name and the same session- and digest-bound server URL used for the read.
  Even a pasted picture never falls back to a direct file URL. If the pane moved workspaces the
  URL uses herdr's current id while the event still names the original v1 pane. The viewer checks
  the owner again. Image feedback goes to the message draft, never directly to Pi.

## Setup

1. **Web UI and server:** build and run this branch on the serving PC and on each
   [paired PC](guide.md#remote-pcs). Each PC resolves its own pictures. A server that ignores the
   session and digest and sends no echo cannot supply inline images.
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
   images that came up blank for them show once both servers use the fixed build.

## Checks

- `bun test packages/protocol/terminal-images.test.ts packages/terminal/terminalImages.test.ts packages/terminal/ghostty/painted.test.ts apps/web/client/terminal/pi-images.test.ts`:
  contract parsing, clipping and split rows, request limits, checks, retries and teardown, PC and
  pane identity, viewer events, resize comparisons and real headless libghostty cells. Includes
  captured herdr 0.9.5 bytes replayed whole and one character per write.
- `apps/host/agents/pi/pi.contract.test.ts`, `apps/host/agents/pi/pi.test.ts`, `apps/host/routes/machine-proxy.test.ts`: session/digest
  binding, a reused tool call id in another session, the echo through a PC's proxy; provider ids
  (`call_…|fc_…`, `toolu_…|fc_…`, punctuation, quotes and backslashes, the 1024-character bound)
  for the chat's images and whole output and for a marker's read, here and through a PC.
- `bun run check run bun scripts/terminal-image-attach-probe.ts`: captures what herdr sends for
  markers drawn, rewritten bare and restored through local and paired loopback v1 terminal sockets.
  Checks the resulting cells and placements and compares with a new attachment.
- End to end, with a real pi and the extension (both read-only), an isolated herdr and Chromium:

  ```sh
  PI_IMAGES_EXTENSION=/path/to/oh-my-pi-extensions/images/src/index.ts \
    bun run check run --build bun scripts/terminal-image-regression.ts   # PI_TUI_MODE=regular too
  ```

  It checks pixels and placement locally and on the paired loopback PC, resizing, scrolling,
  reload and reconnect, the bound viewer URL and downloaded bytes, saved comments and drafts,
  forged markers outside Pi and a later session reusing a tool call id. Screenshots and
  `result.json` go to `TERMINAL_IMAGE_EVIDENCE_DIR`.
- End to end for the ids providers give, with pi started fresh at its default image width and the
  extension loaded as an installed package:

  ```sh
  PI_IMAGES_PACKAGE=/path/to/oh-my-pi-extensions \
    bun run check run --build bun scripts/terminal-image-provider-regression.ts   # PI_TUI_MODE=regular too
  ```

  The model is simulated (a loopback server speaking the OpenAI Responses stream with a dummy key,
  `scripts/fixtures/responses-provider.ts`); pi itself builds and stores the ids `call_…|fc_…` and
  `toolu_…|fc_…` while its `read` tool opens a PNG and a JPEG. With the browser on the terminal
  before the reads, it checks pixels and placement locally and on the paired loopback PC,
  the chat's images and whole output for those ids, and the pictures again after Pi's
  `/reload` plus a read after it. `PI_IMAGES_PUNCTUATION=1` also expects an id with `!'()*` to draw
  (an extension that escapes them); otherwise it must draw nothing.
- `scripts/terminal-image-diagnostic.ts` still documents that raw Kitty bytes never reach the attach
  stream (exit 2 is the expected result on herdr 0.9.5).
