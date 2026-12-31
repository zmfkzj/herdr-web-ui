/**
 * Locate missing inline terminal images without touching a user's session. Run under the isolated
 * test environment (docs/terminal-images.md). This is a diagnostic, NOT a passing image-render QA:
 * exit 2 means the image did not reach the browser. No package or service is installed or updated.
 *
 * PI_TUI_IMAGE_MODULE may name an installed pi-tui/dist/terminal-image.js: then its real encoder is
 * used. Otherwise the fixture uses Pi's documented Kitty PNG framing (a=T,f=100,C=1, 4096-char chunks).
 * The native herdr client and v1 attach read the same owned pane. Another paired loopback Ovis
 * captures the remote route too. All dumps/screenshots contain fixture data only.
 */
import { TEST_SESSION } from "./test-herdr.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { imageProbeSocket, imageTestPCs } from "./terminal-image-attach-probe.ts";
import { herdrRpc, paneRead, paneSendKeys, paneSendText } from "../apps/host/herdr/client.ts";
import { PtySession } from "../apps/host/pty/session.ts";
import { appContext } from "./app-context.ts";
import { chromePath } from "./chrome-path.ts";

if (process.env["HERDR_TEST_LIVE"] === "1") throw new Error("This diagnostic refuses HERDR_TEST_LIVE=1");
const root = mkdtempSync(join(tmpdir(), "terminal-image-"));
const evidence = resolve(process.env["IMAGE_EVIDENCE_DIR"] || root);
mkdirSync(evidence, { recursive: true });
// Self-generated 64×64 PNG: red left, blue right. No remote URL or user file is involved.
const png = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAVUlEQVR4nO3PMQ0AMAgAMCQhAYmTiAQkIGEXX5MaaEzlqXx9KgQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEfhaZngFp1DP0fAAAAABJRU5ErkJggg==";
const until = async (test: () => boolean, what: string, ms = 15_000) => {
  for (const end = Date.now() + ms; !test();) {
    if (Date.now() >= end) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(25);
  }
};
const commands = (text: string) => [...text.matchAll(new RegExp(`${ESC}_G([^;${ESC}]*)(?:;[^${ESC}]*)?${ESC}\\\\`, "g"))].map((match) => match[1]!);
const imagePayload = (text: string) => new RegExp(`${ESC}_G[^${ESC}]*;[A-Za-z0-9+/]{8}`).test(text) || text.includes(`${ESC}]1337;File=`) || new RegExp(`${ESC}P[\\d;]*q`).test(text);

