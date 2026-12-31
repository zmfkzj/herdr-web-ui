import type { Pane } from "../../../../packages/wire/v1-first.ts";
import type { PcView } from "../pc.ts";

/** These HTTP and desktop routes belong to the PC serving this document, not to an app or a relay. */
export function visualMachine(address: string, served: boolean): string | null {
  if (!served) return null;
  if (address === "") return "local";
  const part = /^\/pc\/([^/?#]+)$/.exec(address)?.[1];
  if (!part) return null;
  try {
    const id = decodeURIComponent(part);
    // A remote named `local` or a URL dot segment would address the serving PC instead.
    return !id.trim() || id === "local" || id === "." || id === ".." || /[\\/\p{Cc}]/u.test(id) || encodeURIComponent(id) !== part ? null : id;
  } catch { return null; }
}

/** `pane` is the stable v1 id, used by the chat, events and drafts. `paneId` is herdr's id for legacy routes. */
export interface VisualScope {
  address: string;
  pane: string;
  machineId: string;
  paneId: string;
  key: string;
}

export function visualScope(pc: PcView, pane: Pane, served: boolean): VisualScope | null {
  if (pane.agent?.id !== "pi" || pane.unrestored !== undefined || pc.watch || pc.connection !== "live" || pc.cut || pc.way === "hc") return null;
  const { address } = pc, machineId = visualMachine(address, served), info = pc.entities.get("pc");
  if (machineId === null || pc.id !== (machineId === "local" ? null : machineId) || info?.kind !== "pc" || info.problem) return null;
  const paneId = pane.own ?? pane.id;
  if (!paneId || !pane.id || pc.entities.get(`pane:${pane.id}`) !== pane) return null;
  return { address, machineId, pane: pane.id, paneId, key: JSON.stringify([address, pc.server, info.run, pane.id, paneId, pane.term]) };
}

export const belongs = (scope: VisualScope, detail: { address: string; pane: string } | undefined): boolean =>
  detail?.address === scope.address && detail.pane === scope.pane;
