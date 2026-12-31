import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installScript } from "./fork-install.ts";
import { type SshLink, SshPcError } from "./ssh-link.ts";
import { foundThere, openSshPc } from "./ssh-pc.ts";
import { testForkBundle } from "./ssh-pc.test-helpers.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function fixture(wrongIdentity = false) {
  const home = mkdtempSync(join(tmpdir(), "ovis-fork-test-"));
  dirs.push(home);
  const fork = join(home, ".ovis-fork"), bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "herdr"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const bundle = await testForkBundle(home, 'echo "$HOST $PORT $OVIS_MANAGED $OVIS_AUTO_UPDATE $OVIS_STATE_DIR"', wrongIdentity);
  const env = { HOME: home, PATH: "/bin:/usr/bin", OVIS_AUTO_UPDATE: "1", OVIS_MANAGED: "1", HOST: "0.0.0.0" };
  const install = (sha256 = bundle.sha256) => Bun.spawnSync(["/bin/sh", "-c", installScript(bundle.platform, sha256)], { env, stdin: Bun.file(bundle.path) });
  return { fork, home, install, env };
}

describe.skipIf(process.platform === "win32")("the fork installer on a throwaway local HOME", () => {
  it("checks the received archive before unpacking, rejects a mismatched identity and removes failed staging", async () => {
    const { install, fork } = await fixture(true);
    const changed = install("0".repeat(64));
    expect(changed.exitCode).not.toBe(0);
    expect(changed.stdout.toString()).toContain("checksum mismatch");
    expect(existsSync(fork)).toBe(false);
    const wrong = install();
    expect(wrong.exitCode).not.toBe(0);
    expect(wrong.stdout.toString()).toContain("not the requested fork");
    expect(existsSync(fork)).toBe(false);
  });

  it("keeps a private installation and separate state, with no managed updater and no replacement by another install", async () => {
    const { fork, install, env } = await fixture();
    expect(install().exitCode).toBe(0);
    expect(statSync(fork).mode & 0o777).toBe(0o700);
    const launch = Bun.spawnSync([join(fork, "current/start")], { env });
    expect(launch.stdout.toString().trim()).toBe(`127.0.0.1 0 0 0 ${fork}/state`);
    writeFileSync(join(fork, "marker"), "ours");
    expect(install().exitCode).not.toBe(0);
    expect(readFileSync(join(fork, "marker"), "utf8")).toBe("ours");
  });

  it("never follows a pre-existing symlink", async () => {
    const { home, fork, install } = await fixture();
    symlinkSync(home, fork);
    expect(install().exitCode).not.toBe(0);
    expect(existsSync(join(home, "current"))).toBe(false);
  });
});

it("selects by the peer's CPU, never the build host's or a command provided by the peer", async () => {
  const prints = (os: string, cpu: string) => `ovis-looks\n${os}\ncpu=${cpu}\novis-found\n`;
  expect(foundThere(prints("Linux", "aarch64")).platform).toBe("linux-arm64");
  expect(foundThere(prints("Darwin", "arm64")).platform).toBe("darwin-arm64");
  expect(foundThere(prints("Darwin", "x86_64")).platform).toBe("darwin-x64");
  const link = { open: async () => {}, run: async () => prints("Linux", "$(id)") } as unknown as SshLink;
  const error: unknown = await openSshPc(link, "install").catch((why: unknown) => why);
  expect(error).toBeInstanceOf(SshPcError);
  expect((error as SshPcError).trouble).toEqual({ failure: "install", said: expect.stringContaining("x64 or arm64") });
});
