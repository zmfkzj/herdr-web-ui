### Fixed
- A mismatched fork bundle reports the manifest name, its version and the version this server
  needs. Rebuild with `bun run build:remote <platform>` or correct `OVIS_BUNDLE_MANIFEST` on
  the connection server. An older bridge manifest can never be installed as a standalone PC.
