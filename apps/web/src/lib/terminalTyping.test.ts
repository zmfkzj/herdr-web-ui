import { describe, expect, it } from "bun:test";
import { PANE, terminalMountHarness, type FakeSocket } from "./useTerminalMount.fixture.ts";

/** What the pane was sent after a key: the typed input frames and the herdr key frames, in order. */
function typed(ws: FakeSocket, from: number): unknown[] {
  return ws.sent.slice(from)
    .filter((frame) => frame.type === "input" || frame.type === "keys")
    .map((frame) => frame.type === "input" ? { text: frame.text, pane_id: frame.pane_id } : { keys: frame.keys, pane_id: frame.pane_id });
}

function altEnter(): KeyboardEvent {
  const key = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", altKey: true, bubbles: true, cancelable: true });
  // the encoder reads the legacy keyCode, which happy-dom leaves at 0
  Object.defineProperty(key, "keyCode", { value: 13 });
  return key;
}

describe("terminal typing: Alt+Enter", () => {
  const { mountTerminal } = terminalMountHarness();

  it("sends Alt+Enter (Option+Enter) as herdr's key, which a Kitty-protocol program such as pi reads as its follow-up", async () => {
    // regression: xterm.js typed it as ESC CR, which on the Kitty protocol is Shift+Enter, pi's new line
    const { term, ws } = await mountTerminal();
    const from = ws.sent.length;
    term.textarea!.dispatchEvent(altEnter());
    await Promise.resolve();
    expect(typed(ws, from)).toEqual([{ keys: ["alt+enter"], pane_id: PANE }]);
  });

  it("sends a mirrored pane's Alt+Enter as herdr's key too: herdr knows the modes the mirror never shows", async () => {
    const { term, ws } = await mountTerminal({ fixed: true });
    const from = ws.sent.length;
    term.textarea!.dispatchEvent(altEnter());
    await Promise.resolve();
    expect(typed(ws, from)).toEqual([{ keys: ["alt+enter"], pane_id: PANE }]);
  });

  it("keeps ESC CR for a program that asked for modifyOtherKeys (Claude Code's Alt+Enter new line)", async () => {
    const { term, ws } = await mountTerminal({ deps: { modifyOtherKeysRef: { current: 2 } } });
    const from = ws.sent.length;
    term.textarea!.dispatchEvent(altEnter());
    await Promise.resolve();
    expect(typed(ws, from)).toEqual([{ text: "\x1b\r", pane_id: PANE }]);
  });
});
