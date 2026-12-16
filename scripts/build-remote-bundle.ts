/**
 * A remote PC's runtime: the compiled server and what runs beside it (scripts/server-artifact.ts), its Rust PTY host
 * (required on Linux and macOS: the one HERDR_BUNDLE_PTY_SIDECAR names, else the release's built from these crate sources,
 * else one built here: scripts/pty-sidecar.ts bundleParts) and checksum-pinned herdr. Every platform's bundle is assembled
 * from the compile and verified downloads on any OS; only one built for this PC runs its PTY smoke test here. A Windows
 * bundle is the server alone: herdr has no `terminal attach` there (no PTY), and herdr itself comes from its own
 * installer, which setup runs (apps/host/services/machines/remote-host.ts).
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { REMOTE_BUNDLE_VERSION } from "../packages/protocol/machines.ts";
import { PI_VISUAL_BUNDLE_FEATURE } from "../packages/protocol/pi-visual.ts";
import { bundleBinaries, PLATFORM_ASSET, runsHere } from "./pty-sidecar.ts";
import { BUNDLE_HERDR_VERSION, bundleHerdr } from "./remote-bundle-assets.ts";
import { binaryName, stageServerArtifact } from "./server-artifact.ts";
import type { ServerPlatform } from "./server-manifest.ts";

/** What this branch's bundle carries beyond upstream's: its manifest says so, and setup checks it (apps/host/services/machines/remote-bundle.ts). */
const FEATURES = [PI_VISUAL_BUNDLE_FEATURE];

const root = resolve(import.meta.dir, "..");
const hostPlatform = `${process.platform}-${process.arch}`;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.length > 1) throw new Error("Usage: bun run build:remote [linux-x64|linux-arm64|darwin-x64|darwin-arm64|win32-x64]");
const platform = args[0] ?? hostPlatform;
const windows = platform === "win32-x64";
const mac = platform.startsWith("darwin-");
const serverPlatform: ServerPlatform = windows ? "windows-x64" : platform as ServerPlatform;
if (!existsSync(join(root, "dist/index.html"))) throw new Error("Run bun run build before building remote bundles");
const herdr = windows ? null : await bundleHerdr(platform, "build");

const output = resolve(process.env["HERDR_BUNDLE_OUTPUT"] ?? join(root, "remote-bundles"));
const stage = join(output, `stage-${platform}`);
rmSync(stage, { recursive: true, force: true });
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function command(argv: string[], cwd = root): void {
  const result = Bun.spawnSync(argv, { cwd, env: process.env, timeout: 120_000 });
  if (result.exitCode !== 0) throw new Error(`${argv[0]} failed: ${result.stderr.toString()}`);
}
async function archive(): Promise<void> {
  const filename = `herdr-web-ui-${platform}.tgz`;
  const archive = join(output, filename);
  const temporaryArchive = archive + ".tmp";
  const tar = Bun.spawn(["tar", "czf", temporaryArchive, "-C", stage, "."], { env: process.env, stdout: "inherit", stderr: "inherit" });
  if (await tar.exited !== 0) throw new Error("Bundle archive failed");
  const sha256 = digest(readFileSync(temporaryArchive));
  renameSync(temporaryArchive, archive);
  const manifest = join(output, `manifest-${platform}.json`);
  writeFileSync(manifest + ".tmp", JSON.stringify({ version: REMOTE_BUNDLE_VERSION, features: FEATURES, assets: { [platform]: { url: filename, sha256 } }, bridge_channel: true }, null, 2));
  renameSync(manifest + ".tmp", manifest);
  console.log(`${filename} sha256:${sha256}`);
}
function verifyMachO(path: string): void {
  const bytes = readFileSync(path);
  const cpu = platform === "darwin-arm64" ? 0x0100000c : 0x01000007;
  if (bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== cpu) throw new Error(`Wrong macOS architecture: ${path}`);
}

try {
  // the bundle's only PTY host: without it no terminal of the PC could attach. Named, it is taken as it is; otherwise the
  // release's verified binary, or one built here from these sources, kept for the next build in the crate's (ignored)
  // target directory. Nothing native on Windows: the server mirrors panes (apps/host/herdr/legacy/sidecar.ts)
  const carried = await bundleBinaries(platform, process.env["HERDR_BUNDLE_PTY_SIDECAR"] || undefined,
    join(root, "crates/pty-sidecar/target/remote-bundle", PLATFORM_ASSET[platform] ?? platform));
  const ptySidecar = carried?.ptySidecar.binary;
  await stageServerArtifact({
    platform: serverPlatform, dir: stage,
    ...(carried ? { ptySidecar: carried.ptySidecar } : {}),
  });
  const bundle = { version: REMOTE_BUNDLE_VERSION, features: FEATURES, platform, server: (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version, bun: Bun.version };
  if (!herdr) {
    writeFileSync(join(stage, "bundle.json"), JSON.stringify({ ...bundle, herdr: null, native_smoke_tested: false }));
  } else {
    writeFileSync(join(stage, "bin/herdr"), herdr, { mode: 0o755 });
    chmodSync(join(stage, "bin/herdr"), 0o755);
    if (mac) for (const file of ["bin/herdr", binaryName(serverPlatform)]) verifyMachO(join(stage, file));
    writeFileSync(join(stage, "bundle.json"), JSON.stringify({ ...bundle, herdr: BUNDLE_HERDR_VERSION, pty_sidecar: true, native_smoke_tested: platform === hostPlatform }));
    // the host says it is the host, opens a pty and runs a command on it, as every attach will
    if (platform === hostPlatform) {
      if (!runsHere(join(stage, "bin/ovis-pty-sidecar"))) throw new Error(`${ptySidecar} does not answer as the Rust PTY host`);
      command([join(stage, "bin/ovis-pty-sidecar"), "1", "1", "/bin/sh", "-c", ":"], stage);
    }
    else console.log(`${platform}: verified binary architecture and checksums; PTY execution is checked on the destination before activation`);
  }
  await archive();
} finally {
  rmSync(stage, { recursive: true, force: true });
}
