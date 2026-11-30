"use strict";

// NoCookiesPlease background script (service worker in Chromium, event page
// in Firefox).
// Privacy contract: this script never performs network requests and never
// writes to disk. Cookie blocks live in session-scoped declarativeNetRequest
// rules. Everything else lives in chrome.storage.session, which browsers keep
// in memory only: the "denied" counters (numbers and tab ids) and per-site
// choices (sites you were asked about or chose to hide banners on, consent
// iframe origins seen there, and banners you picked to hide). All of it is
// wiped when the browser closes.
//
// Trust model: content scripts run inside arbitrary web pages and are treated
// as untrusted. They can only act on the site of the tab they run in (taken
// from the browser's sender info, never from the message). Blocking or
// unblocking an arbitrary site is only accepted from the extension's own
// popup page.

const MAX_BLOCKED_HOSTS = 1000; // 2 rules per host; DNR allows 5000 session rules
const MAX_SITE_HOSTS = 5000;
const MAX_FRAMES_PER_HOST = 10;
const MAX_PICKS_PER_HOST = 20;
const MAX_SELECTOR_LENGTH = 300;

const dnr =
  typeof chrome !== "undefined" && chrome.declarativeNetRequest
    ? chrome.declarativeNetRequest
    : null;

// Resource types accepted by both Chromium and Firefox.
const RESOURCE_TYPES = [
  "main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object",
  "xmlhttprequest", "ping", "csp_report", "media", "websocket", "other",
];

const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function validHost(h) {
  return typeof h === "string" && HOST_RE.test(h) ? h : null;
}

function hostFromUrl(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return validHost(url.hostname);
  } catch (e) {
    return null;
  }
}

function dnrSupported() {
  return !!(dnr && dnr.updateSessionRules && dnr.getSessionRules);
}

// Strip cookies in both directions:
//  - requests TO the site (and its subdomains), whoever initiated them;
//  - requests the site's pages make to anyone (third-party trackers).
function blockRules(host, firstId) {
  const action = {
    type: "modifyHeaders",
    requestHeaders: [{ header: "cookie", operation: "remove" }],
    responseHeaders: [
      { header: "set-cookie", operation: "remove" },
      { header: "set-cookie2", operation: "remove" },
    ],
  };
  return [
    { id: firstId, priority: 1, action, condition: { requestDomains: [host], resourceTypes: RESOURCE_TYPES } },
    { id: firstId + 1, priority: 1, action, condition: { initiatorDomains: [host], resourceTypes: RESOURCE_TYPES } },
  ];
}

function ruleHost(r) {
  const c = r.condition || {};
  return (c.requestDomains && c.requestDomains[0]) || (c.initiatorDomains && c.initiatorDomains[0]) || null;
}

// All DNR changes go through one queue so concurrent block/unblock calls
// cannot allocate the same ids or leave a stray rule behind. The session
// rules themselves are the single source of truth (they survive service
// worker restarts; in-memory maps do not).
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

async function rulesForHost(host) {
  const rules = await dnr.getSessionRules();
  return { rules, mine: rules.filter((r) => ruleHost(r) === host) };
}

async function isBlocked(host) {
  if (!host || !dnrSupported()) return false;
  try {
    return (await rulesForHost(host)).mine.length > 0;
  } catch (e) {
    return false;
  }
}

function addBlock(host) {
  if (!dnrSupported()) return Promise.resolve({ ok: false, supported: false });
  return serial(async () => {
    try {
      const { rules, mine } = await rulesForHost(host);
      if (mine.length) return { ok: true, supported: true };
      const hosts = new Set(rules.map(ruleHost).filter(Boolean));
      if (hosts.size >= MAX_BLOCKED_HOSTS) return { ok: false, supported: true, error: "too many blocked sites" };
      const firstId = rules.reduce((m, r) => Math.max(m, r.id), 0) + 1;
      await dnr.updateSessionRules({ addRules: blockRules(host, firstId) });
      return { ok: true, supported: true };
    } catch (e) {
      return { ok: false, supported: false, error: String(e && e.message ? e.message : e) };
    }
  });
}

