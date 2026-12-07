# Changelog

All notable changes to DOVIRA. Dates are the release dates on GitHub.

## [2.0.0] - Unreleased (in final verification)

DOVIRA 2.0 is the big one: six upgrade rounds since 1.4.3, and now three
platforms. Highlights: a rebuilt compact interface with real chunk-map
progress (1.5); failures that explain themselves, with relink, conflict
dialogs and mirror racing (1.6); browser-extension media sniffing and
torrent file selection (1.7); data-cost budgets, a night window, AI batch
rules in English and Bangla, publisher verification, perceptual duplicate
detection, and RPC + CLI automation (1.8); a LAN hostel cache so a file a
friend on the same Wi-Fi already has never touches your data balance
(1.9); and an optional Study pack — course downloads, Bangla subtitles,
transcript clip search, notes and Anki export — that stays completely
invisible until you turn it on (2.0). 687 automated tests guard the
release. The detailed notes for each round follow below.


### Fixed
- Security hardening from a pre-launch bug-bounty audit (no critical or high findings): the extension's floating Download button now ignores synthetic clicks dispatched by page JavaScript — only real user clicks can start a download request; app windows open only plain http(s) links externally and stay pinned to the app page; yt-dlp always runs with --ignore-config so a planted user config file cannot inject options such as --exec. A dependency audit found production dependencies clean; safe dev-tooling patches were applied (including the cross-spawn Windows command-injection fix).
- Build integrity: dist builds now regenerate the engine hash manifest from the fetched binaries and fail if any packaged engine differs from it (a stale manifest once shipped with a newer yt-dlp and triggered the startup "Engine binary warning").

- Engine warning self-heal: a genuine official yt-dlp that reached disk outside the app's own updater (a dev run, a manual replace, a build that packaged a pre-updated binary) used to trigger the startup "Engine binary warning" on every launch, forever — the auto-update's "already current" path never recorded its hash. DOVIRA now verifies such a binary against yt-dlp's official SHA2-256SUMS and, on a match, records its hash and starts clean. A tampered file still warns: it can never match the official sums.

- Extension one-click takeover now resolves the real media link on every site. On Facebook (and other SPA feeds: Instagram, YouTube Shorts, TikTok, X, Reddit, Vimeo, Dailymotion, Twitch) the floating Download button used to send the site's homepage URL when the address bar sat at the feed root, and the app rejected it with "Unsupported URL". The button now finds the clicked video's permalink in the page (nearest matching link, og:url/canonical, Facebook video id), falls back to the media stream the extension already sniffed for that tab, and only then gives up with an honest "No link found" on the button — a bare homepage URL is never sent. If a homepage link does reach the app, it now says so plainly ("This looks like the site's homepage, not a video link") in English and Bangla instead of the cryptic engine error.

- Facebook news-feed video posts download with one click too. Feed posts permalink to /posts/<id> (the timestamp link), group permalinks, or story.php — never to /videos/<id> unless the post is a video upload — so the extension now recognizes those post-level links and resolves them inside the clicked post's own card: a neighboring post's video link can never be borrowed, and when the clicked post carries both a post link and a direct video link, the direct one wins.

### Added

- Three platforms: DOVIRA now ships for Windows (installer), Linux (AppImage and .deb), and macOS (Apple Silicon and Intel, .dmg and .zip) from the same release. The macOS build is unsigned (no paid Apple Developer account), so the first launch needs right-click > Open; macOS updates are manual. Windows and Linux auto-update as before, with every update SHA-256-verified against the release checksums before installing.
- Study pack: an optional student module (Settings > Study), off by default — while off, no Study UI exists anywhere and no study work runs. Turning it on adds a Study page for course downloads, clip search, notes and Anki export.
- Course downloads: paste a course playlist and lectures land in week/module folders parsed from their titles (Week 03, Module 5, Chapter 2, Bangla digits included), with index-prefixed file names. The course view tracks downloaded/total per module and can resume missing lectures.
- Subtitles for every lecture: sidecar .srt files (human-made first, auto-captions as fallback), with optional Bangla translation written beside the original as .bn.srt. Translation uses a local Ollama/LM Studio model or your own Gemini key; with neither set up, DOVIRA says so instead of faking a translation. Timestamps are preserved exactly.
- Transcript clip finder: type what was said and DOVIRA finds the moment in the subtitles, then downloads just that part (with a few seconds of padding). Available on the Study page and inside the Add dialog.
- Notes skeleton: each course video gets a .notes.md with chapter or transcript-section headings, timestamp links back to the video, and space for your own notes.
- Anki export: flashcards (TSV) from a course or a single lecture. Cards quote the lecture transcript with a timestamp link — extractive, nothing invented.

