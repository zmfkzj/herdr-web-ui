### Fixed
- `bun run build:remote` builds the native Rust PTY host locally from the locked crate sources
  without downloading a release. For another platform, name a local build with
  `HERDR_BUNDLE_PTY_SIDECAR`. The bundle builder checks the target architecture.
