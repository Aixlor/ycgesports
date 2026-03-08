jj# YCG Desktop App

This folder contains an Electron desktop wrapper for the website.

## Run

1. Install Node.js LTS from https://nodejs.org/
2. Open a terminal in `desktop_app`
3. Install dependencies:
   - `npm install`
4. Start the app:
   - `npm start`

The desktop app bundles site files into `desktop_app/web` before launch/build.
When running from source (`npm start`), the app loads root website files directly and auto-reloads when they change, so web and app stay in sync while you edit.

## Data Persistence

In the desktop app, account/content save data is persisted to an Electron storage file (`ycg-storage.json`) in the app user-data directory so saves stay consistent across app pages.

## Auto Update Popup

Installed app builds can now check for updates and show popup prompts:
- Update available: asks to download now or later
- Update ready: asks to restart and install

Setup:
1. Host your Electron update artifacts (`latest.yml` + installer files) on a URL.
2. Launch the installed app with environment variable `YCG_UPDATE_URL` pointing to that folder URL.
   - Example: `https://your-domain.com/ycg-updates/`
3. The app checks once at startup, then every 4 hours.

Note: Auto-update checks are disabled when `YCG_UPDATE_URL` is not set, and in `npm start` dev mode.

## Build an EXE (Windows)

1. Open terminal in `desktop_app`
2. Build app files:
   - double-click `build-app.bat` (recommended)
   - or run `npm install` then `npm run dist`
3. Open `desktop_app/dist`
   - `YCG-Esports-1.0.0-x64.exe` (installer with options like install folder + desktop shortcut)
   - `YCG-Esports-1.0.0-x64-portable.exe` (single portable app file)

If you still see `YCG-App-...` files, you are using an old build. Delete `dist` and build again.