function removeBlock(host) {
  if (!dnrSupported()) return Promise.resolve({ ok: false, supported: false });
  return serial(async () => {
    try {
      const { mine } = await rulesForHost(host);
      if (mine.length) await dnr.updateSessionRules({ removeRuleIds: mine.map((r) => r.id) });
      return { ok: true, supported: true };
    } catch (e) {
      return { ok: false, supported: true, error: String(e && e.message ? e.message : e) };
    }
  });
}

// ---------- metrics ----------
// Counts of what the extension actually did, per tab (current page) and for
// the whole browser session. Kept in storage.session so they survive the
// background script being stopped while idle.

const METRIC_KINDS = ["rejected", "li", "optional", "hidden"];
const MAX_METRIC_STEP = 100; // per message; real pages report a handful
const METRICS_KEY = "ncpMetrics";

const sessionStore =
  typeof chrome !== "undefined" && chrome.storage && chrome.storage.session ? chrome.storage.session : null;
const memoryStore = {}; // fallback when storage.session is unavailable

try {
  if (sessionStore && sessionStore.setAccessLevel) {
    sessionStore.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
  }
} catch (e) {}

function emptyCounts() {
  const c = {};
  for (const k of METRIC_KINDS) c[k] = 0;
  return c;
}

async function loadKey(key, fallback) {
  if (!sessionStore) return memoryStore[key] || fallback();
  try {
    const got = await sessionStore.get(key);
    return got[key] || fallback();
  } catch (e) {
    return fallback();
  }
}

async function saveKey(key, value) {
  if (!sessionStore) {
    memoryStore[key] = value;
    return;
  }
  try {
    await sessionStore.set({ [key]: value });
  } catch (e) {}
}

// One queue for all session-state read-modify-writes: updates are atomic and
// reads never see a stale value.
let sessionQueue = Promise.resolve();
function updateKey(key, fallback, fn) {
  const run = sessionQueue.then(async () => {
    const v = await loadKey(key, fallback);
    const res = fn(v);
    await saveKey(key, v);
    return res;
  });
  sessionQueue = run.catch(() => {});
  return run;
}
function readKey(key, fallback) {
  return sessionQueue.then(() => loadKey(key, fallback));
}

const emptyMetrics = () => ({ session: emptyCounts(), tabs: {} });
const updateMetrics = (fn) => updateKey(METRICS_KEY, emptyMetrics, fn);
const readMetrics = () => readKey(METRICS_KEY, emptyMetrics);

// ---------- per-site session state ----------

const SITES_KEY = "ncpSites";
const emptySites = () => ({ prompted: {}, hidden: {}, frames: {}, picks: {} });
const updateSites = (fn) => updateKey(SITES_KEY, emptySites, fn);
const readSites = () => readKey(SITES_KEY, emptySites);

function capHosts(map) {
  if (Object.keys(map).length >= MAX_SITE_HOSTS) for (const k of Object.keys(map)) delete map[k];
}

function markPrompted(sites, host) {
  capHosts(sites.prompted);
  sites.prompted[host] = 1;
}

// Origin of a frame, from browser-provided sender info (http/https only).
function frameOrigin(url) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch (e) {
    return null;
  }
}

function validSelector(sel) {
  return (
    typeof sel === "string" &&
    sel.length > 0 &&
    sel.length <= MAX_SELECTOR_LENGTH &&
    !/[{}<>\n\r]/.test(sel) &&
    !/^\s*(html|body|:root)\s*$/i.test(sel)
  );
}

function sanitizeCounts(raw) {
  const out = emptyCounts();
  if (!raw || typeof raw !== "object") return out;
  for (const k of METRIC_KINDS) {
    const v = raw[k];
    if (Number.isInteger(v) && v > 0) out[k] = Math.min(v, MAX_METRIC_STEP);
  }
  return out;
}

const pageTotal = (c) => METRIC_KINDS.reduce((n, k) => n + (c[k] || 0), 0);

