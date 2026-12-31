/**
 * Type `/gui view <worker>` in the production client's /v1 terminal, locally and on a paired PC (Linux).
 * Run `OVIS_TEST_CLIENT_DIR=dist bun scripts/pi-visual-gui-view-qa.ts` or omit the directory to
 * build into a temporary folder. QA_SHOTS keeps the screenshots in a directory of your choice.
 *
 * Two loopback Ovis servers share this run's disposable herdr and its stand-in Pi. The pane,
 * session and worker names therefore collide deliberately. Each PC has its own viewer secrets
 * and fake guacd painting distinct colours. No SSH, user session, real Pi, krdp or desktop.
 *
 * HOLD=1 keeps the fixtures running for inspection until HOLD_MS (default 15 minutes) elapses
 * or the file named by HOLD_FILE disappears.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer as tcpServer, type Socket } from "node:net";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { withEnv, withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { LOCAL_MACHINE, machinePath } from "../packages/protocol/machines.ts";
import { PI_INPUT_OPCODE, PI_VISUAL_PROTOCOL } from "../packages/protocol/pi-visual.ts";
import type { TerminalWord } from "../packages/wire/v1.ts";
import { instruction, InstructionParser } from "../apps/host/services/pi-visual/guacamole.ts";
import type { PiPane } from "../apps/host/services/pi-visual/identity.ts";
import type { ViewerSecret } from "../apps/host/services/pi-visual/viewers.ts";
import type { VisualDependencies } from "../apps/host/services/pi-visual/service.ts";
import { appContext } from "./app-context.ts";
import { ensureBuiltClient } from "./built-client.ts";
import { chromePath } from "./chrome-path.ts";
import { refuseOwnHerdr, runOnOwnHerdr } from "./own-herdr.ts";
import { checkDesktopTab } from "./pi-visual-tab.ts";
import { shownRow } from "./shown-rows.ts";

const SESSION = "e".repeat(64);
const COLORS = { local: [200, 40, 40], localW2: [40, 170, 60], remote: [40, 80, 220] } as const;

/** A guacd stand-in: answers the RDP handshake and paints the whole desktop one colour per RDP port. */
async function guacd(colourOf: (rdpPort: string) => readonly number[]) {
  const connects: string[][] = [], inputs: string[][] = [], sockets = new Set<Socket>();
  const args = ["VERSION_1_6_0", "hostname", "port", "username", "password", "security", "cert-fingerprints", "read-only"];
  const server = tcpServer((socket) => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.setEncoding("utf8");
    const parser = new InstructionParser((parts) => {
      if (parts[0] === "key" || parts[0] === "mouse" || parts[0] === PI_INPUT_OPCODE) inputs.push(parts);
      if (parts[0] === "select") socket.write(instruction("args", ...args));
      if (parts[0] === "connect") {
        connects.push(parts);
        const [r, g, b] = colourOf(parts[1 + args.indexOf("port")] ?? "");
        socket.write(instruction("ready", "fixture") + instruction("size", "0", "640", "360") + instruction("rect", "0", "0", "0", "640", "360") + instruction("cfill", "14", "0", String(r), String(g), String(b), "255") + instruction("sync", "1"));
      }
    });
    socket.on("data", (data) => { try { parser.write(String(data)); } catch { socket.destroy(); } });
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const close = () => new Promise<void>((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  });
  return { close, port: (server.address() as { port: number }).port, connects, inputs, sockets };
}
type Guacd = Awaited<ReturnType<typeof guacd>>;

const viewer = (worker: string, port: number, pid: number, password: string): ViewerSecret =>
  ({ worker, port, display: `wayland-virtual-${pid}`, pid, startedAt: Date.now() - 30_000, fingerprint: "ab".repeat(32), password, piStartedAt: Date.now() - 60_000 });
function visual(guacdPort: number, paneId: string, viewers: ViewerSecret[]): Partial<VisualDependencies> {
  const pane: PiPane = { paneId, sessionId: "pi-session", session: SESSION, path: "/fixture/pi.jsonl", cwd: null };
  return {
    guacdPort, probe: async () => "ready", discovery: () => true,
    identity: async (id, expected) => { if (id !== paneId || expected && expected !== SESSION) throw new Error("not this fixture's Pi"); return pane; },
    viewers: async () => viewers.map((item) => ({ ...item })),
    workers: () => ({ sessionId: pane.sessionId, session: SESSION, observedAt: Date.now(), source: "original-pi-orche-records", workers: [], truncated: false }),
    image: async () => null,
  };
}
const until = async (done: () => boolean | Promise<boolean>, what: string, ms = 15_000) => {
  for (const deadline = Date.now() + ms; !(await done());) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
};
/** The colour the open desktop shows, read from its canvas. */
const desktopColour = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector(".pi-desktop-display canvas") as HTMLCanvasElement | null;
  const pixel = canvas?.getContext("2d")?.getImageData(20, 20, 1, 1).data;
  return pixel ? [pixel[0]!, pixel[1]!, pixel[2]!] : null;
});
const near = (a: readonly number[] | null, b: readonly number[]) => !!a && a.every((value, index) => Math.abs(value - b[index]!) <= 6);

