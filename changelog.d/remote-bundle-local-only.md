### Changed
- Add PC over SSH installs only a standalone Ovis built in this fork with
  `bun run build:remote <platform>`. It checks the local manifest and archive before upload
  and the checksum on the other PC before starting. There is no published release fallback.
  A PC already running Ovis stays in charge of its installation. See `docs/remote-pcs.md`
  for manual updates.