function setBadge(tabId, counts) {
  try {
    const n = counts ? pageTotal(counts) : 0;
    chrome.action.setBadgeText({ tabId, text: n ? String(Math.min(n, 999)) : "" });
    if (n) chrome.action.setBadgeBackgroundColor({ tabId, color: "#7a2e2e" });
  } catch (e) {}
}

function recordMetrics(tabId, counts) {
  return updateMetrics((m) => {
    const tab = (m.tabs[tabId] = m.tabs[tabId] || emptyCounts());
    for (const k of METRIC_KINDS) {
      tab[k] += counts[k];
      m.session[k] += counts[k];
    }
    return tab;
  }).then((tab) => setBadge(tabId, tab));
}

function resetTabMetrics(tabId) {
  setBadge(tabId, null);
  return updateMetrics((m) => {
    delete m.tabs[tabId];
  });
}

async function blockedSiteCount() {
  if (!dnrSupported()) return 0;
  try {
    return new Set((await dnr.getSessionRules()).map(ruleHost).filter(Boolean)).size;
  } catch (e) {
    return 0;
  }
}

try {
  chrome.tabs.onRemoved.addListener((tabId) => {
    updateMetrics((m) => {
      delete m.tabs[tabId];
    });
  });
} catch (e) {}

// Tell every frame of the tab to hide banners. frameOrigins lets the top
// page also hide the iframes that hold consent dialogs.
function hideInTab(tabId, frameOrigins) {
  try {
    chrome.tabs.sendMessage(tabId, { type: "ncp:hide-banner", frameOrigins: frameOrigins || [] }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {}
}

function showPromptInTab(tabId) {
  try {
    chrome.tabs.sendMessage(tabId, { type: "ncp:show-prompt" }, { frameId: 0 }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {}
}

function isExtensionPage(sender) {
  const base = chrome.runtime.getURL("");
  return typeof sender.url === "string" && sender.url.startsWith(base);
}

// Site of the tab a content script runs in, from browser-provided sender
// info. Sub-frames report the top-level site (that is what a user blocks).
function senderTopHost(sender) {
  if (!sender.tab) return null;
  return hostFromUrl(sender.frameId === 0 ? sender.url : sender.tab.url);
}

// Atomic "may I ask the user on this site?" + "I am asking now".
async function claimPrompt(host) {
  const claimed = await updateSites((s) => {
    if (s.prompted[host]) return false;
    markPrompted(s, host);
    return true;
  });
  return claimed && !(await isBlocked(host));
}

const POPUP_HANDLERS = {
  async "ncp:status"(msg) {
    const host = validHost(msg.host);
    if (!host) return { ok: false, error: "invalid host", supported: dnrSupported() };
    const sites = await readSites();
    return {
      blocked: await isBlocked(host),
      prompted: !!sites.prompted[host],
      hidden: !!sites.hidden[host],
      picks: (sites.picks[host] || []).length,
      supported: dnrSupported(),
    };
  },
  async "ncp:block"(msg) {
    const host = validHost(msg.host);
    if (!host) return { ok: false, supported: dnrSupported(), error: "invalid host" };
    const res = await addBlock(host);
    if (res.ok && Number.isInteger(msg.tabId)) hideInTab(msg.tabId, (await readSites()).frames[host]);
    return res;
  },
  // "Stop hiding banners on this site": forget hide choices and picked banners.
  async "ncp:resetSite"(msg) {
    const host = validHost(msg.host);
    if (!host) return { ok: false, error: "invalid host" };
    await updateSites((s) => {
      delete s.hidden[host];
      delete s.picks[host];
      delete s.prompted[host];
    });
    return { ok: true };
  },
  async "ncp:unblock"(msg) {
    const host = validHost(msg.host);
    if (!host) return { ok: false, supported: dnrSupported(), error: "invalid host" };
    return removeBlock(host);
  },
  async "ncp:metrics"(msg) {
    const m = await readMetrics();
    const page = Number.isInteger(msg.tabId) && m.tabs[msg.tabId] ? m.tabs[msg.tabId] : emptyCounts();
    return { page, session: m.session, blockedSites: await blockedSiteCount() };
  },
};

const CONTENT_HANDLERS = {
  async "ncp:status"(msg, sender) {
    // Sent once when a page starts loading; the top frame's starts a new page.
    const top = sender.frameId === 0;
    if (top) await resetTabMetrics(sender.tab.id);
    const host = senderTopHost(sender);
    const sites = host ? await readSites() : emptySites();
    return {
      blocked: await isBlocked(host),
      hidden: !!(host && sites.hidden[host]),
      frameOrigins: top && host ? sites.frames[host] || [] : [],
      picks: top && host ? sites.picks[host] || [] : [],
      supported: dnrSupported(),
    };
  },
  // A frame reports what it verifiably denied (any frame: consent dialogs
  // often live in iframes). Counted against the sender's own tab only.
  async "ncp:metric"(msg, sender) {
    const counts = sanitizeCounts(msg.counts);
    if (!pageTotal(counts)) return { ok: false };
    await recordMetrics(sender.tab.id, counts);
    return { ok: true };
  },
  // Atomically "may I ask the user on this site?" + "I am asking now".
  async "ncp:claimPrompt"(msg, sender) {
    const host = sender.frameId === 0 ? senderTopHost(sender) : null;
    if (!host) return { prompt: false };
    return { prompt: await claimPrompt(host) };
  },
  // A sub-frame (consent iframe) found a banner it cannot resolve. The top
  // page cannot see inside it, so the background asks the top frame to show
  // the card, and remembers the iframe's origin so "hide" can remove it.
  async "ncp:frameBanner"(msg, sender) {
    const host = sender.frameId !== 0 ? senderTopHost(sender) : null;
    const origin = frameOrigin(sender.url);
    if (!host || !origin) return { ok: false };
    await updateSites((s) => {
      const list = s.frames[host] || [];
      if (list.includes(origin)) return;
      if (!(host in s.frames)) capHosts(s.frames);
      s.frames[host] = list.concat(origin).slice(-MAX_FRAMES_PER_HOST);
    });
    if (await claimPrompt(host)) showPromptInTab(sender.tab.id);
    return { ok: true };
  },
  async "ncp:decision"(msg, sender) {
    const host = sender.frameId === 0 ? senderTopHost(sender) : null;
    if (!host || !["hide", "block", "leave"].includes(msg.action)) return { ok: false };
    const sites = await updateSites((s) => {
      markPrompted(s, host);
      if (msg.action === "hide") {
        capHosts(s.hidden);
        s.hidden[host] = 1;
      }
      return s;
    });
    const frames = sites.frames[host] || [];
    if (msg.action === "block") {
      const res = await addBlock(host);
      if (res.ok) hideInTab(sender.tab.id, frames);
      return res;
    }
    if (msg.action === "hide") hideInTab(sender.tab.id, frames);
    return { ok: true };
  },
  // The user picked a banner with "Hide a banner" (top frame only); hide the
  // same element on this site for the rest of the session.
  async "ncp:rememberHide"(msg, sender) {
    const host = sender.frameId === 0 ? senderTopHost(sender) : null;
    if (!host || !validSelector(msg.selector)) return { ok: false };
    await updateSites((s) => {
      const list = s.picks[host] || [];
      if (list.includes(msg.selector)) return;
      if (!(host in s.picks)) capHosts(s.picks);
      s.picks[host] = list.concat(msg.selector).slice(-MAX_PICKS_PER_HOST);
    });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return false;
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const table = isExtensionPage(sender) ? POPUP_HANDLERS : sender.tab ? CONTENT_HANDLERS : null;
  const handler = table && Object.prototype.hasOwnProperty.call(table, msg.type) ? table[msg.type] : null;
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then(sendResponse, (e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
  return true;
});

if (typeof module !== "undefined" && module.exports) {
  module.exports = { validHost, hostFromUrl, blockRules, validSelector, RESOURCE_TYPES, METRIC_KINDS };
}