### Changed

- Database migration v11 adds the courses table and per-download course membership. Inert while Study mode is off.

## [1.9.0] - 2026-12-06

### Added

- LAN hostel cache: share completed downloads with other DOVIRA PCs on the same Wi-Fi/LAN (Settings > LAN sharing). Sharing is off by default — while off, DOVIRA announces nothing and opens no LAN port. Discovery is mDNS with a manual IP:port fallback for AP-isolated routers.
- Two-sided pairing: both PCs show the same 6-digit code (X25519 ECDH + SAS) and both must accept before anything is shared. Paired requests are HMAC-signed; secrets are stored encrypted; revoking a peer cuts access immediately.
- Privacy modes: hash-only (default — peers can only ask "do you have this exact file?" by hash; names stay private) or browse (opt-in — paired peers can list shared file names).
- LAN fetch: when a paired PC already has the file a new download wants (GitHub digest, torrent infohash, or a pasted SHA), the Add dialog offers it with a chip. Transfers resume with Range requests, are SHA-256-verified, count as Local (no data cost), and fall back to the internet automatically if the peer disappears or the hash mismatches.
- QR share links: from a completed download's drawer, create a time-limited LAN link + QR code anyone on the LAN can open in a browser. Links expire, can be stopped, and downloads through them are counted.
- A status-bar indicator shows while LAN sharing is on, with an optional auto-off timer so it is never forgotten.

### Changed

- Database migration v10 adds LAN fetch fields per download, the paired-peers table, and QR share tokens (hashes only).

## [1.8.0] - 2026-12-06

### Added

- Data-cost intelligence: set your data price (taka per GB) and every download shows its estimated cost. A monthly data budget pauses metered downloads when it runs out; the status strip and Settings > Data & Budget show a live meter with this month's spend.
- Night window: downloads can be restricted to a nightly window (e.g. 02:00-06:00) with a per-night cap — they pause outside the window and resume automatically. A morning summary shows last night's usage.
- Local-route awareness: downloads from LAN/private addresses or your own BDIX/local host list get a Local badge, cost nothing, and (by default) never count against the budget or night cap.
- AI selection rules: in the Add dialog's batch and playlist lists, type a rule like "only 720p, under 2 GB, Bangla subtitles if available" (Bangla works too: "শুধু ৭২০পি, ২ জিবি-এর বেশি না") and DOVIRA ticks the matching items, showing why each excluded item was dropped. The parser is fully offline; an optional model refinement (local Ollama/LM Studio or your own Gemini key) can fill gaps but can only add constraints, never loosen them.
- Publisher verification: GitHub release assets are checked against the SHA-256 digest the publisher published — matching files get a "Publisher-verified" badge; a mismatch is flagged loudly and the file is kept, never deleted. Releases without a digest say so honestly.
- Clean rename: release-style names (Movie.Name.2024.1080p.WEB-DL.x264-[site].mkv) get a readable suggestion (Movie Name (2024) [1080p].mkv) with Apply/Undo in the drawer, or automatic renaming if you turn it on.
- Content-aware duplicates: completed videos get a perceptual frame hash, so the same video at another resolution is flagged as duplicate content even when the bytes differ.
- Category suggestions: after a download finishes, DOVIRA suggests a category from the filename/content and offers one-click Accept in the drawer.
- RPC + CLI automation: an aria2-compatible JSON-RPC server (localhost, token-authenticated, rate-limited; LAN access is an explicit opt-in with a warning), a `dovira` CLI (add/list/status/wait/pause/resume/remove), and a completion webhook for n8n-style flows. See Settings > Automation.

