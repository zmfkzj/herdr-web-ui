import type { PcUpdateOffer } from "../../../../packages/protocol/machines.ts";
import { isAdded, PcUpdateRefused, type Runtime } from "./machines-parts.ts";
import type { MachineManager } from "./machines.ts";
import { FORK_UPDATE_ONLY, offerFromStatus, readOwnStatus } from "./pc-update.ts";

/**
 * The MachineManager this group belongs to, as far as the group uses it. Each member is read or called on the manager
 * when the group's code reaches it, so a spy on the manager sees every call. Of the manager's collections only the
 * writes the group makes are open to it.
 */
export type UpdateManager = Readonly<Pick<MachineManager,
  | "stopped" | "ownOfferMs" | "updateRunning" | "emit">> & {
  readonly machines: ReadonlyMap<string, Runtime>;
};

/**
 * A PC's own update service is read-only in this fork. Pairing (even over SSH) is not permission to
 * replace a PC's independently managed Ovis with what its updater would download.
 */
export class MachineUpdates {
  constructor(private readonly manager: UpdateManager) {}

  updateOffer(runtime: Runtime): PcUpdateOffer | null {
    const machine = runtime.machine;
    // a disabled PC is not this app's to touch
    if (machine.kind === "hc" || !machine.enabled || machine.state !== "connected" || !runtime.ownOffer) return null;
    return { ...runtime.ownOffer, revision: runtime.offerRevision ?? null, updatable: false, reason: FORK_UPDATE_ONLY };
  }
  watchOwnOffer(runtime: Runtime, generation: number): void {
    if (!isAdded(runtime.machine.kind)) return;
    const read = async () => {
      const endpoint = runtime.endpoint;
      if (runtime.offerReading === generation || !endpoint || generation !== runtime.generation || this.manager.stopped) return;
      runtime.offerReading = generation;
      let offer: PcUpdateOffer | null = null;
      let revision: string | undefined;
      // a server too old to tell its status offers nothing
      try {
        const status = await readOwnStatus(endpoint);
        offer = offerFromStatus(status);
        if (offer && typeof status?.latest_revision === "string") revision = status.latest_revision;
      } catch { }
      finally { if (runtime.offerReading === generation) runtime.offerReading = undefined; }
      if (generation !== runtime.generation || this.manager.stopped) return;
      runtime.offerRevision = revision;
      if (JSON.stringify(offer) !== JSON.stringify(runtime.ownOffer ?? null)) { runtime.ownOffer = offer; this.manager.emit(); }
    };
    void read();
    runtime.offerTimer = setInterval(() => void read(), this.manager.ownOfferMs);
    runtime.offerTimer.unref();
  }
  update(id: string, _shown?: string): never {
    const runtime = this.manager.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (this.manager.updateRunning(runtime)) throw new PcUpdateRefused("This PC is already updating.");
    if (!isAdded(runtime.machine.kind)) throw new PcUpdateRefused("This PC cannot take its update from here.");
    throw new PcUpdateRefused(FORK_UPDATE_ONLY);
  }
  cancelUpdate(id: string): boolean {
    const runtime = this.manager.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (runtime.ownJob) { runtime.ownJob.asked = true; runtime.ownJob.abort.abort(); return true; }
    return false;
  }
  /** Also refuse direct callers, regardless of a cached offer or a revision supplied by the client. */
  updateOwn(_runtime: Runtime, _shown?: string): never {
    throw new PcUpdateRefused(FORK_UPDATE_ONLY);
  }
}
