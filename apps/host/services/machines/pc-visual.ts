import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PiVisualBridge } from "../../../../packages/protocol/pi-visual.ts";
import { bridgeProblem } from "../pi-visual/relay.ts";
import { isJsonObject } from "../../platform/http.ts";
import { privateStateRefusal, writePrivateState } from "../../platform/private-state.ts";
import { readStateDocument } from "../../platform/state-document.ts";
import { discard, readCappedJson, REMOTE_LIMITS } from "../../platform/remote-json.ts";
import type { Runtime } from "./machines-parts.ts";

/** Ask the actual route if the PC didn't advertise it in health. Never infer support from a release number. */
export async function pcVisual(endpoint: NonNullable<Runtime["endpoint"]>, advertised: unknown): Promise<PiVisualBridge | null> {
  let value = advertised;
  if (value === undefined) {
    const response = await fetch(endpoint.url + "/api/pane/pi-visual/desktop", {
      method: "OPTIONS", headers: { authorization: `Bearer ${endpoint.token}` }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) { await discard(response); return null; }
    value = (await readCappedJson<{ pi_visual?: unknown } | null>(response, REMOTE_LIMITS.bridgeError))?.pi_visual;
  }
  if (!isJsonObject(value) || typeof value.protocol !== "number" || !Number.isSafeInteger(value.protocol) || value.protocol < 1) return null;
  return { protocol: value.protocol, ...(typeof value.desktop === "boolean" ? { desktop: value.desktop } : {}) };
}

export class PcVisualRefused extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}

export function requirePcVisual(visual: PiVisualBridge | null | undefined): PiVisualBridge {
  if (visual === undefined) throw new PcVisualRefused("machine_offline", "This PC is disconnected", 503);
  const problem = bridgeProblem(visual);
  if (problem !== null) throw new PcVisualRefused("pi_visual_bridge_required", problem);
  return visual!;
}

/**
 * A paired PC runs its own Ovis. This switch authorizes relaying to it; it neither installs nor restarts anything.
 * A choice is for the particular pairing, not just an SSH alias or a reusable address. The device credential
 * never leaves the forward's setup or gets copied into pi-desktop.json. Old SSH bridge choices cannot match.
 */
export class PcDesktopChoices {
  private readonly path: string;
  private readonly choices = new Map<string, string>();

  constructor(stateDir: string) {
    this.path = join(stateDir, "pi-desktop.json");
    try {
      if (!existsSync(this.path) || privateStateRefusal(this.path)) return;
      const saved = readStateDocument(this.path);
      if (saved.kind !== "json" || !isJsonObject(saved.value)) return;
      for (const [id, key] of Object.entries(saved.value)) {
        if (typeof key === "string" && /^[a-f0-9]{64}$/.test(key)) this.choices.set(id, key);
      }
    } catch { /* A damaged or unreadable record grants nothing, without preventing a terminal connection. */ }
  }

  bind(runtime: Runtime, token: string): void {
    const { id, kind, ssh, address } = runtime.machine;
    const target = kind === "ssh" ? [ssh!.destination, runtime.slot] : [address];
    runtime.desktopTarget = createHmac("sha256", token).update(JSON.stringify([id, kind, ...target])).digest("hex");
    runtime.machine.pi_desktop = this.allows(runtime);
    if (!runtime.machine.pi_desktop) this.forget(id);
  }

  /** Check the private choice, not the flag on a roster handed to another caller. */
  allows(runtime: Runtime | undefined): boolean {
    return runtime?.desktopTarget !== undefined && this.choices.get(runtime.machine.id) === runtime.desktopTarget;
  }

  /** Also discard a stale choice when the PC is removed or its SSH slot changes. */
  forget(id: string): void {
    if (!this.choices.delete(id)) return;
    // Even a failed cleanup leaves a key that no longer matches this pairing/target.
    try { this.save(); } catch { console.warn("Could not remove a stale Pi desktop preference"); }
  }

  set(runtime: Runtime, enabled: boolean): void {
    const { id } = runtime.machine;
    if (!enabled) {
      runtime.machine.pi_desktop = false;
      this.choices.delete(id);
      this.save();
      return;
    }
    if (!runtime.desktopTarget) throw new PcVisualRefused("machine_offline", "Connect this PC first", 503);
    if (this.choices.get(id) === runtime.desktopTarget) return;
    this.choices.set(id, runtime.desktopTarget);
    try { this.save(); } catch (error) { this.choices.delete(id); throw error; }
    runtime.machine.pi_desktop = true;
  }

  private save(): void {
    try {
      if (!privateStateRefusal(this.path)) { writePrivateState(this.path, Object.fromEntries(this.choices)); return; }
    } catch { /* no private path in an HTTP error */ }
    throw new PcVisualRefused("pi_desktop_save_failed", "Could not save the desktop choice. Check the permissions of pi-desktop.json and try again.", 500);
  }
}