### Changed

- Database migration v9 adds the per-day data-usage ledger and the v1.8 download fields (local route, publisher digest, frame hash, rename/category suggestions).

## [1.7.0] - 2026-12-06

### Added

- Torrent file selection: adding a magnet or .torrent now fetches its metadata first and opens a file-tree dialog — pick which files to download, see sizes and the total selected size, select all/none or videos only, and mark files High priority (high-priority files download first, then the rest; aria2 has no per-file priority, so DOVIRA stages the selection). Dropped .torrent files open the dialog too. Settings > General has "Start torrents immediately" to skip it. The selection survives restarts, and queued/paused torrents can change it from the drawer.
- Swarm detail in the drawer for torrents: peers, seeders/leechers, fastest peer speeds, uploaded bytes and ratio, and DHT status, refreshed while the torrent runs.
- Extension media sniffing: the browser extension now detects media pages load (video/audio files, HLS/DASH streams with segments folded into their manifest, subtitles, images) and lists it in the popup's new Resources and Images tabs with checkbox selection and a per-tab badge count. Sniffing is local-only and can be turned off in the extension Options; see extension/README.md for permissions and limits.
- The Add dialog shows a torrent's real file count and total size when its metadata can be read upfront.

The sniffing and torrent-selection patterns were inspired by Ghost Downloader 3's behavior, reimplemented from scratch in DOVIRA's own code (clean-room; no Ghost code or assets used).

## [1.6.0] - 2026-12-06

### Added

- Resilience upgrade (v1.6): failures now explain themselves. aria2 error codes and yt-dlp/network failures map to plain categories (network, 403/404/410, disk full, permission, checksum mismatch, engine missing, ...) in Bangla and English, each with a suggested next step shown on the card and in the drawer; the raw engine message stays in the drawer details. Permanent failures (404, disk full, DRM, ...) no longer burn auto-retries.
- Replace link (relink): a failed or stalled file download can be pointed at a fresh URL. DOVIRA probes the new link, checks it plausibly matches (size, name, range support), and resumes from the partial; a mismatch warns first and offers a restart instead.
- Name-conflict dialog: when the target file already exists, DOVIRA asks - overwrite, rename (keep both), or skip - per download or applied to all waiting ones. No more silent "name (1)" renames. Overwrite is refused while another live download owns the path.
- Per-download connection tuner in the drawer: set 1-32 aria2 connections for one task (or Auto), applied live and remembered per download.
- GitHub / Hugging Face mirror race: for release and model-file links, DOVIRA probes the original and your configured mirror templates together and downloads from the fastest, keeping the rest as fallbacks. No third-party proxies are built in - with no mirrors configured, downloads use the original link only. Origin cookies/authorization headers are never sent to a mirror.
- Wrapped-link unwrap: redirect wrappers (Google/Facebook/YouTube redirects, shorteners like t.co/bit.ly, thunder/flashget/qqdl links) are unwrapped to the real address before fetching, and the Add dialog shows the resolved target.
- yt-dlp browser impersonation (Settings > Engines): when the bundled yt-dlp supports it (curl_cffi targets), yt-dlp can present as a real browser to bot-blocking sites. The Settings line reports support honestly.

### Fixed

- Duplicate detection is kind-aware: a downloaded video no longer blocks the same link's audio (or a different format) as "already downloaded".
- A 404 from yt-dlp could be misreported as "needs a login" (the old matcher read "webpage" as an age gate). Error mapping now requires real HTTP context, and 410 Gone has its own message.
- Quality rows are built from the video's actual format heights with real dimensions: 1440p tiers appear, and ultrawide (e.g. 2560x1080, 3440x1440) is labeled by its true size instead of a wrong "1080p".
- Fetching video info retries once with a longer timeout instead of failing at 60s on slow networks.

