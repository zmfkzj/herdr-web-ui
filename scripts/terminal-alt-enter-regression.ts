/**
 * bun scripts/terminal-alt-enter-regression.ts
 * Direct typing through the current client input layer and a real, isolated runtime. The DOM
 * events are synthetic; a raw-mode program records exactly what reached its PTY. The real Pi
 * check in pi-alt-enter-regression.ts uses the same path, with the runtime's own agent id.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openPage } from "../apps/web/bridge/lib/page.fixture.ts";
import { LIVE, type Live, until } from "../packages/api/live.fixture.ts";
import { GhosttyTerminal } from "../packages/terminal/ghostty/terminal.ts";
import { NO_STICKY_MODIFIERS } from "../packages/terminal/keys.ts";
import { attachTyping } from "../packages/terminal/viewTyping.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

export function runtimes() {
  refuseHeavyHere("the terminal key regressions");
  if (process.env["HERDR_TEST_LIVE"] === "1") throw new Error("Refusing HERDR_TEST_LIVE=1");
  const available = LIVE.filter(({ here }) => here);
  if (!available.length) throw new Error("Set OVIS_HERDR_BIN or OVIS_TEST_HC_BIN");
  return available;
}

/** Opens only a pane of the test's own runtime, never the user's session. */
export async function keyboard({ runtime }: Live, pane: string, platform: string, agent: () => string | null) {
  const terminal = await runtime.open(pane, { columns: 120, rows: 32 }, false), page = openPage();
  const { HTMLDivElement, HTMLTextAreaElement, Event, CustomEvent, KeyboardEvent, MouseEvent, PointerEvent, WheelEvent, InputEvent, CompositionEvent, ResizeObserver } = page.window;
  page.setGlobals({ HTMLDivElement, HTMLTextAreaElement, Event, CustomEvent, KeyboardEvent, MouseEvent, PointerEvent, WheelEvent, InputEvent, CompositionEvent, ResizeObserver });
  Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
  const term = new GhosttyTerminal({ cols: 120, rows: 32 });
  term.replyGate = () => false;
  term.open(page.container);
  const sent: string[] = [], decoder = new TextDecoder();
  let done = Promise.resolve();
  const typing = attachTyping(term, page.container, () => false, {
    touch: false, agent, isConsole: () => !!runtime.console, pc: "fixture", pane, key: () => true,
    held: () => NO_STICKY_MODIFIERS, used: () => {}, noKey: () => assert.fail("unexpected modifier"),
    typed: (bytes) => {
      sent.push(decoder.decode(bytes));
      done = done.then(() => terminal.type(bytes));
    },
  });
  const look = terminal.look({
    screen: ({ columns, rows }) => { term.reset(); typing.reset(); term.resize(columns, rows); },
    print: (bytes) => term.write(bytes, () => look.read(bytes.length)),
    shown: () => {}, end: () => {},
  }, 0);
  const screen = (): string => {
    const active = term.buffer.active;
    return Array.from({ length: term.rows }, (_, i) => active.getLine(active.baseY + i)?.translateToString(true)).join("\n");
  };
  const shows = async (text: string): Promise<void> => { await until(screen, (shown) => shown.includes(text)); };
  const field = term.textarea!;
  const press = async (shortcut: string, expected: string[], before?: () => void): Promise<void> => {
    const from = sent.length;
    before?.();
    const names = shortcut.split("+"), key = names.pop()!, keyCode = key === "Enter" ? 13 : key.toUpperCase().charCodeAt(0);
    for (const type of ["keydown", "keyup"]) {
      const event = new globalThis.KeyboardEvent(type, { key, code: key === "Enter" ? key : `Key${key.toUpperCase()}`, bubbles: true, cancelable: true,
        altKey: names.includes("Alt"), ctrlKey: names.includes("Ctrl"), shiftKey: names.includes("Shift"), metaKey: names.includes("Meta") });
      Object.defineProperty(event, "keyCode", { value: keyCode });
      field.dispatchEvent(event);
    }
    await done;
    assert.deepEqual(sent.slice(from), expected, `${platform}/${agent() ?? "shell"} ${shortcut}`);
  };
  return {
    term, shows, press,
    async type(text: string) { typing.type(text); await done; await shows(text); },
    async [Symbol.asyncDispose]() {
      look.leave(); typing.detach(); term.dispose();
      try { await terminal.leave(); } finally { await page.close(); }
    },
  };
}

if (import.meta.main) for (const { start, name } of runtimes()) {
  await using live = await start();
  for (const platform of ["MacIntel", "Linux x86_64"]) for (const [mode, asks] of [["legacy", ""], ["kitty", "\\033[>7u"], ["modify", "\\033[>4;2m"]] as const) {
    const file = join(live.root, `${platform}-${mode}`);
    const pane = await live.open(live.root, ["sh", "-c", `stty raw -echo; printf '${asks}ready-for-keys'; exec cat > "$1"`, "keys", file]);
    // The program is a byte recorder. Change just the agent id as seen by the client, without remounting.
    let agent: string | null = null;
    await using keys = await keyboard(live, pane, platform, () => agent);
    await keys.shows("ready-for-keys");
    const expected: string[] = [];
    const check = async (key: string, bytes: string): Promise<void> => { await keys.press(key, [bytes]); expected.push(bytes); };
    for (const id of [null, "pi", "omp", "claude"]) {
      agent = id;
      const modify = mode === "modify";
      await check("Alt+Enter", id !== "pi" ? "\x1b\r" : modify ? "\x1b[27;3;13~" : "\x1b[13;3u");
      await check("Shift+Enter", id === "pi" && modify ? "\x1b[27;2;13~" : "\x1b\r");
      await check("Ctrl+Enter", modify ? "\x1b[27;5;13~" : "\r");
      await check("Enter", "\r");
      await check("Alt+Shift+Enter", "\x1b\r");
      await check("Ctrl+Alt+Enter", "\x1b\r");
      await check("Meta+Enter", "\r");
      if (platform !== "MacIntel") await check("Alt+k", modify ? "\x1b[27;3;107~" : "\x1bk");
    }
    agent = "pi";
    keys.term.options.disableStdin = true;
    await keys.press("Alt+Enter", []);
    keys.term.options.disableStdin = false;
    const alt = mode === "modify" ? "\x1b[27;3;13~" : "\x1b[13;3u";
    await keys.press("Alt+Enter", ["한", alt], () => {
      const field = keys.term.textarea!;
      field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      field.value = "한";
      field.selectionStart = field.selectionEnd = 1;
      // happy-dom does not fill in CompositionEvent.data from the initializer.
      for (const type of ["compositionupdate", "compositionend"]) field.dispatchEvent(Object.defineProperty(new CompositionEvent(type, { bubbles: true }), "data", { value: "한" }));
    });
    expected.push("한", alt);
    await check("Ctrl+g", "\x07");
    const got = await until(() => readFileSync(file, "utf8"), (text) => text.endsWith("\x07"));
    assert.equal(got, expected.join(""), `${name} ${platform} ${mode}: exact bytes in the PTY`);
    console.log(`PASS ${name} ${platform} ${mode}: Alt/Shift/Ctrl+Enter, agent changes, IME order, read-only`);
  }
}
