import { expect, it } from "bun:test";
import { createServer as tcpServer, type Socket } from "node:net";
import type { PiDesktopTicket } from "../../../packages/protocol/pi-visual.ts";
import type { ServerInstance } from "../index.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { openAddressPcForward } from "../services/machines/address-pc.ts";
import { GuiViewGrants } from "../services/pi-visual/grants.ts";
import { desktopBinding, instruction, InstructionParser } from "../services/pi-visual/guacamole.ts";
import { VisualError } from "../services/pi-visual/identity.ts";
import { RemoteDesktops } from "../services/pi-visual/relay.ts";
import type { VisualDependencies } from "../services/pi-visual/service.ts";

const session = "a".repeat(64);
const auto = { session, worker: "W1", viewerPid: 42, readOnly: true, width: 1024, height: 768 };
const path = "/api/pane/pi-visual/desktop?pane_id=p1";
const credentials = { authorization: "Bearer test-visual" };
const options = { token: "test-visual", machines: true, sidecar: false, tailscaleOwner: null, accountService: { url: "off" } };
const fixture = (guacdPort: number): Partial<VisualDependencies> => ({
  guacdPort, discovery: () => true, probe: async () => "ready",
  identity: async (paneId, expected) => {
    if (paneId !== "p1" || expected !== undefined && expected !== session) throw new VisualError("pi_session_changed", "Pi session changed", 409);
    return { paneId, session, sessionId: "test-pi", path: "/test/pi.jsonl", cwd: null };
  },
  workers: () => ({ session, sessionId: "test-pi", observedAt: 0, source: "original-pi-orche-records", workers: [], truncated: false }),
  viewers: async () => [{ worker: "W1", port: 3390, display: "wayland-virtual-1", pid: 42, startedAt: 1, piStartedAt: 1, fingerprint: "ab".repeat(32), password: "fixture-only" }],
});

/** A loopback guacd stand-in. These tests exercise the actual host's admission, dispatch and WebSocket handling. */
async function withDesktop(run: (server: ServerInstance, origin: string) => Promise<void>) {
  const sockets = new Set<Socket>();
  const guacd = tcpServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const parser = new InstructionParser(([op]) => {
      if (op === "select") socket.write(instruction("args", "VERSION_1_6_0", "cert-fingerprints", "password"));
      if (op === "connect") socket.write(instruction("ready", "test-desktop"));
    });
    socket.setEncoding("utf8").on("data", (data) => parser.write(String(data)));
  });
  await new Promise<void>((resolve) => guacd.listen(0, "127.0.0.1", resolve));
  const previous = process.env["HERDR_PI_GUACD_ENABLED"];
  process.env["HERDR_PI_GUACD_ENABLED"] = "1";
  try {
    const piVisual = fixture((guacd.address() as { port: number }).port);
    await withTestServer({ ...options, piVisual }, (server) => run(server, `http://127.0.0.1:${server.port}`));
  } finally {
    if (previous === undefined) delete process.env["HERDR_PI_GUACD_ENABLED"]; else process.env["HERDR_PI_GUACD_ENABLED"] = previous;
    for (const socket of sockets) socket.destroy();
    guacd.close();
  }
}

it("routes local and local-alias Pi reads behind authentication and does not mistake a browser's command field for a grant", () => withDesktop(async (server, origin) => {
  for (const prefix of ["/api/", "/api/machines/local/"]) {
    const read = `${origin}${prefix}pane/pi-visual/workers?pane_id=p1`;
    expect((await fetch(read)).status).toBe(401);
    const response = await fetch(read, { headers: credentials });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ session, workers: [] });
    expect((await fetch(`${read}&session=wrong`, { headers: credentials })).status).toBe(409);
  }
  const desktop = (site: string) => fetch(origin + path, { method: "POST", headers: { ...credentials, origin: site }, body: JSON.stringify({ ...auto, command: { worker: "W1", ageMs: 0 } }) });
  expect(await (await desktop("https://foreign.example")).json()).toMatchObject({ error: { code: "invalid_origin" } });
  expect(await (await desktop(origin)).json()).toMatchObject({ error: { code: "gui_view_required" } });
  expect(server.context.services.remoteDesktops).not.toBeNull();
}));

