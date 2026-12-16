### Added
- `scripts/pi-visual-stack.sh` runs without guacd: `HERDR_STACK_GUACD=off` starts the web UI
  server alone with the desktop gateway off (`HERDR_PI_GUACD_ENABLED=0`), and `status` then checks
  only the server. On macOS, where this repository installs no guacd, that is the default unless
  `HERDR_STACK_GUACD_BIN` names one, so `bun install`, `bun run build` and the launcher install and
  start it there. Linux still starts guacd by default.
