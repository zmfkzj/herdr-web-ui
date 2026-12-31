import { afterEach, beforeEach, expect, it } from "bun:test";
import { createNext } from "../../../packages/api/index.ts";
import type { Runtime } from "../../../packages/api/runtime.ts";
import type { Wire } from "../../../packages/api/terminals.ts";
import { recorded } from "../../../packages/api/talk.fixture.ts";
import type { SocketData, SocketOwner } from "../core/connections.ts";
import { createGuiViews } from "../core/gui-view.ts";
import { PermissionManager } from "../services/access/permission-manager.ts";
import { GuiViewGrants } from "../services/pi-visual/grants.ts";
import { desktopBinding } from "../services/pi-visual/guacamole.ts";
import type { ViewerSystem } from "../services/pi-visual/viewers.ts";
import { guiMessage, guiTerminal, nextGuiView } from "./gui-view-next.ts";
import { nextRoutes } from "./next-routes.ts";
import type { RouteRequest } from "./route-request.ts";

const ORIGIN = "http://127.0.0.1:8888", COOKIE = `ovis_stream_${"a".repeat(32)}=1`;
const earlier = process.env["HERDR_PI_GUACD_ENABLED"];
beforeEach(() => { process.env["HERDR_PI_GUACD_ENABLED"] = "1"; });
afterEach(() => { if (earlier === undefined) delete process.env["HERDR_PI_GUACD_ENABLED"]; else process.env["HERDR_PI_GUACD_ENABLED"] = earlier; });
const until = async (ready: () => boolean) => {
  for (const end = Date.now() + 2000; !ready() && Date.now() < end;) await Bun.sleep(5);
  expect(ready()).toBe(true);
};

/** Real /v1 routes, runtime input guards, receipts, Enter attribution and grant store. Only the runtime and /proc are fixtures. */
async function fixture() {
  const grants = new GuiViewGrants(), screen = await recorded("pi/recordings/1.4.0-draft.ansi");
  const opened: string[] = [], sent: string[] = [];
  const state = { log: "", own: "p", pi: true, fails: false, draft: "", endpoint: {}, reads: 0, identified: 0 };
  const log = (worker: string, pid = 12, at = Date.now()) => { state.log += `${new Date(at).toISOString()} [gui] main pid=${pid} view ${worker}: client not opened (headless)\n`; };
  const system: ViewerSystem = {
    supported: () => true, myUid: () => 10, uid: () => 10, foreground: async (id) => id === state.own ? [12] : [],
    environ: () => ({ HOME: "/demo" }), tail: (path) => { state.reads++; return path.endsWith("/gui.log") ? state.log : undefined; },
    ppid: () => 1, cmdline: () => undefined, startedAt: () => 0, privateDir: () => false, privateFile: () => undefined, realpath: (path) => path,
  };
  const gui = createGuiViews({ clients: new Set(), visual: { grants, isPi: async () => { state.identified++; return state.pi; }, runSystem: system } });
  const runtime: Runtime = {
    kind: "herdr", own: () => state.own,
    async open() {
      return { look(reader) { reader.screen({ columns: 80, rows: 24 }); reader.shown(); return { read() {}, leave() {} }; }, size() {}, leave: async () => {},
        type: async (bytes) => { sent.push(new TextDecoder().decode(bytes)); if (state.fails) throw new Error("not typed"); } };
    },
    read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }),
    state: async () => ({ agent: "pi", status: "idle", mark: "1", since: null }),
    screen: async () => screen.replace("leftover draft", state.draft), history: async () => "",
    running: async () => ({ folder: "/none", processes: [{ pid: 2 ** 30, argv: ["pi"] }], session: null }),
    type: async (_, input) => {
      if ("text" in input) state.draft = input.text;
      if ("key" in input) { sent.push(state.draft); state.draft = ""; log("W1"); }
    },
    watched: async () => false, seen: async () => false, change: () => { throw new Error("unused"); },
  };
  const next = createNext(runtime), machines = { endpoint: () => state.endpoint, piDesktop: () => true };
  let socket: SocketOwner | undefined;
  const route = (path: string, body?: object, watch = false, cookie = COOKIE) => {
    const access = { level: "full", role: watch ? "watch" : "drive", via: "local" } as const;
    const permissions = new PermissionManager(access, { loopback: true, forwarded: false, untilRefused: undefined });
    const url = new URL(path, ORIGIN), headers = new Headers({ origin: ORIGIN, ...cookie && { cookie } });
    const request = new Request(url, { headers, ...body && { method: "POST", body: JSON.stringify(body) } });
    const ctx = {
      peer: { kind: "socket" }, services: { next, core: { gui, machines }, options: {}, devices: {}, guiViewGrants: grants, overTailnet: () => false },
      timeout() {}, upgrade(_request: Request, { data }: { data: SocketData }) { socket = data.relay; return true; },
    };
    return { url, request, headers: new Headers(), pathname: url.pathname, ctx, permissions, access, pairedDevice: null } as unknown as RouteRequest;
  };
  const connect = (viewer: string, watch = false, cookie = COOKIE) => {
    const request = route(`/v1/panes/p/terminal?viewer=${viewer}&columns=80&rows=24`, undefined, watch, cookie);
    expect(nextRoutes(request)).toBeUndefined();
    const client = socket!, output: string[] = [];
    client.bind({ getBufferedAmount: () => 0, large: () => 0, close() {}, send(text) {
      output.push(String(text));
      if (typeof text === "string" && JSON.parse(text).type === "gui-view") opened.push(`${viewer}:${JSON.parse(text).worker}`);
      return 1;
    } });
    return { request, client, output };
  };
  return { grants, opened, sent, state, log, route, connect, async close() { gui.close(); await next.stop(); } };
}

