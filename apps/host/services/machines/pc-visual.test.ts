import { expect, it } from "bun:test";
import { createServer, type Socket } from "node:net";
import { withEnv } from "../../../../packages/protocol/fs-test-helpers.ts";
import { machinePath } from "../../../../packages/protocol/machines.ts";
import { PI_VISUAL_PROTOCOL, type ImageReviewDocument } from "../../../../packages/protocol/pi-visual.ts";
import { withTestServer } from "../../server-test-helpers.ts";
import { newStreamKey, streamCookie } from "../access/devices.ts";
import { instruction, InstructionParser } from "../pi-visual/guacamole.ts";
import { withFakeRoster } from "./pc-browser-panels.test-helpers.ts";
import { within } from "./machines.test-helpers.ts";

const session = "a".repeat(64), image = new Uint8Array([137, 80, 78, 71]);
const serverOptions = { tailscaleOwner: null, registerBridge: false, sidecar: false, accountService: { url: "off" } } as const;
const Client = WebSocket as unknown as new (url: string, options: { headers: Record<string, string>; protocols?: string[] }) => WebSocket;

async function enterCommand(from: string, machine: string, cookie: string): Promise<void> {
  const terminal = new Client(`${from.replace(/^http/, "ws")}/ws?machine_id=${machine}`, { headers: { cookie, origin: from } });
  const typed = Promise.withResolvers<unknown>();
  terminal.onopen = () => terminal.send(JSON.stringify({ type: "input", id: 9, pane_id: "t1", text: "/gui view W1\r" }));
  terminal.onmessage = ({ data }) => {
    const frame = JSON.parse(String(data));
    if (frame.type === "input-result") typed.resolve(frame);
  };
  terminal.onclose = () => typed.reject(new Error("the PC's terminal closed"));
  try { expect(await within(typed.promise, "the PC did not acknowledge the input")).toMatchObject({ id: 9, ok: true }); }
  finally { terminal.close(); }
}

