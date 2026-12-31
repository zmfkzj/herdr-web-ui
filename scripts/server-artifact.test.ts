import { expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";

// Simulate a build host with SQLite installed but no development files. Capture the
// compiler's own stderr as well as Bun's: a successful local build must not say "fatal error".
it.skipIf(process.platform !== "linux" || process.arch !== "x64")("uses snapshots without a compiler error for local builds, but still requires the reader for releases", () => {
  withTempDir("ovis-sqlite-", (dir) => {
    const compiler = join(dir, "cc");
    writeFileSync(compiler, `#!/bin/sh
case " $* " in
  *" -x c - "*" -lsqlite3 "*) echo 'fatal error: sqlite3.h missing' >&2; exit 1 ;;
  *agy-reader.c*) echo 'fatal error: reader build failed' >&2; exit 1 ;;
  *) exit 0 ;;
esac
`, { mode: 0o700 });
    const run = (optional: boolean) => Bun.spawnSync([process.execPath, "-e", `
      import { buildAgyReader } from "./scripts/server-artifact.ts";
      const reader = await buildAgyReader(process.env.OUT, { optional: ${optional} });
      if (reader !== undefined) throw new Error("Unexpected reader");
    `], { cwd: resolve(import.meta.dir, ".."), env: { ...process.env, CC: compiler, OUT: dir }, stdout: "pipe", stderr: "pipe" });
    const local = run(true);
    expect(local.exitCode).toBe(0);
    expect(local.stderr.toString()).toContain("snapshot reader");
    expect(local.stderr.toString()).toContain("libsqlite3-dev");
    expect(local.stderr.toString()).not.toContain("fatal error");
    const release = run(false);
    expect(release.exitCode).not.toBe(0);
    expect(release.stderr.toString()).toContain("fatal error: reader build failed");
  });
});