it("confirms only delivered terminal Enters against that Pi's gui.log, on the submitting socket and browser", async () => {
  const f = await fixture();
  const a = f.connect("one", false, ""), b = f.connect("two");
  try {
    await until(() => a.output.length > 0 && b.output.length > 0);
    a.client.message(JSON.stringify({ type: "gui-view", worker: "forged" }));
    a.client.message(Buffer.from("/gui view W1"));
    await until(() => f.sent.length === 1);
    expect([f.state.reads, f.grants.count()]).toEqual([0, 0]);
    f.log("old", 12, Date.now() - 5000);
    a.client.message(Buffer.from("\r"));
    await until(() => f.state.reads > 0);
    expect(f.grants.count()).toBe(0);
    f.log("other", 123); f.log("W1");
    await until(() => f.opened.length > 0);
    expect(f.opened).toEqual(["one:W1"]);
    const issued = a.request.headers.get("set-cookie")!.split(";")[0]!;
    const origin = { machine: "local", binding: desktopBinding(new Request(ORIGIN, { headers: { cookie: issued } })) };
    expect(f.grants.find(origin, "p", "W1")?.worker).toBe("W1");
    expect(f.grants.find({ ...origin, binding: desktopBinding(b.request.request) }, "p", "W1")).toBeUndefined();
    expect(f.grants.find({ ...origin, binding: desktopBinding(a.request.request) }, "p", "W1")).toBeUndefined();
    expect(f.grants.find(origin, "other-pane", "W1")).toBeUndefined();
  } finally { a.client.close(1000); b.client.close(1000); await f.close(); }
});

it("never follows a watch, a refused write, or a viewer name reused by a different socket", async () => {
  const f = await fixture(), watch = f.connect("watch", true), first = f.connect("same");
  try {
    watch.client.message(Buffer.from("/gui view W1\r"));
    first.client.message(Buffer.from("\x1b[A\r"));
    await until(() => f.state.reads > 0);
    const again = f.connect("same");
    f.log("W1");
    f.state.fails = true;
    again.client.message(Buffer.from("/gui view W2\r"));
    await until(() => f.sent.length === 2);
    // Keep observing across the log poll; a grant or a notification ends the check immediately.
    for (const end = Date.now() + 450; Date.now() < end && !f.opened.length && !f.grants.count();) await Bun.sleep(10);
    expect(f.sent).toEqual(["\x1b[A\r", "/gui view W2\r"]);
    expect([f.opened, f.grants.count()]).toEqual([[], 0]);
    again.client.close(1000);
  } finally { first.client.close(1000); watch.client.close(1000); await f.close(); }
});

it("never grants a non-Pi Enter, and resolves a moved pane by its runtime id rather than the client-supplied name", async () => {
  const f = await fixture();
  f.state.pi = false;
  const other = f.connect("shell");
  try {
    other.client.message(Buffer.from("/gui view W1\r"));
    await until(() => f.state.identified > 0);
    expect(f.state.reads).toBe(0);
    f.state.pi = true;
    f.state.own = "moved";
    const moved = f.connect("new");
    moved.client.message(Buffer.from("\x1b[A\r"));
    await until(() => f.sent.length === 2);
    f.log("main");
    await until(() => f.opened.length > 0);
    const origin = { machine: "local", binding: desktopBinding(moved.request.request) };
    expect(f.grants.find(origin, "moved", "main")).toBeDefined();
    expect(f.grants.find(origin, "p", "main")).toBeUndefined();
    moved.client.close(1000);
  } finally { other.client.close(1000); await f.close(); }
});