The resilience patterns were inspired by Ghost Downloader 3's behavior, reimplemented from scratch in DOVIRA's own code (clean-room; no Ghost code or assets used).

## [1.5.0] - 2026-12-06

### Added

- Look upgrade (v1.5): the download list is rebuilt around compact task rows with a chunk-map progress line drawn from aria2's real piece bitfield (paused turns solid amber; the percentage and speed sparkline stay - they are DOVIRA's edge). One unified toolbar (All / Downloading / Completed, Start all / Pause all, sort, category, live total speed) replaces the old button row and stat cards, which became a single status strip.
- Multi-select with a batch command bar: tick rows (shift-click for ranges, Ctrl+A for all visible) and pause, resume, retry, remove, delete files, or move them to a category - optionally moving the files on disk too.
- Task detail drawer: piece map, connections, torrent seeders, retry count, file info with copy buttons, per-download speed limit, category move, and SHA-256 verification (paste an expected hash to compare; the verified badge stays on the row).
- Categories everywhere: every download carries a persisted category (Video / Music / Documents / Archives / Programs / Images / Others), filterable from the sidebar and toolbar; batch adds now show per-item draft cards where each line's category and folder can be reviewed before anything starts.
- Theme unification: brand green is the default accent in both dark and light themes (dark was blue before), with an accent picker in Settings (green / blue / violet / orange / pink / system). Settings itself is now grouped - the left nav switches groups instead of scrolling one long page.
- Drop overlay: drag a link or a .torrent file onto the window to add it. The list is virtualized, so hundreds of downloads scroll smoothly. Empty states now explain themselves per filter instead of showing a blank list.

The compact-row direction was inspired by Ghost Downloader 3's UI patterns, reimplemented from scratch in DOVIRA's own code (clean-room; no Ghost code or assets used).

## [1.4.3] - 2026-11-25

### Added

- Auto-start on Windows login, always on: DOVIRA now registers itself to start with Windows (no toggle, no Settings UI) and opens hidden to the tray, so the extension and the Local API are ready without opening the app. Click the tray icon - or start a download from the extension - to bring the window forward. The real proof is a laptop restart.

## [1.4.2] - 2026-11-25

### Fixed

- The Add dialog could open but stay invisible: clicking the extension's floating Download button queued the dialog and loaded the formats, but the app window never came to the front over the browser (Windows blocks a background app from stealing focus, and showing an already-visible window does not change its z-order). The window is now brought forward with restore/show plus an always-on-top pulse (focus + moveTop, topmost cleared at once), wired into both the extension-dialog hook and the direct-download hook, with a log line when it fires. Verified in a probe; the real focus-steal proof is a click on a real desktop.

## [1.4.1] - 2026-11-24

### Added

- IDM-style download progress window: a separate small window now opens automatically when any download starts (Add dialog, extension, AI Assistant) — filename, total/downloaded size, %, speed, ETA, Pause/Resume/Cancel. On completion it stays open with Open / Show in folder / Close (no auto-close). Always on, no toggle.
- The extension's floating Download button now opens the app's Add dialog with the video's formats loading, so you pick Video quality or Audio (MP3) before the download starts — it no longer starts the download at once with defaults. The direct-download path is kept for API senders and the AI Assistant's download command.

### Fixed

- The Add dialog could open in the wrong window: when a progress window was open, the extension-download event went to the first window in the list instead of the main window, so the dialog never appeared. Extension events now address the main window explicitly.
- The duplicate check disagreed with itself: the Add dialog pre-check compared name + size, but the queue safety net compared name only, so a same-name different-size re-download was refused with a bare "already downloaded" error. The safety net now uses name + size too; same name + same size is still refused.

## [1.4.0] - 2026-11-24

### Added

