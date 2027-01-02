import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { isSnapChromium, snapProfile } from "./snap-chromium.ts";

test.skipIf(process.platform !== "linux")("Ubuntu Snap launchers use a stable private profile per Ovis state, never the user's profile (commit ea46d6a0c)", () => withTempDir("ovis-snap-", (home) => {
  const common = join(home, "snap/chromium/common"), launcher = join(home, "chromium-browser");
  mkdirSync(common, { recursive: true });
  expect(isSnapChromium("/snap/bin/chromium")).toBe(true);
  const whitespace = fc.array(fc.constantFrom(" ", "\t"), { minLength: 1, maxLength: 8 }).map((xs) => xs.join(""));
  fc.assert(fc.property(whitespace, fc.stringMatching(/^[a-zA-Z0-9 _-]{1,32}$/), (gap, state) => {
    writeFileSync(launcher, `#!/bin/sh\nexec${gap}/snap/bin/chromium "$@"\n`);
    expect(isSnapChromium(launcher)).toBe(true);
    const profile = join(home, state, "agent-browser");
    mkdirSync(profile, { recursive: true });
    expect(snapProfile(profile, false, home)).toBeNull();
    const first = snapProfile(profile, true, home)!;
    expect(dirname(first)).toBe(common);
    expect(first).not.toBe(join(common, "chromium"));
    expect(snapProfile(profile, false, home)).toBe(first);
    rmSync(profile, { recursive: true });
    mkdirSync(profile);
    expect(snapProfile(profile, true, home)).not.toBe(first);
    rmSync(profile, { recursive: true });
  }), { examples: [[" ", ".config/ovis"]], numRuns: 40 });
}));
