# NoCookiesPlease

A browser extension (Chrome, Edge, Firefox, Safari) that automatically **rejects cookie-consent banners** on every website and switches off every optional category — explicitly including **"legitimate interest"** toggles — whenever a site only offers a preferences panel.

**Fully local.** The extension never saves data to disk, sends, or shares it: no network requests, no analytics, no remote code. Everything is computed in memory on your PC. Any per-site decision you make (e.g. "block cookies on this site", "hide banners here") and the "denied" counters are kept only in *session-scoped* browser rules and memory-only session storage; all of it is wiped when the browser closes.

## How it works

A content script runs at `document_start` in **every page and every frame** (many consent banners live inside cross-origin iframes), pierces shadow DOM, scans the page for ~25 s, and afterwards keeps watching for banners that appear later:

1. **Reject-all first.** Clicks "Reject all / Decline / Only necessary / …" using known CMP selectors (OneTrust, Cookiebot, CookieYes, Osano, Didomi) plus generic label matching in **English, German, French, Spanish, Italian, Dutch, Greek, Polish, Portuguese, Swedish, Danish, Norwegian, Finnish, Czech, Romanian, and Hungarian** (diacritics-insensitive).
2. **No reject-all? Open preferences.** Clicks "Manage / Settings / Preferences", then switches **off** every toggle that is not strictly necessary: optional categories (marketing, analytics, personalization, …), unlabeled purposes, and **always** any toggle labeled "legitimate interest" ("berechtigtes Interesse", "intérêt légitime", "interés legítimo", "interesse legittimo", "gerechtvaardigd belang", "έννομο συμφέρον", …). Strictly-necessary/functional categories stay on. Only once every one of those toggles is *verified* off does it click "Save / Confirm"; if a toggle refuses to switch off, nothing is saved.
3. **Still nothing?** When a banner stays unresolved for ~6 s, the page asks *you* (small in-page card): **Hide banner**, **Hide + block cookies on this site (this session)**, or **Leave banner**. This also works when the banner lives inside a consent iframe the page itself cannot see into. Asked at most once per site per browser session; "Hide" is remembered for the site until the browser closes. Hiding also gives the page back: scrolling is unlocked and empty dimming backdrops are removed.
4. **Optional hard block.** "Block cookies on this site" adds *session-only* `declarativeNetRequest` rules that remove the `Cookie` and `Set-Cookie` headers on every request **to** the site and every request the site's pages **make** (including third-party trackers). Scripts on the page can still keep data in the page itself (`document.cookie`, local storage), so this is strong but not absolute. The toolbar popup tells you when the browser does not support it. Note: blocking cookies on a site can break logins there.

### When the banner is not recognized at all

Use the toolbar popup's **Hide a banner on this page… (click it)**: the page shows a picker, you point at the banner and click (↑/↓ resize the selection, Esc cancels). The banner is hidden, scrolling is unlocked, and the same banner stays hidden on that site until the browser closes. **Stop hiding banners on this site** in the popup undoes it. The popup's **Block cookies on this site** works whether or not a banner was recognized.

### What it will never click

Auto-clicking runs on every site, including ones you are logged into, so it is deliberately conservative:

- Only buttons inside a real consent banner count: a known CMP root, or a dialog / fixed / sticky overlay (or a `cookie`/`consent`-named container) whose text mentions cookies or consent. Footers, checkout pages and account settings pages do not qualify, even if they mention "privacy".
- A button's **whole** label must match ("Reject all cookies" matches, "Decline invitation" or "Confirm order" do not). Anything labeled like "Accept / Agree / Allow all" is never clicked.
- Links that would navigate to another page, and buttons in forms with password or card fields, are never clicked.
- Exactly one click per action, at most two clicks per element and 15 per page. Success is only reported once the banner actually disappears.

The toolbar popup shows the status of the current page and offers "Reject cookies on this page now" plus the session-only per-site cookie block.

### Metrics

The toolbar icon shows a badge with how many things were denied on the current page, and the popup breaks it down for **this page** and **this browser session**:

- cookie banners rejected,
- legitimate-interest toggles switched off,
- other optional purposes switched off,
- banners hidden,
- sites with cookies blocked.

Only verified actions count: toggles count only if the Save that followed actually closed the banner, and a rejection counts only once the banner is gone. Individual cookies are not counted because they cannot be: rejecting a banner prevents them from ever being created. Counters live in memory-only session storage and reset when the browser closes.