it("checks the desktop's device, cookie, machine and origin before upgrading, then ends it on a role change", () => withDesktop(async (server, origin) => {
  const { devices, guiViewGrants } = server.context.services;
  const { device, token } = devices.pair(devices.startPairing().code, "Desktop driver", "drive")!;
  const headers = { cookie: `ovis_device=${token}; browser=first`, origin };
  const other = { ...headers, cookie: `ovis_device=${token}; browser=other` };
  const binding = desktopBinding(new Request(origin, { headers }), device.id);
  guiViewGrants.observe({ machine: "local", binding, deviceId: device.id }, "p1", "/gui view W1");
  const issue = (using = headers) => fetch(origin + path, { method: "POST", headers: using, body: JSON.stringify(auto) });
  expect((await issue(other)).status).toBe(403);
  const answer = await issue();
  expect(answer.status).toBe(200);
  const { ticket } = await answer.json() as PiDesktopTicket;
  expect((await issue()).status).toBe(403);
  const url = `${origin}/ws?pi_desktop_ticket=${ticket}`;
  expect((await fetch(url, { headers: other })).status).toBe(403);
  expect((await fetch(url, { headers: { ...headers, origin: "https://foreign.example" } })).status).toBe(403);
  expect((await fetch(`${url}&machine_id=elsewhere`, { headers })).status).toBe(403);
  const Client = WebSocket as unknown as new (url: string, options: { headers: Record<string, string>; protocols: string[] }) => WebSocket;
  const ws = new Client(url.replace(/^http/, "ws"), { headers, protocols: ["guacamole"] });
  const first = Promise.withResolvers<string>(), closed = Promise.withResolvers<void>();
  ws.onmessage = (event) => first.resolve(String(event.data));
  ws.onclose = () => { first.resolve("closed"); closed.resolve(); };
  try {
    expect(await first.promise).toBe(instruction("", "test-desktop"));
    expect(ws.protocol).toBe("guacamole");
    expect((await fetch(url, { headers })).status).toBe(403); // one use
    devices.update(device.id, { role: "watch" });
    await closed.promise;
    expect((await issue()).status).toBe(403);
  } finally { ws.close(); }
}), 10_000);

it("checks both the browser and the paired PC's own grant across the address/SSH device forward", () => withDesktop(async (server, origin) => {
  const { devices, guiViewGrants } = server.context.services;
  const { device, token } = devices.pair(devices.startPairing().code, "Ovis on another PC", "drive")!;
  const forward = openAddressPcForward(origin, token, () => {});
  const grants = new GuiViewGrants();
  const hub = new RemoteDesktops({
    endpoint: () => forward.endpoint, piVisual: () => ({ protocol: 1, desktop: true }),
    piDesktop: () => true, trackTerminal: () => () => {},
  }, grants);
  try {
    const url = new URL(path, "https://hub.example");
    const request = () => new Request(url, { method: "POST", headers: { cookie: "browser=first" }, body: JSON.stringify(auto) });
    const binding = desktopBinding(request());
    grants.observe({ machine: "desk", binding, connection: forward.endpoint }, "p1", "/gui view W1");
    // The hub's word alone is not authority on a paired PC. Its own terminal handler must see that command too.
    expect(await (await hub.issue(request(), "desk", url)).json()).toMatchObject({ error: { code: "gui_view_required" } });
    const fromHub = new Request(origin, { headers: { authorization: `Device ${token}` } });
    guiViewGrants.observe({ machine: "local", binding: desktopBinding(fromHub, device.id), deviceId: device.id }, "p1", "/gui view W1");
    const response = await hub.issue(request(), "desk", url);
    expect(response.status).toBe(200);
    const { ticket } = await response.json() as PiDesktopTicket;
    const relay = await hub.open(hub.take(ticket, binding)!);
    const first = Promise.withResolvers<string>();
    relay.bind({ send(frame) { first.resolve(frame); return frame.length; }, close() { first.resolve("closed"); }, getBufferedAmount: () => 0 });
    expect(await first.promise).toBe(instruction("", "test-desktop"));
    expect(grants.count()).toBe(0);
    expect(guiViewGrants.count()).toBe(0);
  } finally { hub.close(); forward.close(); }
}), 10_000);
