# Humdingers offline play

While online, sign in at /play/humdingers in a regular browser window on a personal device. Choose **Play offline → Download game** on the title or touch setup screen. Wait for **Offline ready**. Bookmark the page, or use **Install Humdingers** when offered. On iPhone or iPad use Safari's **Share → Add to Home Screen**, then open that icon online and confirm **Offline ready** there. The installed app may have separate browser storage.

Open that same page or icon without internet. Play, use the usual saves and select **Continue** when you return. Unsaved play after the last checkpoint can still be lost. Reconnecting while the game is open triggers sync. If your sign-in expired, save and sign back in to the same SC2 Tools account from the same browser or installed app. A closed game does not run in the background. Check the download panel for sync status before moving to another device. The most recent timestamp wins for each slot. Avoid playing the same slot on two disconnected devices.

The downloaded copy is available to anyone using this browser profile offline, even after sign-out. Only one account at a time is selected for offline launch. Use **Offline ready → Remove download and keep saves** to remove offline access. Clearing browser data, using private mode, running out of space or storage eviction can lose unsynced data. The standalone HTML outside the website has no account connection.

## Release and verification

Deploy the API and web changes together, API first when deploying separately. No new database collection or authentication scope is required. Run the web package's normal npm build so its prebuild step produces public/play/offline.html. The game is self-contained. Its matched archive in public/play/builds is for replay. The game host accepts an optional storage adapter before boot, and demos and admin replays retain isolated storage.

The game worker controls URLs beginning with /play/humdingers and handles only host navigations and the dedicated offline game frame. It falls back on network failure and honors sign-in redirects. The cache holds just the static game and launcher. The offline page cannot mint tokens. It loads the site's authenticated sync component in a same-origin frame after reconnection. The same component runs on subsequent signed-in site visits. A user's slots, pending deletions and queue are separate from those of other signed-in users. The first account on an upgraded browser inherits its pre-existing, previously unscoped slots.

The game checkpoints activity every 30 seconds and on hide or exit. Pending reports and replay chunks go into a synchronous journal before transfer to IndexedDB. A successful API response retires an entry. Reports have stable IDs per visit, and chunks use the existing session and sequence number. Existing replay size, duration and browser compression limits still apply. The player can still choose whether to send a battle report.

From apps/web, run `node scripts/build-humdingers.mjs`, then `node scripts/test-humdingers-offline.mjs` with Playwright Chromium installed. The browser test runs locally with test auth and API responses. Run `npm test -- lib/humdingers components/humdingers app/AppShell.test.tsx app/legal` in apps/web and `npx jest --runInBand __tests__/humdingers.test.js` in apps/api.