/** Two real Ovis servers, a paired device and a fake guacd. No host's Pi, SSH account or desktop is used. */
it("reads another PC's workers and annotations and relays only a desktop the owner opted into", async () => {
  const sockets = new Set<Socket>();
  const guacd = createServer((socket) => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket));
    const parser = new InstructionParser(([op]) => {
      if (op === "select") socket.write(instruction("args", "VERSION_1_6_0", "hostname", "port", "cert-fingerprints"));
      if (op === "connect") socket.write(instruction("ready", "paired-pc"));
    });
    socket.on("data", (data) => parser.write(String(data)));
  });
  await new Promise<void>((resolve) => guacd.listen(0, "127.0.0.1", resolve));
  try {
    await withEnv({ HERDR_PI_GUACD_ENABLED: "1" }, () => withFakeRoster("pi-paired-", () =>
      withTestServer({ ...serverOptions, token: crypto.randomUUID(), piVisual: {
        guacdPort: (guacd.address() as { port: number }).port,
        probe: async () => "ready", discovery: () => true,
        viewers: async () => [{ worker: "W1", port: 3391, display: "wayland-virtual-1", pid: 42, startedAt: 1, piStartedAt: 1, fingerprint: "ab".repeat(32), password: "fixture-only" }],
        identity: async (paneId) => ({ paneId, sessionId: "remote-pi", session, cwd: null, path: "/fixture/pi.jsonl" }),
        image: async () => ({ bytes: image, mediaType: "image/png" }),
        workers: ({ sessionId, session }) => ({ sessionId, session, workers: [], observedAt: 0, truncated: false, source: "original-pi-orche-records" }),
      } }, (pc) => withTestServer(serverOptions, async (hub) => {
        await pc.statusReady;
        const from = `http://127.0.0.1:${hub.port}`, there = `http://127.0.0.1:${pc.port}`;
        const { machines } = hub.context.services.core;
        const added = await machines!.addAddress(there, pc.context.services.devices.startPairing().code);
        const { id } = added;
        expect(added).toMatchObject({ state: "connected", pi_visual: { protocol: PI_VISUAL_PROTOCOL, desktop: true }, pi_desktop: false });
        const { devices, remoteDesktops } = hub.context.services;
        const watcher = devices.pair(devices.startPairing().code, "Observer", "watch")!;
        const cookie = streamCookie(newStreamKey(), false).split(";")[0]!;
        const headers = { origin: from, cookie, "x-herdr-machine": "1", "content-type": "application/json" };
        const choose = (enabled: boolean) => fetch(from + machinePath(id, "pi-desktop"), {
          method: "POST", headers: { ...headers, "x-herdr-update": "1" }, body: JSON.stringify({ enabled }),
        });
        const ask = (route: string, method = "GET", value?: unknown, watch = false) => fetch(from + machinePath(id, `pane/pi-visual/${route}${route.includes("?") ? "&" : "?"}pane_id=t1`), {
          method, headers: { ...headers, ...(watch ? { authorization: `Device ${watcher.token}` } : {}) },
          ...(value === undefined ? {} : { body: JSON.stringify(value) }),
        });
        for (const route of ["workers", "viewers", "review", "review/image", "review/open", "desktop"]) {
          expect((await ask(route, "GET", undefined, true)).status).toBe(403);
        }
        expect(await (await ask("workers")).json()).toMatchObject({ sessionId: "remote-pi", session });
        const opened = await (await ask("review/open", "POST", { source: { kind: "conversation", ref: "image" }, session })).json() as ImageReviewDocument;
        const query = `?session=${session}&id=${opened.id}`;
        const annotations = [{ id: "one", x: 0, y: 0, width: 1, height: 1, text: "fix here", resolved: false }];
        expect((await ask("review" + query, "PUT", { revision: opened.revision, annotations })).status).toBe(200);
        expect(await (await ask("review" + query)).json()).toMatchObject({ revision: 1, annotations });
        expect(pc.context.services.piVisual.store.get(session, opened.id).annotations).toEqual(annotations);
        const bytes = await ask("review/image" + query);
        expect(bytes.headers.get("x-content-type-options")).toBe("nosniff");
        expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(image);
        expect(await (await ask("viewers")).json()).toMatchObject({ desktop: { state: "disabled", action: "enable_pc" } });
        const manual = { session, port: 3391, password: "one time", fingerprint: "ab".repeat(32), width: 800, height: 600, readOnly: true };
        expect((await ask("desktop", "POST", manual)).status).toBe(409);
        expect((await choose(true)).status).toBe(200);
        expect(await (await ask("viewers")).json()).toMatchObject({ desktop: { state: "ready" } });
        const auto = { session, worker: "W1", viewerPid: 42, width: 800, height: 600, readOnly: true };
        expect((await ask("desktop", "POST", { ...auto, command: { worker: "W1", ageMs: 0 } })).status).toBe(403);
        await enterCommand(from, id, cookie);
        const ticket = await ask("desktop", "POST", auto);
        expect(ticket.status).toBe(200);
        const response = await ticket.json() as { ticket: string };
        expect((await ask("desktop", "POST", auto)).status).toBe(403);
        const socket = new Client(`ws://127.0.0.1:${hub.port}/ws?pi_desktop_ticket=${response.ticket}`, { headers: { origin: from, cookie }, protocols: ["guacamole"] });
        const first = Promise.withResolvers<string>(), closed = Promise.withResolvers<void>();
        socket.onmessage = ({ data }) => first.resolve(String(data));
        socket.onclose = () => { closed.resolve(); first.reject(new Error("desktop closed before its first frame")); };
        try {
          expect(await within(first.promise, "the paired PC's desktop did not open")).toBe(instruction("", "paired-pc"));
          expect(remoteDesktops!.openCount(id)).toBe(1);
          expect((await choose(false)).status).toBe(200);
          await within(closed.promise, "turning off desktop viewing did not close its socket");
          expect(remoteDesktops!.openCount(id)).toBe(0);
          expect((await ask("workers")).status).toBe(200);
        } finally { socket.close(); }
      }))));
  } finally {
    for (const socket of sockets) socket.destroy();
    guacd.close();
  }
}, 20_000);
