import { describe, expect, it, mock } from "bun:test";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import type { MachineManager } from "../machines/machines.ts";

// A paired PC now runs its own Ovis. The hub's desktop switch changes the registration, not that PC's installation.
const PC = "00000000-0000-4000-8000-000000000001";
const origin = "http://localhost:7317";
function fixture() {
  const setDesktop = mock((_id: string, enabled: boolean) => ({ enabled }));
  const update = mock(() => ({ job_id: "unexpected" }));
  const pcs = { setDesktop, update, piVisual: () => undefined } as unknown as MachineManager;
  const ask = (path: string, owner: boolean, body: unknown, headers: Record<string, string> = { "x-herdr-update": "1" }, readOnly = false) =>
    handleMachineRequest(new Request(`${origin}/api/machines/${PC}/${path}`, {
      method: "POST", headers: { origin, "x-herdr-machine": "1", "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    }), pcs, { owner, readOnly });
  return { ask, setDesktop, update };
}

describe("a paired PC's Pi desktop", () => {
  it("never installs or updates a bridge for this feature", async () => {
    const { ask, update, setDesktop } = fixture();
    expect((await ask("update-bridge", true, { feature: "pi-visual", revision: "r1" })).status).toBe(404);
    expect((await ask("pi-desktop", true, { enabled: true })).status).toBe(200);
    expect(setDesktop).toHaveBeenCalledWith(PC, true);
    expect(update).not.toHaveBeenCalled();
  });

  it("turns viewing on or off only for the owner, from this app's own page", async () => {
    const { ask, setDesktop } = fixture();
    const enable = { enabled: true };
    expect((await ask("pi-desktop", false, enable)).status).toBe(403);
    expect((await ask("pi-desktop", true, enable, {})).status).toBe(403);
    expect((await ask("pi-desktop", true, enable, { origin: "https://elsewhere.example", "x-herdr-update": "1" })).status).toBe(403);
    expect((await ask("pi-desktop?enabled=true", true, enable)).status).toBe(403);
    expect((await ask("pi-desktop", true, enable, undefined, true)).status).toBe(403);
    expect((await ask("pi-desktop", true, { enabled: "yes" })).status).toBe(400);
    expect(setDesktop).not.toHaveBeenCalled();
    for (const enabled of [true, false]) {
      expect((await ask("pi-desktop", true, { enabled })).status).toBe(200);
      expect(setDesktop).toHaveBeenLastCalledWith(PC, enabled);
    }
  });

  it("leaves opening a pane's desktop to a driver, not to the owner's update guard", async () => {
    const { ask } = fixture();
    const path = "pane/pi-visual/desktop?pane_id=p1";
    expect((await ask(path, false, {}, {})).status).toBe(503); // the PC is offline
    expect((await ask(path, false, {}, {}, true)).status).toBe(403);
  });
});
