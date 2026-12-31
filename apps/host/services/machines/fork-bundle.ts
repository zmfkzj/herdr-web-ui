import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { version } from "../../../../package.json";
import { PI_VISUAL_BUNDLE_FEATURE, PI_VISUAL_PROTOCOL } from "../../../../packages/protocol/pi-visual.ts";
import { ROOT } from "../../platform/entries.ts";

/** Only platforms on which Add PC can run a server through SSH. Never use a remote string as a path or command. */
export const FORK_PLATFORMS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"] as const;
export type ForkPlatform = typeof FORK_PLATFORMS[number];
export function forkPlatform(value: string): ForkPlatform | undefined { return FORK_PLATFORMS.find((platform) => platform === value); }
export const forkDirectory = (): string => join(ROOT, "remote-bundles", "fork");
export const forkArchive = (platform: ForkPlatform): string => `ovis-fork-${platform}.tgz`;
export const forkManifest = (platform: ForkPlatform): string => `manifest-${platform}.json`;
export const forkBuild = (platform: ForkPlatform): string => `bun run build:remote ${platform}`;

/** The same self-built, standalone server must be named both outside and inside the archive, never an old bridge. */
export const forkIdentity = (platform: ForkPlatform) => ({
  format: "ovis-fork-ssh-v1", platform, version, features: [PI_VISUAL_BUNDLE_FEATURE], pi_visual_protocol: PI_VISUAL_PROTOCOL,
});
export const manifestFor = (platform: ForkPlatform, sha256: string) => ({ ...forkIdentity(platform), archive: forkArchive(platform), sha256 });

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** This is a local trust decision, not a release signature. Only the server account (or root) may supply the build. */
async function checkLocal(path: string, limit?: number): Promise<void> {
  const stat = await lstat(path).catch(() => null);
  if (!stat || !(limit === undefined ? stat.isDirectory() : stat.isFile() && stat.size > 0 && stat.size <= limit)) {
    throw new Error("Missing or invalid local fork bundle file or directory.");
  }
  if ((stat.mode & 0o022) !== 0 || stat.uid !== 0 && stat.uid !== process.getuid?.()) {
    throw new Error("The local bundle and its directory must belong to the server account or root and not be writable by others.");
  }
}

/** Even an explicit override must be a local file. The archive is always a fixed sibling; no URL resolution or fallback. */
export async function localForkBundle(platform: ForkPlatform, configured = process.env["OVIS_BUNDLE_MANIFEST"]): Promise<{ path: string; sha256: string }> {
  try {
    if (!forkPlatform(platform)) throw new Error("Unsupported fork platform.");
    if (configured && (!isAbsolute(configured) || configured.startsWith("//"))) throw new Error("OVIS_BUNDLE_MANIFEST must name an absolute local file, not a URL.");
    const manifest = configured || join(forkDirectory(), forkManifest(platform));
    await checkLocal(dirname(manifest));
    await checkLocal(manifest, 16 * 1024);
    const data: unknown = await Bun.file(manifest).json().catch(() => null);
    const sha256 = (data as { sha256?: unknown } | null)?.sha256;
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) || !Bun.deepEquals(data, manifestFor(platform, sha256), true)) {
      const found = (data as { version?: unknown } | null)?.version;
      const mismatch = typeof found === "string" && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]{1,48})?$/.test(found) && found !== version;
      throw new Error(`This is not a matching standalone fork manifest.${mismatch ? ` ${forkManifest(platform)} is for ${found}; this server needs ${version}.` : ""}`);
    }
    const path = join(dirname(manifest), forkArchive(platform));
    await checkLocal(path, 512 * 1024 * 1024);
    if (await sha256File(path) !== sha256) throw new Error("The local fork archive checksum does not match.");
    return { path, sha256 };
  } catch (error) {
    const why = error instanceof Error ? error.message : "The local fork bundle could not be read.";
    throw new Error(`${why} No upstream download is allowed. On this server, in the fork checkout, run ${forkBuild(platform)}.${configured ? " Check OVIS_BUNDLE_MANIFEST or unset it." : ""}`);
  }
}
