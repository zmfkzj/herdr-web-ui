/**
 * Inspect Pi marker changes in the current client protocol, locally and on a second Ovis
 * paired by loopback address. Both share an isolated test herdr, never a user's pane.
 *
 *   bun run check run bun scripts/terminal-image-attach-probe.ts
 */
import "./test-herdr.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../apps/host/index.ts";
import { paneProcessInfo, paneSendKeys, paneSendText, workspaceClose, workspaceCreate } from "../apps/host/herdr/client.ts";
import type { TerminalWord } from "../packages/wire/v1.ts";
import { testTerminal } from "../packages/terminal/ghostty/testTerminal.test-support.ts";
import { TerminalImageLayer } from "../packages/terminal/terminalImages.ts";

if (process.env["HERDR_TEST_LIVE"] === "1") throw new Error("refuses HERDR_TEST_LIVE=1");

async function until(ready: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (const end = Date.now() + 15_000; !(await ready());) {
    if (Date.now() >= end) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(25);
  }
}

/** Same pairing and paths as the new client's address PCs. No SSH, bridge installation or outside host. */
export async function imageTestPCs(root: string) {
  const distDir = process.env["OVIS_TEST_CLIENT_DIR"];
  const start = (name: string, token: string) => createServer({ port: 0, hostname: "127.0.0.1", token, tailscaleOwner: null, stateDir: join(root, name), sidecar: false, registerBridge: false, accountService: { url: "off" }, ...(distDir && { distDir }) });
  const server = start("local", ""), base = `http://127.0.0.1:${server.port}`;
  let remote: ReturnType<typeof start> | undefined;
  const close = async () => { await server.stop(); await remote?.stop(); };
  try {
    remote = start("remote", crypto.randomUUID());
    const address = `http://127.0.0.1:${remote.port}`, code = remote.context.services.devices.startPairing().code;
    const paired = await fetch(`${base}/api/machines/address`, {
      method: "POST", headers: { origin: base, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
      body: JSON.stringify({ address, code, name: "Pi image fixture" }),
    });
    assert.ok(paired.ok, `Pairing test PCs: ${paired.status}`);
    const { machine: { id: remoteId } } = await paired.json() as { machine: { id: string } };
    const far = `/pc/${encodeURIComponent(remoteId)}`;
    await until(async () => (await fetch(`${base}${far}/v1/load`)).ok, "the loopback PC is ready");
    return { base, remoteId, far, close };
  } catch (error) { await close(); throw error; }
}

/** Unpacked v1 frames. Keep the UTF-8 decoder across splits; only screen/shown and
 * binary payloads count towards seen, as in apps/web/client/terminal/connection.ts. */
export function imageProbeSocket(base: string, pane: string, columns: number, rows: number, print: (text: string) => void, reset?: (columns: number, rows: number) => void) {
  const ws = new WebSocket(`${base.replace("http:", "ws:")}/v1/panes/${encodeURIComponent(pane)}/terminal?viewer=${crypto.randomUUID()}&columns=${columns}&rows=${rows}&fit=always`);
  ws.binaryType = "arraybuffer";
  let decoder = new TextDecoder(), frames = 0;
  ws.onmessage = ({ data }) => {
    if (typeof data === "string") {
      const word = JSON.parse(data) as TerminalWord;
      if (word.type !== "screen" && word.type !== "shown") return;
      if (word.type === "screen") {
        decoder = new TextDecoder();
        reset?.(word.columns, word.rows);
      }
    } else print(decoder.decode(data as ArrayBuffer, { stream: true }));
    ws.send(JSON.stringify({ type: "seen", frames: ++frames }));
  };
  return ws;
}

if (import.meta.main) {
  const root = mkdtempSync(join(tmpdir(), "ovis-terminal-image-probe-"));
  const out = process.env["TERMINAL_IMAGE_PROBE_DIR"] || join(root, "out");
  mkdirSync(out, { recursive: true });
  const cup = (row: number, col: number) => `\x1b[${row + 1};${col + 1}H`;
  const marker = (y: number) => `\x1b]8;;x-pi-image:v1?s=0190abcd-0000-7000-8000-000000000001&ref=pi%3Acall_01%3A0&h=0123456789abcdef0123456789abcdef&c=12&r=6&y=${y}\x1b\\\u2800\x1b]8;;\x1b\\`;
  const draw = [1, 2, 3, 4, 5].map((y) => `${cup(3 + y, 2)}\x1b[48;5;236m            ${marker(y)}\x1b[0m`).join("");
  const stages = [
    { name: "draw", data: `\x1b[2J${draw}${cup(12, 14)}${marker(1)}${cup(20, 0)}`, last: 8 },
    { name: "bare", data: `\x1b7${cup(8, 14)}\x1b[48;5;236m\u2800\x1b[0m\x1b8`, last: 7 },
    { name: "bareAll", data: `\x1b7${[4, 5, 6, 7].map((row) => `${cup(row, 14)}\u2800`).join("")}\x1b8`, last: null },
    { name: "restore", data: `\x1b7${draw}\x1b8`, last: 8 },
  ];
  const pcs = await imageTestPCs(root);
  const closes: (() => void)[] = [];
  let workspace: string | undefined;
  try {
    const created = await workspaceCreate({ label: "ovis-test-terminal-image-probe", cwd: root });
    workspace = created.workspace.workspace_id;
    const pane = created.root_pane.pane_id;
    const attach = async (prefix: string) => {
      const term = await testTerminal({ cols: 80, rows: 24 });
      const layer = new TerminalImageLayer(term, () => null);
      term.parser.registerOscHandler(8, (payload) => { layer.hyperlink(payload); return false; });
      let bytes = "";
      const socket = imageProbeSocket(pcs.base + prefix, pane, 80, 24, (text) => { bytes += text; term.write(text); }, (cols, rows) => {
        layer.reset(); term.reset(); term.resize(cols, rows);
      });
      closes.push(() => { socket.close(); layer.dispose(); term.dispose(); });
      await until(() => !!bytes, "first frame");
      return {
        get bytes() { return bytes; },
        rows() { layer.update(); return layer.placements.map((p) => [p.left, p.firstRow, p.lastRow]); },
        glyph: () => term.buffer.active.getLine(8)?.getCell(14)?.getChars(),
      };
    };
    const local = await attach(""), remote = await attach(pcs.far);
    for (const { name, data } of stages) writeFileSync(join(root, `${name}.bin`), data);
    writeFileSync(join(root, "run.sh"), "for s in draw bare bareAll restore; do until [ -e go-$s ]; do sleep 0.05; done; cat $s.bin; done\nuntil [ -e go-end ]; do sleep 0.1; done\n");
    await paneSendText(pane, "clear; sh run.sh");
    await paneSendKeys(pane, ["Enter"]);
    await until(async () => (await paneProcessInfo(pane))?.foreground_processes?.some((p) => p.name === "sh") === true, "stage script started");
    const result: Record<string, unknown> = {};
    for (const { name, last } of stages) {
      const from = [local.bytes.length, remote.bytes.length] as const;
      const expected = [...last !== null ? [[2, 3, last]] : [], [2, 11, 12]];
      writeFileSync(join(root, `go-${name}`), "");
      await until(() => [local, remote].every((view) => JSON.stringify(view.rows()) === JSON.stringify(expected)), name);
      for (const view of [local, remote]) assert.equal(view.glyph(), "\u2800");
      const a = local.bytes.slice(from[0]), b = remote.bytes.slice(from[1]);
      writeFileSync(join(out, `${name}.local.txt`), a);
      writeFileSync(join(out, `${name}.remote.txt`), b);
      result[name] = { local: local.rows(), remote: remote.rows(), identical: a === b };
    }
    const again = await attach("");
    await until(() => JSON.stringify(again.rows()) === JSON.stringify(local.rows()), "new attachment shows the same cells");
    writeFileSync(join(root, "go-end"), "");
    writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
    console.log(`terminal image attach probe passed: ${out}`);
  } finally {
    for (const close of closes) close();
    if (workspace) await workspaceClose(workspace).catch(() => {});
    await pcs.close();
  }
}
