# Remote PCs in this fork

**Build on the connection server, not in the browser or on a public download service.** This fork never substitutes a published Ovis release for a missing local build. SSH connects to the other PC's own Ovis, using its normal device pairing and a private local socket. It does not manage a separate bridge. An existing Ovis can be paired without installing anything; pairing does not replace it or change how its owner maintains it.

## Build for the other PC

Use this fork's checkout with its locked Bun dependencies installed, a working Bun compiler, Rust/Cargo and `tar`. The PTY is built from this checkout with Cargo's `--offline --locked --release` flags, including when the target differs from this PC. The build never substitutes a released Ovis or PTY binary.

For example, on Linux x64, prepare the build tools **once** for both ARM64 targets:

```sh
rustup target add aarch64-unknown-linux-musl aarch64-apple-darwin
cargo fetch --locked --manifest-path crates/pty-sidecar/Cargo.toml
# Only for macOS from a non-Mac. Skip this if cargo-zigbuild and Zig are already on PATH.
uv tool run --from cargo-zigbuild==0.25.1 --with ziglang==0.14.1 cargo-zigbuild zigbuild --help
```

Then build the desired bundles, one at a time:

```sh
bun run build:remote linux-x64
bun run build:remote linux-arm64
bun run build:remote darwin-arm64
```

Linux cross-builds use Rust's `rust-lld` with the static musl target. A Mac uses its own linker for both Mac architectures. On Linux the macOS build uses `cargo zigbuild` or the cached `uv` tools above in offline mode. Rust may warn that `xcrun` is missing on Linux; Zig provides the macOS library stubs. An explicit Cargo target linker (for example `CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER`) takes precedence. To supply your own local PTY instead, set `HERDR_BUNDLE_PTY_SIDECAR` to its path. The server and PTY are both checked for the destination architecture; only native builds run them on the build host.

On a **Linux x64 build host** targeting `linux-x64`, the optional `ovis-agy-reader` helper pages through large Antigravity histories. It needs a C compiler, `sqlite3.h` and the static `libsqlite3.a`. On Debian/Ubuntu, install `build-essential` and `libsqlite3-dev` **on the build host**, then rebuild. The `sqlite3` command or runtime library alone is not enough. Without these files the bundle still works, but Antigravity uses the snapshot reader with its size limit. The remote PC needs no SQLite development package.

The target is `linux-x64`, `linux-arm64`, `darwin-x64` or `darwin-arm64`; omitting it selects the build machine's OS and CPU. For cross-compilation you also need Bun's target compiler runtime available on the build machine. When in doubt, build natively on a matching machine and copy the **pair** of files below to the connection server. Use a PTY compatible with the destination's operating system and C library. There is no Windows SSH setup.

The command builds the current client in a clean staging directory, compiles the CLI/host (`ovis-server`), includes the integrations, Rust PTY host and its verification record, and checks the architectures. Native builds run a PTY smoke test. The output for `linux-x64` is:

- `remote-bundles/fork/ovis-fork-linux-x64.tgz`
- `remote-bundles/fork/manifest-linux-x64.json`

The default directory is relative to the checkout or compiled server, not the launch directory. `HERDR_BUNDLE_OUTPUT` selects another **build output directory**. To use one specific build, set `OVIS_BUNDLE_MANIFEST` on the connection server to the **absolute local manifest filename** and restart that server. Unset it for normal per-platform discovery. URLs, links, old bridge manifests, mismatched versions, unsupported targets, missing files and checksum mismatches fail closed. The directory and both files must belong to the server account or root, without group/other write permission. Keep the whole path trusted: the manifest and SHA-256 detect mismatches, not a malicious person able to replace both files.

To check a native build, run `bun scripts/remote-bundle-smoke.ts`. It installs into a disposable local home, runs the bundled PTY, checks SSH registration and loads the served client. It also verifies that no updater manages the server. The simulated herdr session is intentionally offline.

## Add by SSH

1. Ensure the remote account has a usable `herdr` or `hc` (herdr-core) on PATH. Start its herdr session if needed. This setup does not download a runtime, install a plugin or set up a system service. The PC also needs `sh`, `tar`, `sha256sum` or `shasum`, and normal system tools.
2. From the connection server, check the host key and confirm that `ssh user@host` works without a password prompt. In **Add PC → SSH**, enter the same destination. A running Ovis is paired; a recognized installation can be started on request. Background reconnects only look for a running Ovis.
3. If there is none, choose **Install Ovis there** only after building for the indicated platform. Only this explicit request (`POST /api/machines/ssh` with `install: true`, using the existing owner and same-origin update checks) sends the local archive. The other PC verifies the checksum before extraction, checks the internal build identity, compiled server and PTY, then starts the server on loopback. A missing build is an error, never a reason to try another source.

The fresh installation lives under `~/.ovis-fork/` (private to the SSH account). `current/start` runs `ovis-server serve` directly, with its own `state/`, no automatic updater and no managed browser download. Logs are in `server.log`; the server registers in `~/.ovis/bridges` like any other Ovis. The PC lists the connection server as a device and can revoke it. If the process stops, start `~/.ovis-fork/current/start` there, or explicitly turn the PC on again here. Removing a PC from the roster does not uninstall its Ovis.

## Update or install manually

A peer's own updater can select a published release, even if it accepts an exact revision. The remote **Update** route therefore refuses both SSH and address PCs. A move cannot request a runtime download on another PC either; prepare that runtime separately. No new build is pushed on reconnect. To update an independently managed installation, stop its existing launcher first and use your own deployment procedure, not its release updater. Do not run two Ovis servers for the same herdr session.

For the standalone layout above, rebuild in this checkout and copy the new `.tgz` over your trusted file-transfer channel to the remote user's home folder. Compare the checksum to **the value printed locally by the build** before unpacking. On the remote PC, stop the previous standalone Ovis you own, then run the following in a shell. Replace the example target and checksum; use `shasum -a 256` in place of `sha256sum` on macOS.

```sh
set -eu
umask 077
archive="$HOME/ovis-fork-linux-x64.tgz"
expected='REPLACE_WITH_THE_64_HEX_DIGITS_FROM_YOUR_BUILD'
actual=$(sha256sum "$archive")
test "${actual%% *}" = "$expected"
base="$HOME/.ovis-fork"
test ! -L "$base"
test -d "$base" || mkdir "$base"
cd "$base"
next=$(mktemp -d ./new.XXXXXXXX)
tar -xzf "$archive" -C "$next"
"$next/ovis-server" serve --help
"$next/bin/ovis-pty-sidecar" 1 1 /bin/sh -c : </dev/null >/dev/null
test ! -e previous && test ! -L previous || exit 1
if test -d current; then mv current previous; fi
mv "$next" current
./current/start
```

Keep `state/` in place so paired devices remain valid. If the new server does not start, stop it, move `current` aside and restore `previous` as `current`. Once satisfied, archive or remove the old `previous` folder before the next update. If moving from an unrelated install with different state, pair again. For [Pi visual tools](pi-visual-tools.md), use this fork on both ends. Desktop viewing is not enabled by uploading a build; configure it deliberately on the PC and grant access on the connection server.