/** Echo each line, but write pi-gui's confirmation only when the command actually runs. */
async function startPi(root: string) {
  const { herdrRpc, paneSendKeys, paneSendText, sessionSnapshot, workspaceCreate } = await import("../apps/host/herdr/client.ts");
  const agentDir = join(root, "agent"); mkdirSync(agentDir);
  writeFileSync(join(root, "pi"), [
    "#!/bin/sh", "printf 'fixture pi ready\\n'",
    "up=$(printf '\\033[A')", "previous=''",
    "while IFS= read -r line; do",
    "  if [ \"$line\" = \"$up\" ]; then line=$previous; fi",
    "  previous=$line",
    "  printf 'pi got: %s\\n' \"$line\"",
    "  case \"$line\" in \"/gui view \"*)",
    "    printf '%s [gui] main pid=%s view %s: client not opened (fixture)\\n' \"$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)\" \"$$\" \"${line#/gui view }\" >> \"$PI_CODING_AGENT_DIR/gui.log\";;",
    "  esac",
    "done", "",
  ].join("\n"), { mode: 0o700 });
  const created = await workspaceCreate({ cwd: root, label: "ovis-test-gui-view" });
  const paneId = created.root_pane.pane_id;
  await paneSendText(paneId, 'PI_CODING_AGENT_DIR="$PWD/agent" ./pi');
  await paneSendKeys(paneId, ["Enter"]);
  await until(async () => (await sessionSnapshot()).panes.find((pane) => pane.pane_id === paneId)?.agent === "pi", "the stand-in Pi is detected");
  await herdrRpc("pane.report_agent", { pane_id: paneId, source: "herdr:pi", agent: "pi", state: "idle", seq: Date.now() * 1000 });
  return paneId;
}

