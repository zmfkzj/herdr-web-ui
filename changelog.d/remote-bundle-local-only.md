### Changed
- A bridge update installs only a bundle this web server built from this branch. For a PC whose
  platform has no `remote-bundles/manifest-<platform>.json`, the update stops with what to run on
  the web server (`bun run build:remote <platform>`) instead of installing the published upstream
  release. That release's remote-v60 bridge registers in the folder bridges used before
  `~/.ovis/bridges`, so on a PC that still ran an older bridge it started nothing and the update
  ended with "Bridge did not start". A manifest named with `OVIS_BUNDLE_MANIFEST` is used as before.
