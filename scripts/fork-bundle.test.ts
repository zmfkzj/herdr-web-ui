import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forkPlatform } from "../apps/host/services/machines/fork-bundle.ts";
import { localPty } from "./build-remote-bundle.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("requires a local PTY for a foreign target and checks OS and architecture without executing it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-fork-pty-"));
  dirs.push(dir);
  const binary = join(dir, "ovis-pty-sidecar");
  const other = process.platform === "linux" ? "darwin-arm64" : "linux-x64";
  await expect(localPty(other, dir, undefined)).rejects.toThrow("HERDR_BUNDLE_PTY_SIDECAR");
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