## Install

### Chrome / Edge

1. Download/clone this repo.
2. Open `chrome://extensions` (Edge: `edge://extensions`).
3. Enable **Developer mode**.
4. **Load unpacked** → select this repo's root folder (the one containing `manifest.json`).

### Firefox

- Temporary: `about:debugging` → **This Firefox** → **Load Temporary Add-on** → select `manifest.json`. Requires Firefox ≥ 128 (Firefox runs `background.scripts`; Chromium runs `background.service_worker`; the manifest declares both).
- Firefox lets you withdraw the extension's access to websites (about:addons → Permissions). If you do, the toolbar popup shows an **Allow NoCookiesPlease on all websites** button.
- Permanent: submit to AMO (the `browser_specific_settings.gecko.id` is already set), or self-sign with `web-ext sign`.

### Safari (macOS)

Safari runs the same web extension wrapped in a native app via Apple's converter (requires macOS + Xcode):

```bash
mkdir -p safari/staging
cp manifest.json safari/staging/
cp -r src icons safari/staging/
xcrun safari-web-extension-converter safari/staging \
  --project-location safari/NoCookiesPlease.xcodeproj \
  --app-name "NoCookiesPlease" \
  --bundle-id com.jonesdesmond.nocookiesplease
```

Then open `safari/NoCookiesPlease.xcodeproj` in Xcode, set your Apple Developer team under Signing & Capabilities, and run. In Safari's settings, enable the extension. (Safari's `declarativeNetRequest` support is limited, so the cookie-header blocking may be unavailable there; banner rejection/hiding works.)

## Privacy guarantees

- Nothing is written to disk. The `storage` permission is used only for `storage.session`, which browsers keep in memory and clear when they close. It holds the "denied" counters (numbers and tab ids) and your per-site choices for this session: sites you were asked about or chose to hide banners on, origins of consent iframes seen there, and banners you picked to hide. Disk-backed storage (`storage.local`/`sync`, `localStorage`, IndexedDB) is never used (enforced by `test/manifest.test.js`).
- No network requests are made by the extension at all (checked statically by `test/manifest.test.js` and at runtime by `test/browser.test.js`).
- Web pages cannot drive the extension: content scripts can only act on the site of their own tab (the background takes the site from the browser, never from the message), only the toolbar popup can block/unblock a site, and the in-page card ignores clicks that do not come from the user.
- Per-site prompts and cookie blocks live only in memory / session rules and disappear when the browser closes.
- All matching (CMP selectors, multi-language labels) is bundled locally in `src/labels.js`.

## Limitations

- Hiding a banner is cosmetic; only the session cookie-block actually prevents `Set-Cookie` headers, and only where the browser supports it.
- Some sites re-render their banner or ignore the reject click; the extension retries a limited number of times, then asks you.
- Banners in languages not listed above are not recognized automatically; use the popup's picker.
- On sites using the IAB consent framework, the first-layer "Reject all" may not object to every vendor's legitimate interest; the extension does not yet open vendor lists to object individually.
- Blocking cookies on a site may break sign-in on that site — that's why it's opt-in per site and session-only.

## Development

No runtime dependencies. The end-to-end tests load the real extension into Chromium with Playwright:

```bash
npm install
npx playwright install chromium
npm test              # unit + browser tests
npm run test:unit     # Node-only, no browser needed
npm run test:browser  # real-browser scenarios (banners, toggles, false positives, cookie blocking)
```

Regenerate the icons (pure-stdlib PNG writer):

```bash
python3 tools/gen_icons.py
```

## Layout

```
manifest.json          MV3 manifest (no disk storage, no remote URLs)
src/labels.js          CMP selectors + label lists (EN/DE/FR/ES/IT/NL/EL), normalized
src/matcher.js         pure matching helpers (reject/save/settings/necessary/optional/legitimate-interest)
src/content.js         banner scanner + auto-clicker + per-site prompt (shadow-DOM aware)
src/background.js      service worker: session-only cookie-block rules, in-memory prompt state
src/popup.*            toolbar popup (page status, reject-now, per-site session block)
icons/                 generated toolbar icons
tools/gen_icons.py     icon generator
test/                  Node unit tests + Playwright end-to-end tests (test/browser.test.js)
```