let workspace: string | undefined;
let pcs: Awaited<ReturnType<typeof imageTestPCs>> | undefined;
let native: PtySession | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const sockets: WebSocket[] = [];
// terminal escapes, built from ESC (a regex literal may not hold control characters)
const ESC = "\x1b";
let nativeOutput = "";
const captured = { local: "", bridge: "" };
try {
  const encoderPath = process.env["PI_TUI_IMAGE_MODULE"];
  let image: string;
  if (encoderPath) {
    const encoder = await import(pathToFileURL(resolve(encoderPath)).href) as { encodeKitty(data: string, options: object): string };
    image = encoder.encodeKitty(png, { imageId: 41, columns: 12, rows: 6, moveCursor: false });
  } else image = `\x1b_Ga=T,f=100,q=2,C=1,c=12,r=6,i=41;${png}\x1b\\`;
  assert(image.startsWith("\x1b_G") && imagePayload(image), "fixture actually emits image bytes");
  const fixture = join(root, "image.bin");
  writeFileSync(fixture, `\x1b[2J\x1b[HIMAGE_START\r\n${image}\x1b[10;1HIMAGE_END\r\n`);
  writeFileSync(join(evidence, "fixture.png"), Buffer.from(png, "base64"));
  const created = await herdrRpc<{ workspace: { workspace_id: string }; root_pane: { pane_id: string } }>("workspace.create", { label: "herdr-web-ui-test-terminal-image", cwd: root, focus: true });
  workspace = created.workspace.workspace_id;
  const pane = created.root_pane.pane_id;
  pcs = await imageTestPCs(root);

  // Remove inherited *live* herdr selectors for the native client. Its --session and XDG config
  // identify only the isolated test session. TMUX blocks herdr's file-transport fast path: pixels
  // must travel inline in this experiment, never by a filename sent by the terminal.
  native = new PtySession({ command: "/usr/bin/env", args: [
    ...Object.keys(process.env).filter((key) => key.startsWith("HERDR_")).flatMap((key) => ["-u", key]),
    process.env["OVIS_HERDR_BIN"] || "herdr", "--session", TEST_SESSION,
  ], cols: 100, rows: 30, env: { TERM_PROGRAM: "xterm", TMUX: "fixture" }, onExit() {}, onData(data) {
    nativeOutput += data;
    if (nativeOutput.length > 8 * 1024 * 1024) throw new Error("Fixture native output exceeded its bound");
    // Only reply to well-known terminal geometry/capability queries of our owned native client.
    if (data.includes("\x1b[16t")) native?.write("\x1b[6;18;9t");
    if (data.includes("\x1b[14t")) native?.write("\x1b[4;540;900t");
    if (data.includes("\x1b[c")) native?.write("\x1b[?1;2c");
    if (data.includes("\x1b[?1016$p")) native?.write("\x1b[?1016;4$y");
  } });

  for (const [route, address] of [["local", ""], ["bridge", pcs.far]] as const) {
    sockets.push(imageProbeSocket(pcs.base + address, pane, 100, 30, (bytes) => {
      captured[route] += bytes;
      if (captured[route].length > 8 * 1024 * 1024) throw new Error("Fixture attach output exceeded its bound");
    }));
    await until(() => captured[route].length > 0, `${route} initial frame`);
  }

  browser = await chromium.launch({ executablePath: chromePath(), headless: process.env["HEADED"] !== "1", args: ["--no-sandbox", "--no-proxy-server"] });
  const page = await (await appContext(browser, { viewport: { width: 1280, height: 850 } })).newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const terminal = `${pcs.base}/pane/${encodeURIComponent(pane)}/terminal`;
  await page.goto(terminal);
  await page.locator(".pane-terminal[data-renderer=ghostty] .xterm-screen").first().waitFor();
  await page.screenshot({ path: join(evidence, "before.png") });
  await paneSendText(pane, `python3 -c 'import sys;sys.stdout.buffer.write(open("${fixture}","rb").read())'`);
  await paneSendKeys(pane, ["Enter"]);
  await page.getByText("IMAGE_END", { exact: false }).first().waitFor();
  // Native output may follow the text frame; allow its actual image event, not a guessed sleep.
  await until(() => commands(nativeOutput).some((control) => control.startsWith("a=p,")), "native Kitty placement");
  const read = await paneRead({ paneId: pane, format: "ansi", source: "visible" });
  await page.screenshot({ path: join(evidence, "web-terminal.png") });
  assert.deepEqual(errors, [], "browser stays usable while the image is missing");
  for (const [route, bytes] of Object.entries(captured)) writeFileSync(join(evidence, `${route}-attach.txt`), bytes);
  writeFileSync(join(evidence, "native.txt"), nativeOutput);
  writeFileSync(join(evidence, "mirror-ansi.txt"), read.text);
  const result = {
    herdr: Bun.spawnSync([process.env["OVIS_HERDR_BIN"] || "herdr", "--version"]).stdout.toString().trim(),
    encoder: encoderPath ? "installed pi-tui encodeKitty" : "Pi-compatible Kitty fixture",
    native: { image: imagePayload(nativeOutput), commands: commands(nativeOutput) },
    local: { image: imagePayload(captured.local), commands: commands(captured.local) },
    bridgeFixture: { image: imagePayload(captured.bridge), commands: commands(captured.bridge) },
    mirror: { image: imagePayload(read.text) }, browserErrors: errors,
    status: !imagePayload(captured.local) ? "blocked: herdr terminal attach contains no image payload" : "image payload arrived; browser pixel verification still required",
  };
  writeFileSync(join(evidence, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log(`Fixture evidence: ${evidence}`);
  if (process.env["IMAGE_HOLD_FILE"]) {
    const file = process.env["IMAGE_HOLD_FILE"]!; writeFileSync(file, "holding");
    console.log(`Fixture URL: ${terminal}`);
    for (const end = Date.now() + 600_000; Date.now() < end && await Bun.file(file).exists();) await Bun.sleep(500);
  }
  process.exitCode = result.local.image && result.bridgeFixture.image ? 0 : 2;
} finally {
  writeFileSync(join(evidence, "native.txt"), nativeOutput);
  for (const [route, bytes] of Object.entries(captured)) writeFileSync(join(evidence, `${route}-attach.txt`), bytes);
  await browser?.close();
  for (const ws of sockets) ws.close();
  await pcs?.close();
  native?.kill(); await native?.exited;
  if (workspace) await herdrRpc("workspace.close", { workspace_id: workspace });
}
