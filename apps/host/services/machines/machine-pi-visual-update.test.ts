import { describe, expect, it, spyOn } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { machinePath } from "../../../../packages/protocol/machines.ts";
import { PI_VISUAL_PROTOCOL } from "../../../../packages/protocol/pi-visual.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import type { PushService } from "../notify/push-payload.ts";
import { ADDRESS_PC_TOKEN } from "./address-pc.test-helpers.ts";
import { MachineManager } from "./machines.ts";
import * as ssh from "./ssh-pc.ts";

const READY = { protocol: PI_VISUAL_PROTOCOL, desktop: true };
const DRIVE = { via: "device", role: "drive" };
const HEADERS = { "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" };
const choice = (id: string, enabled: unknown) => new Request(`http://localhost/api/machines/${id}/pi-desktop`, {
  method: "POST", headers: HEADERS, body: JSON.stringify({ enabled }),
});

/** A PC's own Ovis. Both ways in use the real paired-device forward; only the SSH login and discovery are stood in for. */
function scenario(kind: "address" | "ssh", run: (context: {
  manager: MachineManager; id: string; dir: string; asked: string[];
  pc: { visual: unknown; auth: typeof DRIVE; slot: string; token: string };
  restart: () => Promise<MachineManager>;
}) => Promise<void>): Promise<void> {
  return withTempDir("ovis-pi-pc-", async (dir) => {
    const asked: string[] = [], socket = join(dir, "pc.sock");
    const pc = { visual: READY as unknown, auth: DRIVE, slot: "/home/user/herdr.sock", token: ADDRESS_PC_TOKEN };
    const remote = Bun.serve({
      ...(kind === "ssh" ? { unix: socket } : { hostname: "127.0.0.1", port: 0 }),
      fetch(request, server) {
        const path = new URL(request.url).pathname;
        asked.push(`${request.method} ${path}`);
        if (path === "/api/devices/pair/start") return Response.json({ code: "123456" });
        if (path === "/api/devices/pair") return Response.json({ token: pc.token });
        if (request.headers.get("authorization") !== `Device ${pc.token}`) return new Response(null, { status: 401 });
        if (kind === "ssh" && !request.headers.has("x-forwarded-for")) return new Response(null, { status: 403 });
        if (path === "/api/health") return Response.json({ auth: pc.auth, pi_visual: pc.visual, herdr: { version: "0.9.3", protocol: 22 } });
        if (path === "/api/session") return Response.json({ snapshot: { panes: [], agents: [], workspaces: [] } });
        if (path === "/ws" && server.upgrade(request)) return;
        if (path === "/api/pane/pi-visual/workers") return Response.json({ workers: [] });
        return new Response(null, { status: 404 });
      },
      websocket: { message() {} },
    });
    const door = kind === "ssh" ? spyOn(ssh, "openSshPc").mockImplementation(async () => ({
      slot: pc.slot, origin: "http://127.0.0.1:7317", boot: "fixture", socket,
    })) : null;
    const create = () => new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null),
      async () => ({ protocol: 22, version: "fixture", workspaces: [], tabs: [], layouts: [], agents: [], panes: [] }));
    let manager = create();
    try {
      const added = kind === "ssh" ? await manager.addSsh("user@desk:2222", false, 3000) : { machine: await manager.addAddress(remote.url.origin, "123456") };
      if (!("machine" in added)) throw new Error("PC pairing timed out");
      const { id, state } = added.machine;
      expect(state).toBe("connected");
      const restart = async () => {
        await manager.stop(); manager = create();
        for (const until = Date.now() + 3000; !manager.endpoint(id); await Bun.sleep(5)) {
          if (Date.now() > until) throw new Error(`PC did not reconnect (${manager.stateOf(id)})`);
        }
        return manager;
      };
      await run({ manager, id, dir, pc, asked, restart });
    } finally {
      await manager.stop(); door?.mockRestore(); await remote.stop(true);
    }
  });
}

