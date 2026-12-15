# Company Workspace — Desktop App (Tauri)

Same frontend and **same backend** as the web app (`https://company-workspace.onrender.com`).
Desktop mode (`VITE_DESKTOP=true`, see `frontend/.env.desktop`) uses Bearer-token auth
(access + rotating refresh token stored in the webview) instead of cookies — the API is identical.

## Build locally (macOS, universal Intel + Apple Silicon)

Prerequisites: Node 22, Rust (`rustup`), Xcode Command Line Tools.

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm --prefix frontend ci
npm --prefix desktop ci
npm --prefix desktop run build -- --target universal-apple-darwin
# -> desktop/src-tauri/target/universal-apple-darwin/release/bundle/
#    macos/Company Workspace.app  and  dmg/Company Workspace_1.0.0_universal.dmg
```

The build runs `frontend`'s `build:desktop` script (`vite build --mode desktop`), which bakes in
`VITE_API_URL=https://company-workspace.onrender.com` from `frontend/.env.desktop`.

## Integrated builds (GitHub Actions)

`.github/workflows/desktop-build.yml` builds on **manual dispatch** (Actions → Build Desktop Apps → Run workflow)
or on version tags (`v*`): macOS universal (`.dmg` + `.app`) and **Windows** (NSIS `.exe` + `.msi`).
Download artifacts from the workflow run page.

Note on Windows 7: installers are produced, but current Microsoft WebView2 runtimes no longer
support Windows 7 — the app is expected to run on Windows 10/11. A legacy-compatible (Win7) build
would require an older Electron/Chromium engine as a separate effort.

## Dev

```bash
npm --prefix desktop run dev   # tauri dev (frontend dev server on :5173 against your local backend)
```

Unsigned builds: macOS Gatekeeper may block first launch — right-click the app → Open, or run
`xattr -dr com.apple.quarantine "/Applications/Company Workspace.app"` once after installing.
Code-signing/notarization can be added later with an Apple Developer ID.
