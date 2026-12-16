### Fixed
- `bun run build:remote` works again without `HERDR_BUNDLE_PTY_SIDECAR`: a Linux or macOS bundle
  takes the Rust PTY host the release built from the checkout's crate sources, checked against the
  release's SHA-256 manifest, and builds it from those sources when no release has it and the PC
  can run it. A named host is still taken as it is.
