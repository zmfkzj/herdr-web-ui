### Fixed
- `bun run build:remote` works again without `HERDR_BUNDLE_PTY_SIDECAR`: a Linux or macOS bundle
  takes the Rust PTY host and ACP keeper the release built from the checkout's crate sources,
  checked against the release's SHA-256 manifest, and builds them from those sources when no
  release has them and the PC can run them. A named host is still taken as it is.
