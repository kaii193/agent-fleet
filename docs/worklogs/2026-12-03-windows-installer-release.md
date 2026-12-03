# Windows installer and GitHub release

**Status:** DONE (packaging and release); the switch of the running daemon to the installed copy is tracked separately.

## Goal

Ship Agent Fleet as a Windows installer on GitHub Releases, so that the app, the daemon and the MCP server run without the source repository.

## Success criteria

- C1 `pnpm dist` produces `packages/app/dist/Agent-Fleet-Setup-<version>.exe`.
- C2 The package carries `resources/services/daemon.mjs`, `resources/services/mcp.mjs` and `resources/agent-tools/remove-file.mjs`.
- C3 The bundled daemon starts with plain `node` and listens; the bundled MCP server answers `initialize` and `tools/list` and reaches the daemon (`list_tasks`).
- C4 A packaged app launches `resources/services/daemon.mjs`; a source checkout still launches `packages/daemon/src/main.ts`.
- C5 The daemon's agent-tools directory is `resources/agent-tools` when bundled and `scripts/agent-tools` from source.
- C6 typecheck, lint and unit tests pass.

## Changes

- `packages/app/services.vite.config.mts`: bundles the daemon and MCP entry points (and zod, shared) into ESM files under `out/services`.
- `packages/app/package.json`: version 0.1.0, `dist` script, electron-builder config (NSIS per-user, x64; services and agent-tools as extra resources). Root `pnpm dist`.
- `packages/app/src/main/index.ts`: packaged builds launch the bundled daemon.
- `packages/daemon/src/claude-command.ts`: `AGENT_TOOLS_DIR` prefers the bundled `../agent-tools` directory when it exists.
- Dependency added (approved): `electron-builder@26.18.1` (devDependency). `electron-winstaller`'s build script is not allowed; the NSIS target does not use it.
- README: install from a release, MCP paths for the installed copy.

The daemon and the MCP server run with the system `node`, not Electron's. If the daemon ran on `Agent Fleet.exe`, the installer could not replace the exe while the daemon was running.

## Result

C1, C2:
```
-rwxr-xr-x 121542034 Agent-Fleet-Setup-0.1.0.exe
win-unpacked/resources: agent-tools  app.asar  elevate.exe  services
win-unpacked/resources/agent-tools: remove-file.mjs
win-unpacked/resources/services: daemon.mjs  mcp.mjs  schemas-G1Jr4eHi.mjs
```

C3 (isolated pipe and data directory, not the running daemon):
```
daemon: 2026-12-03T01:09:27.835Z INFO agent-fleet daemon 14500 listening on \\.\pipe\agent-fleet-bundle-smoke-20140, data in C:\Users\DRT-PD3\AppData\Local\Temp\af-bundle-smoke-YBRiD6
mcp initialize: {"name":"agent-fleet","title":"Agent Fleet","version":"0.1.0"}
mcp tools: 11
list_tasks via daemon: {"content":[{"type":"text","text":"[]"}],"isError":false}
```

C4, C5: checked against the installed copy when it is switched over (see the hand-over note).

C6:
```
packages/mcp typecheck: Done
packages/daemon typecheck: Done
packages/app typecheck: Done
lint exit 0
 Test Files  14 passed (14)
      Tests  138 passed (138)
```

## Deferred

- No app icon (electron-builder uses Electron's default icon).
- The installer is not code-signed, so SmartScreen warns on first run.