async function check(root: string, distDir: string) {
  const { createServer } = await import("../apps/host/index.ts");
  const { procViewerSystem } = await import("../apps/host/services/pi-visual/viewers.ts");
  const shots = process.env["QA_SHOTS"] || join(root, "shots");
  mkdirSync(shots, { recursive: true });
  const paneId = await startPi(root);
  const localW1 = viewer("W1", 3391, 4101, "local-secret-w1"), localW2 = viewer("W2", 3392, 4102, "local-secret-w2");
  const remoteW1 = viewer("W1", 3391, 5101, "remote-secret");
  const stops: (() => unknown)[] = [];
  const cleanupErrors: unknown[] = [];
  let failurePage: Page | undefined;
  try {
    const localGuacd = await guacd((port) => port === "3392" ? COLORS.localW2 : COLORS.local);
    stops.push(localGuacd.close);
    const remoteGuacd = await guacd(() => COLORS.remote);
    stops.push(remoteGuacd.close);
    const options = {
      port: 0, hostname: "127.0.0.1", tailscaleOwner: null, sidecar: false, registerBridge: false, accountService: { url: "off" }, distDir,
      // Use real foreground process attribution, but never consult a log outside the fixture.
      guiViewRunSystem: { ...procViewerSystem, tail: (path: string, bytes: number) => path === join(root, "agent", "gui.log") ? procViewerSystem.tail(path, bytes) : undefined },
    };
    const pc = createServer({ ...options, token: crypto.randomUUID(), stateDir: join(root, "remote"), piVisual: visual(remoteGuacd.port, paneId, [remoteW1]) });
    stops.push(() => pc.stop());
    const hub = createServer({ ...options, token: "", stateDir: join(root, "local"), piVisual: visual(localGuacd.port, paneId, [localW1, localW2]) });
    stops.push(() => hub.stop());
    await Promise.all([pc.statusReady, hub.statusReady]);
    const base = `http://127.0.0.1:${hub.port}`;
    const { machines } = hub.context.services.core;
    assert.ok(machines);
    const remote = await machines.addAddress(`http://127.0.0.1:${pc.port}`, pc.context.services.devices.startPairing().code, "Fixture remote PC");
    assert.equal(remote.state, "connected");
    assert.equal(remote.pi_visual?.protocol, PI_VISUAL_PROTOCOL);
    assert.equal(remote.pi_visual?.desktop, true, "the paired PC supports desktop viewing");
    assert.equal(remote.pi_desktop, false, "the owner has not opted into relaying this PC's desktops");
    const far = `/pc/${encodeURIComponent(remote.id)}`;
    await until(async () => (await fetch(`${base}${far}/v1/load`)).ok, "the paired PC is ready");

    const browser = await chromium.launch({ executablePath: chromePath(), headless: process.env["HEADED"] !== "1", args: ["--no-sandbox", "--no-proxy-server"] });
    stops.push(() => browser.close());
    const context = await appContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = failurePage = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(20_000);
    await page.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" })));
    const pane = encodeURIComponent(paneId);
    const chat = (address = "") => `${base}${address}/pane/${pane}`;
    const terminal = (address = "") => `${chat(address)}/terminal`;
    const wire = (address = "") => `${address}/v1/panes/${pane}/terminal`;
    const confirmations: string[] = [];
    page.on("websocket", (socket) => {
      const path = new URL(socket.url()).pathname;
      if (path !== wire() && path !== wire(far)) return;
      socket.on("framereceived", ({ payload }) => {
        if (typeof payload !== "string") return;
        const word = JSON.parse(payload) as TerminalWord;
        if (word.type === "gui-view") confirmations.push(`${path}:${word.worker}`);
      });
    });
    const grid = page.locator(".pane-terminal[data-renderer=ghostty] .xterm-screen").first();
    const row = (text: string) => page.locator(shownRow()).filter({ hasText: text }).first();
    const openPane = async (address = "") => {
      await page.goto(terminal(address));
      await grid.waitFor();
      await row("fixture pi ready").waitFor();
    };
    const typeInTerminal = async (text: string) => {
      await grid.click();
      await page.keyboard.type(text, { delay: 15 });
    };
    const dialog = page.getByRole("dialog", { name: /private desktop/i });
    const connected = dialog.getByText("Connected. Pause the worker before taking control.");
    const screenshot = (name: string) => page.screenshot({ path: join(shots, name) });
    const closeViewer = async () => {
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await until(() => localGuacd.sockets.size === 0, "closing ends the guacd connection");
    };
    // The browser's own cookies, not a server-side grant. Check both sides of a single-use Enter.
    const headers = { origin: base, "x-herdr-machine": "1" };
    const refused = async (machine: string, target: ViewerSecret, off = false) => {
      const response = await page.request.post(base + machinePath(machine, `pane/pi-visual/desktop?pane_id=${pane}`), {
        headers, data: { session: SESSION, worker: target.worker, viewerPid: target.pid, width: 800, height: 600, readOnly: true },
      });
      assert.equal(response.status(), off ? 409 : 403);
      assert.equal((await response.json()).error.code, off ? "pc_desktop_off" : "gui_view_required");
    };
    const enterViewer = async (address: string, worker: string, colour: readonly number[], shot: string) => {
      const count = confirmations.length;
      await page.keyboard.press("Enter");
      await until(() => confirmations.length > count, `Pi confirms ${worker} on the /v1 terminal`);
      assert.equal(confirmations[count], `${wire(address)}:${worker}`);
      await dialog.getByRole("heading", { name: `${worker}'s private desktop` }).waitFor();
      await connected.waitFor();
      await until(async () => near(await desktopColour(page), colour), `${worker}'s desktop is painted`);
      assert.equal(await dialog.getByLabel("One-time viewer password").count(), 0, "the Enter grant opened the viewer without a password");
      await screenshot(shot);
    };
    /** Observe -> interact -> observe on one ticket. The server consumes the switches, not guacd. */
    const switchInput = async (g: Guacd, shot: string) => {
      const toggle = dialog.getByRole("button", { name: "Switch input", exact: true });
      const screen = dialog.getByRole("application", { name: "Private desktop screen" });
      const click = () => screen.click({ position: { x: 40, y: 40 } });
      const connects = g.connects.length;
      const key = (symbol: string, pressed: string) => g.inputs.some((row) => row[0] === "key" && row[1] === symbol && row[2] === pressed);
      await dialog.getByText("View only: input is blocked").waitFor();
      await click(); await page.keyboard.press("x");
      await toggle.click();
      await dialog.getByText("Input on: mouse and keyboard reach the desktop").waitFor();
      assert.equal(await dialog.getByLabel("One-time viewer password").count(), 0, "switching asked for no password");
      assert.deepEqual(g.inputs, [], "view-only sent neither clicks nor keys");
      await click(); await page.keyboard.press("y");
      await until(() => key("121", "1") && key("121", "0") && g.inputs.some((row) => row[0] === "mouse" && row[3] === "1"), "the click and key reach guacd");
      await screenshot(shot);
      await checkDesktopTab(screen, g.inputs);
      await page.keyboard.down("k");
      await until(() => key("107", "1"), "the desktop holds a key");
      await toggle.click();
      await dialog.getByText("View only: input is blocked").waitFor();
      await until(() => key("107", "0"), "switching back released the held key");
      const before = g.inputs.length;
      await page.keyboard.up("k");
      await click(); await page.keyboard.press("z");
      for (const until = Date.now() + 300; g.inputs.length === before && Date.now() < until;) await Bun.sleep(20);
      assert.equal(g.inputs.length, before, "view-only again passes no input");
      assert.equal(g.connects.length, connects, "the same connection throughout");
      assert.ok(!g.inputs.some((row) => row[0] === PI_INPUT_OPCODE), "the switch never reaches guacd");
    };

    // 1. A typed line alone grants nothing. Pi's confirmation of Enter opens W2, not W1.
    await openPane();
    await typeInTerminal("/gui view W2");
    await row("/gui view W2").waitFor();
    await refused(LOCAL_MACHINE, localW2);
    await enterViewer("", "W2", COLORS.localW2, "1-local-w2.png");
    await refused(LOCAL_MACHINE, localW2);
    assert.deepEqual(localGuacd.connects.map((row) => row.slice(2, 6)), [["127.0.0.1", "3392", "pi", localW2.password]]);
    assert.equal(remoteGuacd.connects.length, 0, "the remote PC was not asked");
    await switchInput(localGuacd, "1a-local-w2-input-on.png");
    await closeViewer();

    // Recall from Pi history. The terminal sends only ↑ and Enter: only Pi's log names W2.
    await grid.click();
    await page.keyboard.press("ArrowUp");
    await enterViewer("", "W2", COLORS.localW2, "1b-local-w2-from-pi-log.png");
    await closeViewer();
    for (const deadline = Date.now() + 1500; Date.now() < deadline && localGuacd.connects.length === 2 && !await dialog.count();) await Bun.sleep(50);
    assert.equal(await dialog.count(), 0, "closing does not open a second desktop for the same command");
    assert.equal(localGuacd.connects.length, 2);

    // 2. No desktop by that name. Never fall back to a different viewer.
    await typeInTerminal("/gui view W9");
    await page.keyboard.press("Enter");
    await dialog.getByRole("alert").filter({ hasText: "No GUI desktop named W9" }).waitFor();
    assert.equal(localGuacd.connects.length, 2);
    await screenshot("2-local-unknown.png");
    await closeViewer();

    // 3. Text in terminal output, rather than a command Pi ran, never opens the viewer.
    await typeInTerminal("echo /gui view W1");
    await page.keyboard.press("Enter");
    await row("pi got: echo /gui view W1").waitFor();
    await refused(LOCAL_MACHINE, localW1);
    assert.equal(await dialog.count(), 0);

    // 4. /v1 admits no viewer events on a terminal opened before this pairing was opted in.
    await openPane(far);
    await typeInTerminal("/gui view W1");
    await page.keyboard.press("Enter");
    await row("pi got: /gui view W1").waitFor();
    await until(() => pc.context.services.guiViewGrants.count() > 0, "Pi on the paired PC ran the command");
    await refused(remote.id, remoteW1, true);
    assert.equal(await dialog.count(), 0);
    assert.equal(remoteGuacd.connects.length, 0, "nothing streams before the owner turns it on");
    await page.goto(chat(far));
    await page.getByText("Pi workers and desktop", { exact: true }).click();
    await page.getByText("Desktop viewing is off for this paired PC", { exact: false }).waitFor();
    await screenshot("3-remote-off.png");
    await page.getByRole("button", { name: "Turn on desktop viewing for this PC" }).click();
    await page.getByText("Desktop viewing is on for this PC.", { exact: true }).waitFor();
    assert.equal(machines.piDesktop(remote.id), true);

    await openPane(far);
    await typeInTerminal("/gui view W1");
    await refused(remote.id, remoteW1);
    await enterViewer(far, "W1", COLORS.remote, "4-remote-w1.png");
    await refused(remote.id, remoteW1);
    await switchInput(remoteGuacd, "4a-remote-w1-input-on.png");
    assert.deepEqual(remoteGuacd.connects.map((row) => row.slice(2, 6)), [["127.0.0.1", "3391", "pi", remoteW1.password]]);
    assert.equal(localGuacd.connects.length, 2, "this PC's W1 was not opened for the remote W1");
    assert.deepEqual(confirmations, [`${wire()}:W2`, `${wire()}:W2`, `${wire()}:W9`, `${wire(far)}:W1`], "one /v1 confirmation per admitted command");

    // Withdrawing the owner's choice ends the active relay, not the paired PC or the worker.
    const choose = async (enabled: boolean) => {
      const response = await page.request.post(base + machinePath(remote.id, "pi-desktop"), { headers: { ...headers, "x-herdr-update": "1" }, data: { enabled } });
      assert.equal(response.status(), 200);
    };
    assert.equal(hub.context.services.remoteDesktops!.openCount(remote.id), 1);
    await choose(false);
    await until(() => remoteGuacd.sockets.size === 0, "revoking the choice closes the remote desktop");
    await connected.waitFor({ state: "detached" });
    await dialog.getByRole("alert").filter({ hasText: "Desktop viewing was turned off for this PC" }).waitFor();
    assert.equal(machines.piDesktop(remote.id), false);
    assert.ok(machines.endpoint(remote.id), "turning off viewing preserves the PC connection");
    assert.equal(hub.context.services.remoteDesktops!.openCount(remote.id), 0);
    await screenshot("5-remote-disconnected.png");
    assert.deepEqual(errors, [], "no page errors");

    if (process.env["HOLD"] === "1") {
      await choose(true);
      console.log(`HOLD: local pane ${terminal()}`);
      console.log(`HOLD: remote pane ${terminal(far)}`);
      const holdFile = process.env["HOLD_FILE"];
      if (holdFile) writeFileSync(holdFile, String(process.pid));
      for (const deadline = Date.now() + Number(process.env["HOLD_MS"] || 900_000); Date.now() < deadline && (!holdFile || existsSync(holdFile));) await Bun.sleep(500);
    }
  } catch (error) {
    await failurePage?.screenshot({ path: join(shots, "failure.png") }).catch(() => {});
    throw error;
  } finally {
    for (const stop of stops.reverse()) {
      try { await stop(); } catch (error) { cleanupErrors.push(error); }
    }
  }
  if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Could not stop the viewer fixtures");
}

const label = "Pi /gui view QA";
refuseOwnHerdr(label);
const distDir = await ensureBuiltClient(label);
await withTempDir("ovis-gui-view-", (root) => runOnOwnHerdr(label, async () => {
  const env = { HOME: root, HERDR_PI_GUACD_ENABLED: "1", PI_CODING_AGENT_DIR: join(root, "agent") };
  await withEnv(env, async () => {
    await import("./test-herdr.ts");
    await check(root, distDir);
  });
}));
console.log(`pi-visual /gui view QA passed${process.env["QA_SHOTS"] ? `; screenshots in ${process.env["QA_SHOTS"]}` : ""}`);
