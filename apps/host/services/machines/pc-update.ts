import type { PcUpdateOffer } from "../../../../packages/protocol/machines.ts";
import { REVISION, type UpdateStatus } from "../../../../packages/protocol/update.ts";
import { discard, readCappedJson, REMOTE_LIMITS } from "../../platform/remote-json.ts";
import { releaseVersion } from "../../platform/build-version.ts";

/** A PC's revision-bound updater still chooses its own download source. No reply can prove that it would install our local build. */
export const FORK_UPDATE_ONLY = "This fork does not install published Ovis updates on other PCs. Run bun run build:remote <platform> in this server's checkout and replace the build on that PC as described in docs/remote-pcs.md.";
export const FORK_MOVE_INSTALL_REFUSED = "This fork does not download herdr-core on another PC. Prepare the runtime on that PC yourself before moving it. See docs/remote-pcs.md.";

/** Show version information when available, never an actionable remote self-update. */
export function offerFromStatus(status: unknown): PcUpdateOffer | null {
  if (status === null || typeof status !== "object") return null;
  const told = status as Partial<UpdateStatus>;
  if (told.available !== true || typeof told.latest_revision !== "string" || !REVISION.test(told.latest_revision)) return null;
  return { how: "own", current_version: releaseVersion(told.current_version), latest_version: releaseVersion(told.latest_version), updatable: false, reason: FORK_UPDATE_ONLY };
}

/** Only the passive status read: even a request to check can install an update on some peers. */
export async function readOwnStatus(endpoint: { url: string; token: string }): Promise<Partial<UpdateStatus> | null> {
  const response = await fetch(`${endpoint.url}/api/updates`, { headers: { authorization: `Bearer ${endpoint.token}` }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) { await discard(response); return null; }
  return await readCappedJson<Partial<UpdateStatus> | null>(response, REMOTE_LIMITS.ownUpdates);
}
