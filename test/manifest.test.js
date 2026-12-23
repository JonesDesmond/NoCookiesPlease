"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

assert.strictEqual(manifest.manifest_version, 3);
assert.ok(manifest.name && manifest.version && manifest.description);

// Privacy: no analytics/tracking permissions. "storage" is allowed only for
// memory-only storage.session (checked in the source scan below).
assert.ok(Array.isArray(manifest.permissions), "permissions must be an array");
for (const p of manifest.permissions) {
  assert.ok(!["history", "bookmarks", "tabs", "webNavigation", "webRequest", "webRequestBlocking", "cookies", "browsingData"].includes(p), "forbidden permission: " + p);
}
assert.ok(!manifest.content_security_policy || !/remote/i.test(JSON.stringify(manifest.content_security_policy)), "no remote CSP");

// Content script coverage: every page, every frame, as early as possible.
assert.strictEqual(manifest.content_scripts.length, 1);
const cs = manifest.content_scripts[0];
assert.deepStrictEqual(cs.matches, ["<all_urls>"]);
assert.strictEqual(cs.run_at, "document_start");
assert.strictEqual(cs.all_frames, true);
assert.strictEqual(cs.match_about_blank, true);

// Firefox only runs background.scripts; Chromium only runs background.service_worker.
assert.ok(manifest.background.service_worker, "background.service_worker (Chromium) is required");
assert.deepStrictEqual(manifest.background.scripts, [manifest.background.service_worker], "background.scripts (Firefox) must load the same file");

// Mozilla requires new add-ons to declare data collection; ours collects none.
assert.deepStrictEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, { required: ["none"] });

// Every referenced file must exist.
const referenced = [...cs.js, manifest.background.service_worker, ...manifest.background.scripts, manifest.action.default_popup, ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)];
for (const f of referenced) {
  assert.ok(fs.existsSync(path.join(root, f)), "missing file referenced by manifest: " + f);
}

// No remote resources anywhere in the manifest.
const manifestStr = JSON.stringify(manifest);
assert.ok(!/https?:\/\//.test(manifestStr), "manifest must not reference remote URLs");

// Popup resources exist.
const popupDir = path.join(root, "src");
assert.ok(fs.existsSync(path.join(popupDir, "popup.css")));

// Source files must not perform network calls, load code, or use storage.
// (Static check; test/browser.test.js also asserts no requests at runtime.)
const FORBIDDEN = [
  [/\bfetch\s*\(/, "fetch()"],
  [/XMLHttpRequest/, "XHR"],
  [/\bsendBeacon\b/, "navigator.sendBeacon"],
  [/\bWebSocket\b/, "WebSocket"],
  [/\bEventSource\b/, "EventSource"],
  [/\bRTCPeerConnection\b/, "WebRTC"],
  [/\bnew\s+Image\b/, "image beacons"],
  [/\bimportScripts\b/, "importScripts"],
  [/\bimport\s*\(/, "dynamic import()"],
  [/\beval\s*\(|\bnew\s+Function\b/, "eval / new Function"],
  [/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/, "HTML injection sinks"],
  [/\.(src|href|action)\s*=(?!=)/, "URL assignments"],
  [/connectNative|sendNativeMessage/, "native messaging"],
  [/\b(chrome|browser)\.storage\.(local|sync|managed)\b|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bcaches\.open\b/, "disk-backed storage"],
  [/https?:\/\//, "remote URLs"],
];
const srcFiles = fs.readdirSync(path.join(root, "src")).filter((f) => /\.(js|html)$/.test(f)).map((f) => "src/" + f);
for (const f of srcFiles) {
  const raw = fs.readFileSync(path.join(root, f), "utf8");
  const src = raw.replace(/(^|[^:])\/\/[^\n]*/g, "$1").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [re, what] of FORBIDDEN) assert.ok(!re.test(src), f + " must not use " + what);
  // Only the background script may touch extension storage, and only storage.session.
  const storageUses = src.match(/\b(?:chrome|browser)\.storage(?:\.\w+)?/g) || [];
  if (f !== "src/background.js") assert.deepStrictEqual(storageUses, [], f + " must not use extension storage");
  for (const u of storageUses) assert.ok(/\.storage(\.session)?$/.test(u), f + " uses " + u + "; only storage.session is allowed");
}

console.log("manifest.test.js: all assertions passed");
