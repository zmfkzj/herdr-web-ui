import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forkPlatform } from "../apps/host/services/machines/fork-bundle.ts";
import { localPty, ptyBuild } from "./build-remote-bundle.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("cross-builds Linux ARM64 with Rust's own musl linker and stages only the target output", () => {
  const plan = ptyBuild("linux-arm64", "out", "linux-x64", {}, false);
  expect(plan.args.slice(0, 2)).toEqual(["cargo", "build"]);
  expect(plan.args).toEqual(expect.arrayContaining(["--offline", "--locked", "--release"]));
  expect(plan.args.slice(-4)).toEqual(["--target-dir", "out", "--target", "aarch64-unknown-linux-musl"]);
  expect(plan.extraEnv).toEqual({ CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER: "rust-lld" });
  expect(plan.binary).toBe(join("out", "aarch64-unknown-linux-musl", "release", "ovis-pty-sidecar"));
  expect(plan.hint).toContain("rustup target add aarch64-unknown-linux-musl");
});

it("links Darwin ARM64 with a local Zig toolchain or the offline uv cache on Linux", () => {
  const plan = ptyBuild("darwin-arm64", "out", "linux-x64", {}, true);
  expect(plan.args.slice(0, 3)).toEqual(["cargo", "zigbuild", "--offline"]);
  expect(plan.args.slice(-2)).toEqual(["--target", "aarch64-apple-darwin"]);
  expect(plan.binary).toBe(join("out", "aarch64-apple-darwin", "release", "ovis-pty-sidecar"));
  const cached = ptyBuild("darwin-arm64", "out", "linux-x64", {}, false);
  expect(cached.args.slice(0, 4)).toEqual(["uv", "tool", "run", "--offline"]);
  expect(cached.args.slice(cached.args.indexOf("cargo-zigbuild") + 1)).toEqual(plan.args.slice(1));
  expect(cached.hint).toContain("rustup target add aarch64-apple-darwin");
});

it("keeps native builds, the macOS toolchain and explicit target linkers intact", () => {
  const native = ptyBuild("linux-x64", "out", "linux-x64", {}, true);
  expect(native.args).not.toContain("--target");
  expect(native.binary).toBe(join("out", "release", "ovis-pty-sidecar"));
  expect(native.extraEnv).toEqual({});
  for (const plan of [
    ptyBuild("darwin-arm64", "out", "darwin-x64", {}, true),
    ptyBuild("darwin-arm64", "out", "linux-x64", { CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER: "custom-apple-cc" }, true),
    ptyBuild("linux-arm64", "out", "linux-x64", { CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER: "custom-linux-cc" }, false),
  ]) {
    expect(plan.args.slice(0, 2)).toEqual(["cargo", "build"]);
    expect(plan.extraEnv).toEqual({});
  }
});

it("checks an explicitly supplied PTY's OS and architecture without executing it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-fork-pty-"));
  dirs.push(dir);
  const binary = join(dir, "ovis-pty-sidecar");
  const elf = Buffer.alloc(64);
  elf.writeUInt32BE(0x7f454c46);
  elf.writeUInt16LE(0xb7, 18);
  writeFileSync(binary, elf);
  await expect(localPty("linux-arm64", dir, binary)).resolves.toBe(binary);
  await expect(localPty("linux-x64", dir, binary)).rejects.toThrow("elf-x86_64");
  await expect(localPty("darwin-arm64", dir, binary)).rejects.toThrow("macho-aarch64");
});

it("never uses unsupported target names for output paths", () => {
  for (const target of ["win32-x64", "linux-arm", "../../foo", "darwin-x64\n", ""]) expect(forkPlatform(target)).toBeUndefined();
});
