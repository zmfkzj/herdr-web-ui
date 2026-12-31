### Fixed
- `bun run build:remote` can build the PTY for Linux ARM64 and Apple Silicon from a Linux
  x64 checkout. Prepare the Rust targets and local linker once as described in `docs/remote-pcs.md`.
  A separate `HERDR_BUNDLE_PTY_SIDECAR` is no longer required.