- IDM-style direct download: the extension's floating Download button now starts the download at once — best quality up to the Settings cap, auto subtitles per Settings — with no Add dialog; the app window opens over the download in progress. A playlist URL falls back to the Add dialog so entries can be picked. The popup, right-click menu and download intercept keep the dialog flow.
- AI Assistant FAQ: the assistant now answers setup/how-to questions from a built-in knowledge base — extension setup in Chrome (English + Bangla, full steps), audio/MP3 download, why fetching takes ~10s, DRM sites, and where downloads go (now shows your real download folder). No web page, no network call, no model.
- Engine auto-update that actually works: yt-dlp now checks for a new release shortly after startup and updates itself in place (checksum-verified, backup + rollback — the same path as the manual Settings update). When a YouTube fetch fails with a stale-engine error, the app updates yt-dlp once and retries the fetch once before showing the error, so a future YouTube player change heals itself instead of breaking downloads until someone presses a button. The last attempt is logged and shown in Settings > Diagnostics.
- Setup guide video in the app: Settings > Setup & diagnostics now plays the 76-second guide (Settings tour + 4-step extension setup) from a single bundled file — replacing the file updates the video with no code change.

### Fixed

- Settings "auto-update engines" toggle was dead: it defaulted OFF and nothing in the app read it, so installed apps never updated yt-dlp by themselves. It now defaults ON, drives the startup check + self-heal above, and profiles that never touched it are migrated to ON once (an explicit OFF is respected).
- Engine auto-update could fail with EBUSY on Windows: the status bar re-resolved all four engine versions every 5s, so a yt-dlp --version child was usually running exactly when the updater tried to rename the binary. Engine versions are now resolved once and cached (invalidated after an update), and the replace retries a few times before giving up. This also stops ~2,900 pointless process spawns an hour.
- YouTube downloads fixed: bundled yt-dlp 2026.10.26 -> 2026.11.23 — YouTube changed its player clients (the `web` client broke/slowed extraction, so fetching a video could hang past the 60s timeout and the Add dialog showed no formats, no audio quality and no download). The new yt-dlp drops the broken client; fetching the failing video now completes in ~15s with full formats.
- History now shows the completion time: a finished download showed its added time in History but its completion time on Home (e.g. 1:52:29 vs 1:52:52 for the same 21s download). History now uses the completion time for completed rows (added time for failed/cancelled), and the Today / last-7-days filters use the same displayed time.
- Direct download of a playlist/channel URL no longer hangs: the extension button used to spin for 2+ minutes (flat-playlist fetch 60s timeout, then a second 60s single-video fetch) and then fail without opening the dialog. addFromExtension now answers playlist from the URL shape alone, so the Add dialog opens at once.
- Assistant no longer hijacks how-questions: "how do I download audio as mp3" used to get the "send a link" reply because the download-verb check had no question veto; questions now reach the FAQ answers.
- Regenerating the pairing token now shows feedback: the button used to swap the token silently (the app logged it, Settings showed nothing), so the extension kept the old token and pairing broke without explanation. The new token is now revealed with a confirmation line right after regenerating.

## [1.3.1] - 2026-11-24

### Fixed

- Instant Add dialog: the dialog now opens immediately (~13ms) with the video and audio tabs shown at once; formats load in the background instead of blocking on yt-dlp extraction (~5-10s wait gone). The dialog now also opens correctly from the extension's floating button, which used to open nothing.
- Facebook Reels: the floating Download button now appears on Reels videos — video detection works through overlays.
- Fetch cache: clicking the same video a second time is instant (~10ms) instead of re-extracting (~10s).

## [1.3.0] - 2026-11-23

### Added

