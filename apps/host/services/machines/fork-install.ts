import { forkBuild, forkIdentity, localForkBundle, type ForkPlatform } from "./fork-bundle.ts";
import { lastSaid, type SshLink, SshPcError } from "./ssh-link.ts";

/** A normal, independently running Ovis, not a supervisor, plugin or managed bridge. No inherited updater or PTY override. */
export const FORK_START = `#!/bin/sh
set -eu
umask 077
cd "$HOME/.ovis-fork/current"
unset OVIS_LAUNCHER_CHANNEL OVIS_LAUNCHER_TOKEN OVIS_PROFILE OVIS_ASSETS OVIS_PTY_SIDECAR_BIN
export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export OVIS_STATE_DIR="$HOME/.ovis-fork/state" OVIS_MANAGED=0 OVIS_AUTO_UPDATE=0 OVIS_MANAGED_CHROME=0
export HOST=127.0.0.1 PORT=0 OVIS_LAN_HTTPS=0
exec ./ovis-server serve
`;

/** Within FIND's account/ACL checks. A fork install must not start from a path another account can change. */
export const FIND_FORK = `fork="$HOME/.ovis-fork"
if test -e "$fork" || test -L "$fork"; then
  for path in "$fork" "$fork/current" "$fork/current/start"; do
    if test -L "$path" || ! ovis_ok "$(ovis_pathstat "$path")" "$path"; then ovis_unsafe "$path"; break; fi
  done
  test -x "$fork/current/start" && echo launcher=fork
fi`;

export const START_FORK = `(umask 077; cd "$HOME/.ovis-fork" || exit 1
if command -v setsid >/dev/null 2>&1; then setsid nohup ./current/start </dev/null >>server.log 2>&1 &
else nohup ./current/start </dev/null >>server.log 2>&1 & fi
)`;

const INSTALLED = "ovis-fork-installed";
const INSTALL_MS = 10 * 60_000;

/** A fresh private folder, never a replacement for someone's own install. Verify the received bytes before unpacking or running anything. */
export function installScript(platform: ForkPlatform, sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid fork archive checksum");
  return `set -eu
exec 2>&1
umask 077
export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v herdr >/dev/null || command -v hc >/dev/null || { echo 'This PC needs its own herdr or herdr-core (hc) on PATH. Nothing was installed.'; exit 1; }
export PATH=/usr/bin:/bin:/run/current-system/sw/bin
base="$HOME/.ovis-fork"
mkdir "$base" || { echo 'Cannot create ~/.ovis-fork. Existing installs must be updated by hand; see docs/remote-pcs.md.'; exit 1; }
trap 'rm -rf "$base"' EXIT
cd "$base"
cat > archive.tgz
if command -v sha256sum >/dev/null; then sum=$(sha256sum archive.tgz); else sum=$(shasum -a 256 archive.tgz); fi
test "\${sum%% *}" = '${sha256}' || { echo 'Fork archive checksum mismatch'; exit 1; }
mkdir current
tar -xzf archive.tgz -C current
rm archive.tgz
cd current
test "$(cat bundle.json)" = '${JSON.stringify(forkIdentity(platform))}' || { echo 'This archive is not the requested fork build.'; exit 1; }
test -x start && test -f dist/index.html && test -f dist/next/index.html && test -f bin/ovis-pty-sidecar.json || { echo 'Incomplete fork archive'; exit 1; }
./ovis-server serve --help </dev/null >/dev/null
{ ./bin/ovis-pty-sidecar 2>&1 >/dev/null || true; } | grep -q '^pty-sidecar: usage:'
./bin/ovis-pty-sidecar 1 1 /bin/sh -c : </dev/null >/dev/null
trap - EXIT
echo ${INSTALLED}
`;
}

export async function installFork(link: SshLink, platform: ForkPlatform, tell: (text: string) => void): Promise<void> {
  try {
    const { path, sha256 } = await localForkBundle(platform);
    tell(`Uploading this server's local fork build for ${platform}…\n`);
    const answer = await link.upload(installScript(platform, sha256), Bun.file(path), INSTALL_MS, tell);
    if (!answer.trimEnd().endsWith(`\n${INSTALLED}`) && answer.trim() !== INSTALLED) throw new SshPcError("install", { said: lastSaid(answer) || "The PC did not confirm installation." });
  } catch (error) {
    if (error instanceof SshPcError && error.failure !== "install") throw error;
    const said = error instanceof SshPcError ? error.more.said : error instanceof Error ? error.message : "Cannot install the local fork build.";
    throw new SshPcError("install", { ...(said ? { said: lastSaid(said) } : {}), command: forkBuild(platform) });
  }
}
