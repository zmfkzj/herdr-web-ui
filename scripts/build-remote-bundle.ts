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

async function run(args: string[], extraEnv: Record<string, string> = {}): Promise<void> {
  const child = Bun.spawn(args, { cwd: root, env: { ...process.env, ...extraEnv }, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  if (await child.exited !== 0) throw new Error(`${args[0]} failed (exit ${child.exitCode})`);
}

export function checkArchitecture(binary: string, platform: ForkPlatform): void {
  const expected = `${platform.startsWith("darwin-") ? "macho" : "elf"}-${platform.endsWith("-arm64") ? "aarch64" : "x86_64"}`;
  if (!architectures(binary).includes(expected)) throw new Error(`${binary} has no ${expected} code for ${platform}`);
}

const rustTargets: Record<ForkPlatform, string> = {
  "linux-x64": "x86_64-unknown-linux-musl", "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin",
};

/** No rustup installs or release downloads during a build. The target's linker can also be supplied by the caller. */
export function ptyBuild(platform: ForkPlatform, targetDir: string, buildingOn: string, env: Record<string, string | undefined>, hasZigbuild: boolean) {
  const triple = buildingOn === platform ? undefined : rustTargets[platform];
  const linker = triple && `CARGO_TARGET_${triple.toUpperCase().replaceAll("-", "_")}_LINKER`;
  const extraEnv: Record<string, string> = {};
  let command = ["cargo", "build"];
  let hint = triple ? ` Install the Rust target with 'rustup target add ${triple}'.` : "";
  if (linker && !env[linker]) {
    if (platform.startsWith("linux-")) {
      // The Rust musl targets include their own libc; the host's cc would link for the wrong CPU.
      extraEnv[linker] = "rust-lld";
    } else if (!buildingOn.startsWith("darwin-")) {
      // On macOS itself the Apple linker can emit both architectures. Elsewhere Zig supplies the Darwin stubs.
      command = hasZigbuild ? ["cargo", "zigbuild"]
        : ["uv", "tool", "run", "--offline", "--from", "cargo-zigbuild==0.25.1", "--with", "ziglang==0.14.1", "cargo-zigbuild", "zigbuild"];
      hint += " Install cargo-zigbuild and Zig or prepare the uv cache (docs/remote-pcs.md).";
    }
  }
  const args = [...command, "--offline", "--release", "--locked", "--manifest-path", "crates/pty-sidecar/Cargo.toml", "--target-dir", targetDir];
  if (triple) args.push("--target", triple);
  return { args, extraEnv, hint, binary: join(targetDir, triple ?? "", "release", "ovis-pty-sidecar") };
}

/** Build locally or take an explicitly named local build. Never call the release-asset installer. */
export async function localPty(platform: ForkPlatform, targetDir: string, named: string | undefined): Promise<string> {
  if (named) {
    const binary = resolve(named);
    checkArchitecture(binary, platform);
    return binary;
  }
  const plan = ptyBuild(platform, targetDir, host, process.env, !!Bun.which("cargo-zigbuild"));
  try {
    if (plan.args.includes("zigbuild")) console.log(`Linking the ${platform} PTY with Zig, not Xcode. Rust's xcrun lookup can be skipped on this host.`);
    await run(plan.args, plan.extraEnv);
    checkArchitecture(plan.binary, platform);
    return plan.binary;
  } catch (cause) {
    throw new Error(`Cannot build the ${platform} PTY offline.${plan.hint} Prepare Cargo's locked dependencies or set HERDR_BUNDLE_PTY_SIDECAR to your own local build.`, { cause });
  }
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
    } else {
      console.log(`${platform}: verified server and PTY architectures. The installer tests both on the destination before activation.`);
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