- AI Assistant that DOES things: paste a link with "download this" / "ডাউনলোড করো" and the assistant starts the download; "pause / resume / cancel / retry / download next <name>" controls downloads by name. Rule-based only — no API key, nothing leaves the machine; questions (why/how/কেন/কিভাবে…) are never executed as commands.
- AI auto quality + auto subtitles: when a download starts, the best quality at or below the Settings default and the best subtitles (your language → English → auto-captions) are picked automatically, and the Add dialog pre-checks them. New Settings toggles in Video & audio (auto quality on by default, auto subtitles off).
- Smart queue: pin a queued/paused download to the top (pin button on the row, pinned badge); pinned rows start first.
- aria2 adaptive connections: fast connections now use up to 32 connections per server (was 16); medium 16, slow 8, unstable 4. Settings connections limit raised to 32. Plain-file downloads accept mirror URLs via the Local API (`mirrors`, max 5).
- Live-stream recording: a live stream in the Add dialog shows a Record panel — records to a plain `.ts` file while the stream plays; the download row gets a red REC badge and a Stop button that keeps the recorded file.
- Channel subscriptions: subscribe to a YouTube channel/playlist URL; the app checks in the background (60s after startup, then every 6h) and lists new videos with Download buttons. New Sidebar section with a pending-count badge.
- In-app preview player: completed video/audio rows get a Play button that opens a small player (Range/seek supported via the Local API `GET /preview`).
- Community translations: `docs/translations.md` translator guide + `AVAILABLE_LOCALES` registry — a new locale is one dictionary file + one registry line. No machine-translated locales.
- Winget manifests (`packaging/winget/`, v1.2.0) and Firefox AMO listing notes (`docs/firefox-amo-notes.md`) — human submission only.
- One-click pairing: a "Pair extension" button in Settings > Setup & diagnostics opens the extension's Options page with the token pre-filled and auto-saved (manual copy-paste stays as fallback). The extension reports its Options URL to the app on its status ping.
- IDM-style floating download button: hovering any video shows a small Download button over its top-right corner; click sends the video to the app (page URL on YouTube/blob sources, real media URL otherwise). On by default; tiny videos/ads are skipped; fullscreen supported.

### Fixed

- Browser extension load-path bug: the guided install now points at the BUILT extension folder (`extension\dist` for dev, `resources\extension` in the installed app) and refuses the source folder — loading `extension\` itself used to fail with "Could not load javascript 'content.js'". `extension\README.md` now says so explicitly.
- Smaller installer: ffprobe is no longer bundled — media probing now uses `ffmpeg -i` instead (saves ~105 MB unpacked). Removed from the binary fetch/hash scripts and the startup hash manifest.

### Added

- One-click paste-and-download: a "Paste & download" button in the home toolbar reads the link from the clipboard, fetches its info and starts the download with the app's defaults. Playlists, torrents and multi-media posts open the Add dialog instead of guessing.
- Filename style presets in Settings > Smart: Title + quality (default), Title only, Title + uploader, Uploader + title + quality, Title + date, or Custom. Picking a preset sets the filename template; editing the template by hand switches the preset to Custom.
- Multi-media picker: when a link resolves to several media items (e.g. a gallery/carousel post), the Add dialog lists them with thumbnails and durations — pick the ones to download, at one quality for all.
- Local API documentation: `docs/local-api.md` covers the endpoints, Bearer token auth, the Origin rule, request/response examples and error codes; linked from Settings > Setup & diagnostics (Browser extension section).

### Fixed

- fetchInfo results are now cached in memory for 5 minutes, so re-opening
  the Add dialog for the same link is instant; the cache is bypassed by the
  dialog's Retry button and cleared when a download for that URL starts
  (#1, #8).
- `listDownloads` totalBytes for yt-dlp items now reflects the real
  merged-file size on disk instead of the last per-format progress total
  (which was the audio stream's size) (#3).
- The duplicate panel now appears for plain-file re-adds too, with working
  Re-download / Skip / Keep both, and an Open folder button for the
  existing file (#2, #4).
- Settings > Smart local-model Test now reports what it tested — provider,
  host, model — and the failure reason (unreachable / timeout / bad
  answer) (#5).
- Ctrl+Enter (Cmd+Enter on macOS) now submits the Add dialog, except while
  the duplicate panel is open or a fetch is running (#6).
- The status bar shows the current Smart Download network class (fast /
  medium / slow / unstable) while a download is active (#7).

## [1.2.0]

### Added

- First-run setup wizard (Bangla + English): welcome with language picker, download
  folder pick with free-space display, guided browser-extension install, done screen.
  Skippable; re-openable from Settings > Setup & diagnostics.
- Guided in-app extension install: live connection status (extension last seen), copy
  folder path / open folder, copy `chrome://extensions` address, load-unpacked
  walkthrough, token copy + regenerate, Test connection button. The extension now
  checks in with the app every minute (chrome.alarms) and syncs the floating-button
  and download-intercept switches from the app — the app is the single source of
  truth; both default OFF.
