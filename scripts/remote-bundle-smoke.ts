/** Check a native build against a disposable local home. No sshd, real herdr session or release service. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forkPlatform, localForkBundle } from "../apps/host/services/machines/fork-bundle.ts";
import { installScript } from "../apps/host/services/machines/fork-install.ts";

const platform = forkPlatform(`${process.platform}-${process.arch}`);
if (!platform) throw new Error("The fork smoke test needs a native Linux or macOS build");
const { path, sha256 } = await localForkBundle(platform);
const home = mkdtempSync(join(tmpdir(), "ovis-fork-smoke-"));
try {
  const bin = join(home, ".local/bin"), registry = join(home, ".ovis/bridges");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "herdr"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const env = {
    HOME: home, SHELL: "/bin/sh", PATH: "/usr/bin:/bin", HERDR_SOCKET: join(home, "herdr.sock"), OVIS_RUNTIME: "herdr",
    OVIS_TELEMETRY: "0", OVIS_ACCOUNT_SERVICE_URL: "off", HERDR_TEST_MODE: "unit",
  };
  const installed = Bun.spawnSync(["/bin/sh", "-c", installScript(platform, sha256)], { cwd: home, env, stdin: Bun.file(path), timeout: 120_000 });
  assert.equal(installed.exitCode, 0, installed.stdout.toString() + installed.stderr.toString());
  const server = Bun.spawn([join(home, ".ovis-fork/current/start")], { cwd: home, env, stdin: "ignore", stdout: "inherit", stderr: "inherit", timeout: 45_000 });
  try {
    let registration: string | undefined;
    for (const end = Date.now() + 30_000; !registration && Date.now() < end && server.exitCode === null; await Bun.sleep(100)) {
      if (statSync(registry, { throwIfNoEntry: false })) registration = readdirSync(registry).find((file) => file.endsWith(".json"));
    }
    assert.ok(registration, "The standalone server must register for SSH discovery");
    const { pid, port } = JSON.parse(readFileSync(join(registry, registration), "utf8")) as { pid: number; port: number };
    assert.equal(pid, server.pid);
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
    const read = (route: string) => fetch(`http://127.0.0.1:${port}${route}`, { redirect: "error", signal: AbortSignal.timeout(5000) });
    const client = await read("/");
    assert.equal(client.status, 200);
    assert.match(await client.text(), /\/next\/assets\//);
    const status = await read("/api/updates");
    assert.equal(status.status, 200);
    assert.equal((await status.json() as { managed: boolean }).managed, false);
    console.log("Fork install, native PTY, registration, web client and unmanaged server passed");
  } finally {
    server.kill();
    const timer = setTimeout(() => server.kill("SIGKILL"), 10_000);
    try { await server.exited; } finally { clearTimeout(timer); }
  }
} finally { rmSync(home, { recursive: true, force: true }); }
