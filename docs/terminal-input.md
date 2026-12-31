# Terminal input

## Direct typing and Pi follow-ups

With the original **Pi** in the terminal and its default Linux or macOS bindings, press
**Alt+Enter** (**Option+Enter** on a Mac) to submit the line when Pi is idle or queue it as a
follow-up while Pi is answering. **Shift+Enter** adds a line; **Enter** submits. This applies
to a physical keyboard, a key-bar button, and Enter with a key-bar modifier held. Pi decides
what to do with the chord (`app.message.followUp`); Ovis does not queue a second message.
The input line and [chat composer](guide.md) have their own shortcuts. In chat, Alt+Enter
holds a message in Ovis until you decide to send it.

The terminal sends bytes, not a `send_keys` command. The input layer normally encodes
Alt+Enter as ESC CR, which Pi reads as **Shift**+Enter under the Kitty keyboard protocol.
`packages/terminal/viewTyping.ts` reads the pane's current agent id on each key. For `pi`
only, `packages/terminal/keys.ts` distinguishes these two chords:

| Pi terminal | Alt+Enter | Shift+Enter |
| --- | --- | --- |
| Kitty, or a screen without a replay of the mode request | `CSI 13;3u` | ESC CR |
| Pi's xterm `modifyOtherKeys` fallback | `CSI 27;3;13~` | `CSI 27;2;13~` |

Neither a Pi-like title nor Kitty mode identifies Pi. **omp**, Claude Code, Codex, shells,
unknown programs and Windows console sessions keep their existing keys. Pi normally uses
Ctrl+Q for follow-ups on Windows and in WSL. Ctrl+Enter, chords with several modifiers,
Option letters and paste are not Pi follow-up shortcuts. The bytes go through the same
read-only and connection checks as other typing (`apps/web/client/terminal/connection.ts`),
including its handling of Enter sequences after a disconnect.

## Korean Sebeolsik 390

Shift with `m , . j k l u i o` types digits 1 through 9. With no syllable composing, the
browser can report `<` or `>` on keydown even though the input method types `2` or `3`.
`packages/terminal/terminalInput/input.ts` waits for the input method's character on
keypress or insertion rather than translating those physical keys. An ordinary keyboard
can still type `<` and `>`. During composition the input method can keep a key for itself
(key code 229). A real Enter received with a word still open follows the committed word;
`isComposing` alone doesn't mean the keyboard consumed that Enter.

## Checks

- `bun test packages/terminal/viewTyping.property.test.ts packages/terminal/keys.test.ts packages/terminal/terminalInput/`
  checks the key bar, modifiers, pending compositions, and Sebeolsik events on simulated
  macOS, Linux and Windows. These events are not a test of a native keyboard app.
- `bun scripts/terminal-alt-enter-regression.ts` sends synthetic Mac and Linux keyboard
  events through the terminal input layer and checks the bytes read by a real raw-mode
  program, including agent changes, IME order and read-only input.
- `bun scripts/pi-alt-enter-regression.ts` needs `pi` on PATH. A real Pi with default keys
  talks to a loopback model that holds a response open. The test checks an idle submission,
  a follow-up sent exactly once after the response, and a two-line message. Set
  `PI_ALT_ENTER_EVIDENCE_DIR` to keep the request list.

Both scripts use isolated runtimes from `packages/api/live.fixture.ts` (`herdr` on PATH or
`OVIS_HERDR_BIN`, and `OVIS_TEST_HC_BIN` for herdr-core). They use happy-dom, not a built
browser UI or a remote SSH bridge. For the built client's general modified-key check, see
walk 21 in `apps/web/ways/collie.ts`.
