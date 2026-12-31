import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forkArchive, forkManifest, localForkBundle, manifestFor, sha256File } from "./fork-bundle.ts";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

async function local() {
  const dir = mkdtempSync(join(tmpdir(), "fork-bundle-"));
  cleanup.push(dir);
  const manifest = join(dir, forkManifest("linux-x64")), path = join(dir, forkArchive("linux-x64"));
  writeFileSync(path, "local bytes", { mode: 0o600 });
  const sha256 = await sha256File(path);
  const data = manifestFor("linux-x64", sha256);
  const save = (value: unknown) => writeFileSync(manifest, JSON.stringify(value), { mode: 0o600 });
  save(data);
  return { manifest, path, sha256, data, save };
}

describe.skipIf(process.platform === "win32")("a remote PC's own fork build", () => {
  it("accepts a matching build only, by target and version, and checks the archive every time", async () => {
    const { manifest, path, sha256, data, save } = await local();
    await expect(localForkBundle("linux-x64", manifest)).resolves.toEqual({ path, sha256 });
    await expect(localForkBundle("darwin-arm64", manifest)).rejects.toThrow("bun run build:remote darwin-arm64");
    save({ ...data, version: "0.0.0" });
    await expect(localForkBundle("linux-x64", manifest)).rejects.toThrow(`${forkManifest("linux-x64")} is for 0.0.0; this server needs ${data.version}.`);
    for (const bad of [{ version: "0.0.0" }, { format: "bridge" }, { features: [] }, { pi_visual_protocol: 0 }, { archive: "../escape.tgz" }, { sha256: "broken" }]) {
      save({ ...data, ...bad });
      await expect(localForkBundle("linux-x64", manifest)).rejects.toThrow("matching standalone fork manifest");
    }
    save(data);
    writeFileSync(path, "replaced");
    await expect(localForkBundle("linux-x64", manifest)).rejects.toThrow("checksum");
  });

  it("refuses URLs, missing, malformed and legacy manifests without contacting a release server or revealing URL credentials", async () => {
    const { data, manifest, save } = await local();
    const fetches = spyOn(globalThis, "fetch").mockImplementation((async () => { throw new Error("network"); }) as unknown as typeof fetch);
    try {
      const url = "https://secret@example.invalid/manifest.json";
      const error = await localForkBundle("linux-x64", url).catch((why: Error) => why);
      if (!(error instanceof Error)) throw new Error("The bundle unexpectedly loaded");
      expect(error.message).toContain("absolute local file");
      expect(error.message).not.toContain("secret");
      for (const file of ["file:///tmp/foo", "relative.json", "//host/share/manifest.json", `${manifest}.absent`]) {
        await expect(localForkBundle("linux-x64", file)).rejects.toThrow("No upstream download");
      }
      for (const bad of [{ ...data, archive: url }, { version: 60, bridge_channel: true, assets: { "linux-x64": { url, sha256: data.sha256 } } }, null]) {
        save(bad);
        await expect(localForkBundle("linux-x64", manifest)).rejects.toThrow("bun run build:remote linux-x64");
      }
      writeFileSync(manifest, "{");
      await expect(localForkBundle("linux-x64", manifest)).rejects.toThrow("No upstream download");
      expect(fetches).not.toHaveBeenCalled();
    } finally { fetches.mockRestore(); }
  });

  it("rejects linked files and a bundle writable by other accounts", async () => {
    const { path, manifest } = await local();
    chmodSync(path, 0o666);
    await expect(localForkBundle("linux-x64", manifest)).rejects.toThrow("writable by others");
    chmodSync(path, 0o600);
    symlinkSync(manifest, `${manifest}.link`);
    await expect(localForkBundle("linux-x64", `${manifest}.link`)).rejects.toThrow("invalid local fork bundle");
    rmSync(path);
    symlinkSync(manifest, path);
    await expect(localForkBundle("linux-x64", manifest)).rejects.toThrow("invalid local fork bundle");
  });
});
