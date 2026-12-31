import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unmanagedUpdateStatus } from "../../../packages/protocol/update.ts";
import { CompletionTracker } from "../panes/completion.ts";
import { ADDRESS_PC_TOKEN, saveAddressPc } from "../services/machines/address-pc.test-helpers.ts";
import { MachineManager } from "../services/machines/machines.ts";
import { FORK_UPDATE_ONLY } from "../services/machines/pc-update.ts";
import type { PushService } from "../services/notify/push-payload.ts";
import { handleMachineRequest } from "./machine-api.ts";

// This also covers the address PC at the far end of an SSH link. Even a revision-bound offer
// names the peer's choice of release, never a build we prepared in this checkout.
it("shows a paired PC's version but never starts, checks or cancels a published update there", async () => {
  const id = "00000000-0000-4000-8000-000000000001", revision = "f".repeat(40);
  const dir = mkdtempSync(join(tmpdir(), "ovis-own-update-"));
  const requests: string[] = [];
  const peer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request, server) {
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (request.headers.get("authorization") !== `Device ${ADDRESS_PC_TOKEN}`) return new Response(null, { status: 401 });
    if (path === "/api/updates") return Response.json({ ...unmanagedUpdateStatus(), managed: true, blocked_reason: null, available: true,
      current_version: "0.4.16", latest_version: "0.4.18", current_revision: "c".repeat(40), latest_revision: revision, revision_bound_install: true });
    if (path === "/api/health") return Response.json({ herdr: { version: "0.9.3", protocol: 22 } });
    if (path === "/api/session") return Response.json({ snapshot: { version: "0.9.3", protocol: 22, workspaces: [], tabs: [], panes: [], layouts: [], agents: [] } });
    if (path === "/ws" && server.upgrade(request, { data: undefined })) return;
    return new Response(null, { status: 404 });
  }, websocket: { message() {} } });
  saveAddressPc(dir, { id, name: "Home server", address: `http://127.0.0.1:${peer.port}`, enabled: true });
  const manager = new MachineManager(dir, { seed() {} } as unknown as PushService, new CompletionTracker(null), async () => { throw new Error("local offline"); });
  const ask = (method: "POST" | "DELETE", body?: unknown) => handleMachineRequest(new Request(`http://localhost:7317/api/machines/${id}/update`, {
    method, headers: { origin: "http://localhost:7317", "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), manager, { readOnly: false, owner: true });
  try {
    const offer = () => manager.list().find((machine) => machine.id === id)?.ovis_update;
    const deadline = Date.now() + 3500;
    while (!offer() && Date.now() < deadline) await Bun.sleep(10);
    expect(offer()).toMatchObject({ updatable: false, reason: FORK_UPDATE_ONLY, latest_version: "0.4.18", revision });
    for (const body of [undefined, { revision }]) {
      const response = await ask("POST", body);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "update_unavailable", message: FORK_UPDATE_ONLY } });
    }
    expect(await (await ask("DELETE")).json()).toEqual({ cancelled: false });
    expect(requests.filter((path) => path.includes("/api/updates"))).toEqual(["GET /api/updates"]);
    expect(requests.filter((path) => path.startsWith("POST "))).toEqual([]);
  } finally {
    await manager.stop();
    await peer.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