it("returns the confirmed chat worker only on the original Pi delivery, never on a replay or a refused draft", async () => {
  const f = await fixture(), request = crypto.randomUUID();
  const ask = async (text: string, id = request) => {
    const response = await nextRoutes(f.route("/v1/panes/p/message", { request: id, text, files: [], guiView: "forged" })) as Response;
    return response.json();
  };
  try {
    const delivery = ask("/gui view w1");
    await until(() => f.state.reads > 0);
    expect(f.grants.count()).toBe(0);
    expect(await delivery).toMatchObject({ request, result: "delivered", guiView: "W1" });
    const origin = { machine: "local", binding: desktopBinding(new Request(ORIGIN, { headers: { cookie: COOKIE } })) };
    const grant = f.grants.find(origin, "p", "W1")!;
    expect(f.grants.take(grant)).toBe(true);
    expect(await ask("/gui view other")).toEqual({ request, result: "delivered" });
    f.state.draft = "already here";
    expect(await ask("/gui view W1", crypto.randomUUID())).toMatchObject({ result: "refused", why: "draft" });
    expect(f.sent).toEqual(["/gui view w1"]);
    expect(f.grants.count()).toBe(0);
  } finally { await f.close(); }
});

it("does not grant an unconfirmed target, a revoked delivery, or an instruction from another page", async () => {
  const f = await fixture();
  try {
    const route = f.route("/v1/panes/p/message"), view = nextGuiView(route, null, "p")!;
    route.request.headers.set("origin", "https://elsewhere.example");
    expect(nextGuiView(route, null, "p")).toBeUndefined();
    const plain = f.route("/v1/panes/p/message");
    plain.request.headers.delete("origin");
    expect(nextGuiView(plain, null, "p")).toBeUndefined();
    view.submitted("/gui view W1", Date.now());
    f.log("W2");
    expect(await view.delivered(new AbortController().signal)).toBeUndefined();
    const revoked = nextGuiView(f.route("/v1/panes/p/message"), null, "p")!;
    revoked.submitted("/gui view", Date.now());
    f.log("W3");
    expect(await revoked.delivered(AbortSignal.abort())).toBeUndefined();
    expect(f.grants.count()).toBe(0);
  } finally { await f.close(); }
});

it("requires a current PC, an acknowledged Enter or matching fresh message, and never a watch or client assertion", async () => {
  const f = await fixture();
  try {
    const route = f.route("/pc/b/v1/panes/p/terminal"), view = nextGuiView(route, "b", "p")!;
    expect(nextGuiView(f.route("/v1/panes/p/terminal?watches=1"), null, "p")).toBeUndefined();
    const device = f.route("/v1/panes/p/terminal");
    device.request.headers.set("x-ovis-client", "sdk");
    expect(nextGuiView(device, null, "p")).toBeUndefined();
    let far!: Wire;
    const heard: string[] = [];
    const line = guiTerminal({ bind(wire) { far = wire; }, message() {}, close() {} }, view, true);
    line.bind({ send(raw) { heard.push(String(raw)); }, close() {} });
    const confirmed = JSON.stringify({ type: "gui-view", worker: "W3" });
    far.send(JSON.stringify({ type: "here", types: true, goes_on: true, typed: 6, mark: "old" }));
    line.message(confirmed); far.send(confirmed);
    line.message(Buffer.from("\r")); far.send(confirmed);
    expect(f.grants.count()).toBe(0);
    far.send(JSON.stringify({ type: "typed", bytes: 7 })); far.send(confirmed); far.send(confirmed);
    expect(heard.filter((word) => word === confirmed)).toHaveLength(1);
    const origin = { machine: "b", binding: desktopBinding(route.request), connection: f.state.endpoint };
    expect(f.grants.find(origin, "p", "W3")).toBeDefined();
    expect(f.grants.find({ ...origin, connection: {} }, "p", "W3")).toBeUndefined();
    const request = crypto.randomUUID();
    const submit = (worker?: string, id = request) => guiMessage(view, f.route("/pc/b/v1/panes/p/message", { request, text: "/gui view W4", files: [], guiView: "W4" }).request,
      async () => Response.json({ request: id, result: "delivered", guiView: worker }));
    await submit();
    expect(await (await submit("other")).json()).toEqual({ request, result: "delivered" });
    expect(await (await submit("W4", crypto.randomUUID())).json()).not.toHaveProperty("guiView");
    expect(f.grants.count()).toBe(1);
    expect(await (await submit("W4")).json()).toEqual({ request, result: "delivered", guiView: "W4" });
    expect(f.grants.find(origin, "p", "W4")).toBeDefined();
    f.state.endpoint = {};
    expect(view.grant("W5")).toBe(false);
    line.close(1000);
  } finally { await f.close(); }
});
