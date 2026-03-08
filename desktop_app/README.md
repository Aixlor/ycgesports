# YCG Desktop App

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
In packaged installs, the app currently defaults to bundled local site files.
If `YCG_WEB_URL` is set, the app loads that live URL instead.

## Live Website Source

Optional live website source:
- `YCG_WEB_URL` = website URL to load in the desktop app
- Example: `https://your-domain.com/ycg.html`

If `YCG_WEB_URL` is not set, the app uses bundled local files.

Offline behavior (installed app):
- If the live site is unreachable, the app shows an offline page with a `Retry` button.
- `Retry` attempts loading the live site URL again.

## Data Persistence

In the desktop app, account/content save data is persisted to an Electron storage file (`ycg-storage.json`) in the app user-data directory so saves stay consistent across app pages.

## Browser + App Roster Sync (Supabase)

To keep admin roster/content edits the same across browser and desktop app, use shared cloud sync.

1. Create a Supabase project.
2. In Supabase SQL editor, run:

```sql
create table if not exists public.ycg_content_state (
  id text primary key,
  edits_payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.ycg_content_state enable row level security;

drop policy if exists ycg_content_read on public.ycg_content_state;
create policy ycg_content_read
on public.ycg_content_state
for select
to anon
using (true);

drop policy if exists ycg_content_write on public.ycg_content_state;
create policy ycg_content_write
on public.ycg_content_state
for insert
to anon
with check (true);

drop policy if exists ycg_content_update on public.ycg_content_state;
create policy ycg_content_update
on public.ycg_content_state
for update
to anon
using (true)
with check (true);
```

3. Open [sync-config.js](c:\ycg\js\sync-config.js) and set:
   - `enabled: true`
   - `supabaseUrl: 'https://YOUR_PROJECT.supabase.co'`
   - `supabaseAnonKey: 'YOUR_ANON_KEY'`
4. Rebuild desktop app so updated web files are bundled.
5. Admin edits made in browser will sync to app (and app edits back to browser) via cloud state.

Notes:
- Poll interval is `pollMs` (default 15000 ms).
- If cloud config is disabled, app/web fall back to local storage only.

## Auto Update Popup

Installed app builds can now check for updates and show popup prompts:
- Update available: asks to download now or later
- Update ready: asks to restart and install

Setup:
1. Host your Electron update artifacts (`latest.yml` + installer files) on a URL.
2. Launch the installed app with environment variable `YCG_UPDATE_URL` pointing to that folder URL.
   - Example: `https://your-domain.com/ycg-updates/`
3. The app checks once at startup, then every 4 hours.

Note:
- `YCG_UPDATE_URL` is for app binary updates only.
- `YCG_WEB_URL` is for live website content loaded by the app.
- Auto-update checks are disabled when `YCG_UPDATE_URL` is not set, and in `npm start` dev mode.

## Build an EXE (Windows)

1. Open terminal in `desktop_app`
2. Build app files:
   - double-click `build-app.bat` (recommended)
   - or run `npm install` then `npm run dist`
3. Open `desktop_app/dist`
   - `YCG-Esports-1.0.0-x64.exe` (installer with options like install folder + desktop shortcut)
   - `YCG-Esports-1.0.0-x64-portable.exe` (single portable app file)

If you still see `YCG-App-...` files, you are using an old build. Delete `dist` and build again.
