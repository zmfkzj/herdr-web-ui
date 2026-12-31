import assert from "node:assert/strict";
import type { Locator } from "playwright-core";

/** A modal that moves focus during Tab keydown strands Guacamole's keyup on a button. */
export async function checkDesktopTab(screen: Locator, inputs: readonly string[][]) {
  const tab = "65289", shift = "65505"; // X11 Tab and Shift_L
  const focused = () => screen.evaluate((el) => document.activeElement === el);
  assert.ok(await focused(), "the desktop has keyboard focus before Tab");
  for (const key of ["Tab", "Shift+Tab"]) {
    const start = inputs.length;
    await screen.page().keyboard.press(key);
    // Let the browser run past Guacamole's 500 ms delay and several 50 ms repeat ticks.
    await screen.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 750)));
    assert.ok(await focused(), `${key} keeps focus on the desktop`);
    const events = inputs.slice(start).filter(([op]) => op === "key");
    const expected = [["key", tab, "1"], ["key", tab, "0"]];
    if (key === "Shift+Tab") {
      expected.unshift(["key", shift, "1"]);
      expected.push(["key", shift, "0"]);
    }
    assert.deepEqual(events, expected, `${key} reaches guacd once and is released without repeating`);
  }
}
