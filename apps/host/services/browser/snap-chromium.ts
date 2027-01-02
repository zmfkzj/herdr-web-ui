import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { refuseStateFolderEntry, stateSubfolder } from "../../platform/state-folder.ts";

/** Ubuntu's chromium-browser is a shell launcher, not a symlink to the snap. */
export function isSnapChromium(program: string): boolean {
  if (process.platform !== "linux") return false;
  if (program === "/snap/bin/chromium") return true;
  if (basename(program) !== "chromium-browser") return false;
  try {
    return statSync(program).size < 64 * 1024 && /^\s*exec\s+\/snap\/bin\/chromium(?:\s|$)/mu.test(readFileSync(program, "utf8"));
  } catch { return false; }
}

/** The snap cannot write hidden home folders. Only use its own storage if managed Chrome cannot
 * sandbox itself. Keep a random name in Ovis state, never a path or a user's normal Snap profile.
 * A new state at the same path must not inherit the old state's sign-ins. */
export function snapProfile(profile: string, create: boolean, home = process.env["HOME"] || homedir()): string | null {
  const marker = join(profile, "snap-profile");
  if (!create && !existsSync(marker)) return null;
  refuseStateFolderEntry(profile);
  const common = join(home, "snap", "chromium", "common");
  refuseStateFolderEntry(common);
  if (!existsSync(marker)) writeFileSync(marker, crypto.randomUUID(), { mode: 0o600, flag: "wx" });
  const id = readFileSync(marker, "utf8");
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u.test(id)) throw new Error("Invalid Ovis Snap browser profile ID");
  return stateSubfolder(common, `ovis-${id}`);
}
