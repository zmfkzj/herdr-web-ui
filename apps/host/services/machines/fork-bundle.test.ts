import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refusePublishedBundle } from "./fork-bundle.ts";

describe("bridge bundles of this branch only", () => {
  it("refuses the published upstream release for a platform without a local manifest, and says how to build one", async () => {
    const directory = mkdtempSync(join(tmpdir(), "fork-bundle-"));
    try {
      writeFileSync(join(directory, "manifest-linux-x64.json"), "{}");
      await expect(refusePublishedBundle("linux-x64", { directory, manifest: "" })).resolves.toBeUndefined();
      await expect(refusePublishedBundle("darwin-arm64", { directory, manifest: "" })).rejects.toThrow("bun run build:remote darwin-arm64");
      await expect(refusePublishedBundle("darwin-arm64", { directory, manifest: "" })).rejects.toThrow("does not install the published upstream release");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses a manifest named with OVIS_BUNDLE_MANIFEST as is, an HTTPS one included", async () => {
    const directory = mkdtempSync(join(tmpdir(), "fork-bundle-"));
    try {
      await expect(refusePublishedBundle("win32-x64", { directory, manifest: "https://bundles.example/manifest.json" })).resolves.toBeUndefined();
      await expect(refusePublishedBundle("win32-x64", { directory, manifest: join(directory, "manifest.json") })).resolves.toBeUndefined();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