- In-app diagnostics (Settings > Setup & diagnostics): Local API, yt-dlp (version +
  update available), aria2, extension connection, and download folder (missing folder
  is created, under 1 GB free space warns), each with a plain-language Bangla/English
  explanation and a one-click fix where one exists (update yt-dlp, open setup,
  choose folder).
- New `dovira:diagnostics:run`, `dovira:extension:folderPath`, and
  `dovira:extension:openFolder` IPC channels; Local API `GET /extension-settings`
  (floating button + intercept, token-authenticated); `ExtensionApiStatus` now
  includes `extensionSeenAt`.
- AI Assistant: new "diagnose" topic — "my download is not working / সমস্যা" points
  at Settings > Setup & diagnostics and its one-click fixes.
- Settings now include `setupCompleted`, `extensionFloatingButton`, and
  `extensionIntercept` (all default false/off).

### Changed

- Extension options page no longer has the download-intercept checkbox — the switch
  lives in the app and syncs to the extension. The floating button is also gated on
  the app switch (default off); a page already open needs a reload after enabling.
- Extension version 1.2.0.

## [1.1.0] - 2026-11-23

AI Assistant (post-v1.0, plan §16) — chat helper in the sidebar.

### Added

- **AI Assistant**: answers download questions from live app state — what's downloading, why something failed (plain-language error + what to do next), history search by keyword/kind/date, and how-to guidance for every feature. Rule-based and fully local: no API keys, no paid API, nothing leaves the machine.
- **Optional local model**: questions the rules can't answer can go to a local Ollama or LM Studio model (Settings > Smart features > Assistant uses local model, default off). Reuses the Phase 7 endpoint settings; 5s timeout, silent fallback to rules. No Ollama/LM Studio runs on the test machine — verified against a fake local endpoint.
- Chat history is in-memory only (last 50 messages, resets on restart).

## [1.0.0] - 2026-11-23

Smart features + v1.0 launch (Phase 7 Smart).

### Added

- **AI File Organizer** (Settings > Smart): downloads sorted into Video, Music, Documents, Archives, Programs, Images or Others — from file extension, yt-dlp metadata (category, duration) and source domain. Folder names editable; extension overrides supported.
- **Smart filenames**: strips `(Official Video)`, `[HD]`, emoji and extra spaces; user-editable template (default `{title} [{height}p]`) with a live preview in Settings and a one-click preview + revert in the Add dialog.
- **Duplicate Detection**: history check (same URL or same video + format) + destination-folder check (same name + size). The Add dialog offers Re-download / Skip / Keep both; a safety net in the queue catches races and extension adds.
- **Smart Download**: rolling speed measurement adapts aria2 connections (fast 16 / medium 8 / slow 4) and yt-dlp fragments (`-N 8/4/2`), live-retunes running aria2 downloads every ~10s, and stretches retry gaps when slow/unstable.
- **Local AI model hook** (optional, off by default): Ollama or LM Studio endpoint in Settings for downloads the rules cannot categorize — one call per download max, 5s timeout, silent fallback to rules. No bundled model.
- **fetchInfo timing**: duration logged to `dovira.log`; yt-dlp is pre-warmed at startup (the first fetch after a cold start was reported at 10s).
- README refresh (screenshots, Smart features, v1.0 limitations), CONTRIBUTING.md, Code of Conduct, issue + PR templates, this changelog.