describe("a paired PC's Pi visual support", () => {
  it("does not infer support from a release, an unverified health answer, or a different protocol; never installs an update", () =>
    scenario("address", async ({ id, pc, asked, dir, restart }) => {
      for (const [visual, auth] of [[undefined, DRIVE], [{ protocol: "1" }, DRIVE], [{ protocol: 99, desktop: true }, DRIVE], [READY, { via: "open", role: "drive" }], [READY, { via: "device", role: "watch" }]] as const) {
        pc.visual = visual; pc.auth = auth;
        const manager = await restart();
        const response = await handleMachineRequest(new Request("http://localhost" + machinePath(id, "pane/pi-visual/workers?pane_id=p1")), manager);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ error: { code: "pi_visual_bridge_required", message: expect.stringMatching(/self-built|matching builds/) } });
        expect((await handleMachineRequest(choice(id, true), manager, { owner: true })).status).toBe(409);
        expect(manager.piDesktop(id)).toBe(false);
        expect((await handleMachineRequest(new Request("http://localhost" + machinePath(id, "session")), manager)).status).toBe(200);
      }
      expect(asked.filter((line) => line.startsWith("POST"))).toEqual(["POST /api/devices/pair"]);
      expect(asked).not.toContain("GET /api/pane/pi-visual/workers");
      expect(existsSync(join(dir, "pi-desktop.json"))).toBe(false);
    }));

  it("requires the PC's own desktop switch but leaves its workers available", () =>
    scenario("address", async ({ id, pc, dir, restart }) => {
      for (const desktop of [false, undefined, "true"]) {
        pc.visual = { protocol: PI_VISUAL_PROTOCOL, desktop };
        const manager = await restart();
        const response = await handleMachineRequest(choice(id, true), manager, { owner: true });
        expect(response.status).toBe(409);
        expect(await response.text()).toContain("HERDR_PI_GUACD_ENABLED=1");
        expect((await handleMachineRequest(new Request("http://localhost" + machinePath(id, "pane/pi-visual/workers?pane_id=p1")), manager)).status).toBe(200);
      }
      expect(existsSync(join(dir, "pi-desktop.json"))).toBe(false);
    }));

  for (const kind of ["address", "ssh"] as const) it.skipIf(kind === "ssh" && process.platform === "win32")(`keeps ${kind} opt-in only for that pairing and target; disconnects invalidate the endpoint`, () =>
    scenario(kind, async ({ manager, id, dir, restart, pc }) => {
      const file = join(dir, "pi-desktop.json");
      expect(manager.piVisual(id)).toEqual(READY);
      expect(manager.piDesktop(id)).toBe(false);
      expect(manager.setDesktop(id, true)).toEqual({ enabled: true });
      expect(manager.piDesktop(id)).toBe(true);
      expect(manager.list().find((item) => item.id === id)).toMatchObject({ pi_desktop: true, pi_visual: READY });
      expect(readFileSync(file, "utf8")).not.toContain(pc.token);
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      let closed = 0;
      manager.trackTerminal(id, () => { closed++; });
      const original = manager.endpoint(id);
      manager.patch(id, { enabled: false });
      expect(closed).toBe(1);
      expect(manager.piDesktop(id)).toBe(false);
      expect(manager.piVisual(id)).toBeUndefined();
      expect(() => manager.setDesktop(id, true)).toThrow("disconnected");
      manager.patch(id, { enabled: true });
      const again = await restart();
      expect(again.endpoint(id)).not.toBe(original);
      expect(again.piDesktop(id)).toBe(true);
      if (kind === "ssh") {
        pc.slot = "/home/user/another.sock";
        expect((await restart()).piDesktop(id)).toBe(false);
        pc.slot = "/home/user/herdr.sock";
        const restored = await restart();
        expect(restored.piDesktop(id)).toBe(false);
        restored.setDesktop(id, true);
      }
      // Re-pairing even at the same address/SSH destination is a new target.
      pc.token = "different-pc-device-token";
      writeFileSync(join(dir, `${kind}-pcs`, `${id}.json`), JSON.stringify({ v: 1, token: pc.token }));
      const changed = await restart();
      expect(changed.piDesktop(id)).toBe(false);
      changed.setDesktop(id, true);
      changed.remove(id);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
      expect(changed.piDesktop(id)).toBe(false);
    }));

  it("only changes an opt-in for an owner from this page and lets that owner turn it off while disconnected", () =>
    scenario("address", async ({ manager, id, dir }) => {
      for (const header of ["x-herdr-update", "x-herdr-machine"]) {
        const request = choice(id, true);
        request.headers.delete(header);
        expect((await handleMachineRequest(request, manager, { owner: true })).status).toBe(403);
      }
      expect((await handleMachineRequest(choice(id, true), manager)).status).toBe(403);
      expect((await handleMachineRequest(choice(id, true), manager, { owner: true, readOnly: true })).status).toBe(403);
      expect((await handleMachineRequest(choice(id, "true"), manager, { owner: true })).status).toBe(400);
      expect(manager.piDesktop(id)).toBe(false);
      expect(await (await handleMachineRequest(choice(id, true), manager, { owner: true })).json()).toEqual({ enabled: true });
      expect(manager.piDesktop(id)).toBe(true);
      manager.patch(id, { enabled: false });
      expect(await (await handleMachineRequest(choice(id, false), manager, { owner: true })).json()).toEqual({ enabled: false });
      expect(JSON.parse(readFileSync(join(dir, "pi-desktop.json"), "utf8"))).toEqual({});
    }));
});
