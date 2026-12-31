/** `bun run build:remote [platform]`: build this checkout's client, compiled host and Rust PTY, not a release installer. */
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FORK_PLATFORMS, forkArchive, forkDirectory, forkIdentity, forkManifest, forkPlatform, manifestFor, sha256File, type ForkPlatform } from "../apps/host/services/machines/fork-bundle.ts";
import { FORK_START } from "../apps/host/services/machines/fork-install.ts";
import { BUILD } from "./build-cache.ts";
import { architectures, runsHere } from "./pty-sidecar.ts";
import { stageServerArtifact } from "./server-artifact.ts";

const root = resolve(import.meta.dir, "..");
const host = `${process.platform}-${process.arch}`;
const usage = `Usage: bun run build:remote [${FORK_PLATFORMS.join("|")}]`;

async function run(args: string[]): Promise<void> {
  const child = Bun.spawn(args, { cwd: root, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  if (await child.exited !== 0) throw new Error(`${args[0]} failed (exit ${child.exitCode})`);
}

export function checkArchitecture(binary: string, platform: ForkPlatform): void {
  const expected = `${platform.startsWith("darwin-") ? "macho" : "elf"}-${platform.endsWith("-arm64") ? "aarch64" : "x86_64"}`;
  if (!architectures(binary).includes(expected)) throw new Error(`${binary} has no ${expected} code for ${platform}`);
}

/** Build locally or take an explicitly named local build. Never call the release-asset installer. */
export async function localPty(platform: ForkPlatform, target: string, named: string | undefined): Promise<string> {
  if (!named) {
    if (host !== platform) throw new Error(`For ${platform}, set HERDR_BUNDLE_PTY_SIDECAR to your local ovis-pty-sidecar built for that target, or build on that platform.`);
    try {
      await run(["cargo", "build", "--offline", "--release", "--locked", "--manifest-path", "crates/pty-sidecar/Cargo.toml", "--target-dir", target]);
    } catch (cause) {
      throw new Error(`Cannot build the ${platform} PTY offline. Prepare Cargo's locked dependencies or set HERDR_BUNDLE_PTY_SIDECAR to your own local build.`, { cause });
    }
  }
  const binary = named ? resolve(named) : join(target, "release", "ovis-pty-sidecar");
  checkArchitecture(binary, platform);
  return binary;
}

async function build(args: string[]): Promise<void> {
  const platform = forkPlatform(args[0] ?? host);
  if (args.length > 1 || !platform) throw new Error(usage);
  const output = resolve(process.env["HERDR_BUNDLE_OUTPUT"] || forkDirectory());
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(output, ".build-"));
  try {
    const dir = join(scratch, "server"), dist = join(scratch, "dist");
    const binary = await localPty(platform, join(scratch, "cargo"), process.env["HERDR_BUNDLE_PTY_SIDECAR"]);
    // Build into a clean folder: even a stale dist/ from a different checkout cannot enter this archive.
    await run([process.execPath, "--bun", ...BUILD, "--outDir", join(dist, "next")]);
    await stageServerArtifact({ platform, dir, dist, ptySidecar: { binary } });
    const server = join(dir, "ovis-server"), pty = join(dir, "bin/ovis-pty-sidecar");
    checkArchitecture(server, platform);
    checkArchitecture(pty, platform);
    writeFileSync(join(dir, "bundle.json"), `${JSON.stringify(forkIdentity(platform))}\n`);
    writeFileSync(join(dir, "start"), FORK_START, { mode: 0o700 });
    if (host === platform) {
      if (!runsHere(pty)) throw new Error(`${pty} does not run as the Rust PTY host`);
      await run([pty, "1", "1", "/bin/sh", "-c", ":"]);
      await run([server, "serve", "--help"]);
    }
    const file = forkArchive(platform), archive = join(scratch, file), manifest = forkManifest(platform);
    await run(["tar", "-czf", archive, "-C", dir, "."]);
    chmodSync(archive, 0o600);
    const sha256 = await sha256File(archive);
    writeFileSync(join(scratch, manifest), `${JSON.stringify(manifestFor(platform, sha256), null, 2)}\n`, { mode: 0o600 });
    renameSync(archive, join(output, file));
    renameSync(join(scratch, manifest), join(output, manifest));
    console.log(`${join(output, file)} sha256:${sha256}\nOVIS_BUNDLE_MANIFEST=${join(output, manifest)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) await build(process.argv.slice(2).filter((arg) => arg !== "--"));