### Changed

- Version 1.0.0 in `package.json` and the browser extension manifest.
- i18n: 41 new keys (en + bn, 368 each).

### Fixed

- `remote_id` (`<extractor>:<videoId>`) is now stored for every yt-dlp download — duplicate detection by video identity works instead of URL only.

## [0.7.0] - 2026-11-22

V22-style redesign: Mint light theme is now the default (one-time migration from dark), emerald sidebar + banner, orange Add CTA, 4-card stats row (Today / Current speed / Active / Total size), Site Grabber button in the empty state, theme toggle moved to the sidebar bottom (reachable from every view). Fixed a React #185 blank-app crash (fresh array identity in a Zustand selector) and a stale `0.6.0` version fallback in the sidebar.

## [0.6.2] - 2026-11-22

Fixed: dialog thumbnails were blocked by the Content Security Policy (`img-src 'self' data:`) — remote `https:` images are now allowed.

## [0.6.1] - 2026-11-22

Fixed: engine binaries were resolved inside `app.asar`, so every spawn failed with ENOENT and the dialog reported `code: unknown`. Also: YouTube watch URLs carrying `list=` (radio/mix) now resolve as a single video instead of hanging in a flat-playlist fetch.

## [0.6.0] - 2026-11-22

Phase 7 (site grabber + speed limiter): scan a page for downloadable files and queue the picks; global + per-download speed limits applied live (aria2 resumes apply a changed limit; yt-dlp resumes keep the original throttle — a changed limit takes effect on the next fresh download).

## [0.5.0] - 2026-11-22

Phase 6: macOS (.dmg) + Linux (AppImage/.deb) installers built by GitHub Actions, per-OS engine binaries, app auto-update via electron-updater with mandatory SHA-256 checksum verification. CI saga: aria2 zip-layout change, macOS dylib signing, Linux `autopoint` — all fixed across three runs.

## [0.4.0] - 2026-11-22

Phase 5: browser extension (Manifest V3) — right-click "Download with DOVIRA", popup, IDM-style floating button, optional intercept (off by default), token-authenticated Local API on 127.0.0.1:17530.

## [0.3.0] - 2026-11-22

Phase 4: playlist/channel, batch, clip, metadata embed, subtitles (51 manual + 166 auto languages), thumbnail-only, torrent/magnet via aria2.

## [0.2.0] - 2026-11-22

Phase 3: cookies (`--cookies-from-browser` + cookies.txt), History page, Settings completion, Scheduler, queue reorder, tray, speed graph, clipboard watch (off by default).

## [0.1.0] - 2026-11-22

Phase 2: yt-dlp engine, Video/Audio download dialog with real format list, MP3 quality choice, engine binaries (aria2 1.37.0, yt-dlp, ffmpeg 9.0.2, Deno), one-click yt-dlp update with backup + rollback. (Phase 1 — aria2 core engine, queue, SQLite, resume — and Phase 0 — the scaffold — were built 2026-11-21 and released together as v0.1.0.)

[1.0.0]: https://github.com/Khalid635/dovira/releases/tag/v1.0.0
[0.7.0]: https://github.com/Khalid635/dovira/releases/tag/v0.7.0
[0.6.2]: https://github.com/Khalid635/dovira/releases/tag/v0.6.2
[0.6.1]: https://github.com/Khalid635/dovira/releases/tag/v0.6.1
[0.6.0]: https://github.com/Khalid635/dovira/releases/tag/v0.6.0
[0.5.0]: https://github.com/Khalid635/dovira/releases/tag/v0.5.0
[0.4.0]: https://github.com/Khalid635/dovira/releases/tag/v0.4.0
[0.3.0]: https://github.com/Khalid635/dovira/releases/tag/v0.3.0
[0.2.0]: https://github.com/Khalid635/dovira/releases/tag/v0.2.0
[0.1.0]: https://github.com/Khalid635/dovira/releases/tag/v0.1.0
