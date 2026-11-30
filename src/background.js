"use strict";

// NoCookiesPlease background script (service worker in Chromium, event page
// in Firefox).
// Privacy contract: this script never performs network requests and never
// touches chrome.storage. Prompt state lives in memory; cookie blocks live in
// session-scoped declarativeNetRequest rules. Both are wiped when the browser
// closes.
//
// Trust model: content scripts run inside arbitrary web pages and are treated
// as untrusted. They can only act on the site of the tab they run in (taken
// from the browser's sender info, never from the message). Blocking or
// unblocking an arbitrary site is only accepted from the extension's own
// popup page.

const MAX_BLOCKED_HOSTS = 1000; // 2 rules per host; DNR allows 5000 session rules
const MAX_PROMPTED_HOSTS = 5000;

const promptedHosts = new Set();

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

function hideInTab(tabId) {
  try {
    chrome.tabs.sendMessage(tabId, { type: "ncp:hide-banner" }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {}
}

function markPrompted(host) {
  if (promptedHosts.size >= MAX_PROMPTED_HOSTS) promptedHosts.clear();
  promptedHosts.add(host);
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

const POPUP_HANDLERS = {
  async "ncp:status"(msg) {
    const host = validHost(msg.host);
    if (!host) return { ok: false, error: "invalid host", supported: dnrSupported() };
    return { blocked: await isBlocked(host), prompted: promptedHosts.has(host), supported: dnrSupported() };
  },
  async "ncp:block"(msg) {
    const host = validHost(msg.host);
    if (!host) return { ok: false, supported: dnrSupported(), error: "invalid host" };
    const res = await addBlock(host);
    if (res.ok && Number.isInteger(msg.tabId)) hideInTab(msg.tabId);
    return res;
  },
  async "ncp:unblock"(msg) {
    const host = validHost(msg.host);
    if (!host) return { ok: false, supported: dnrSupported(), error: "invalid host" };
    return removeBlock(host);
  },
};

const CONTENT_HANDLERS = {
  async "ncp:status"(msg, sender) {
    const host = senderTopHost(sender);
    return { blocked: await isBlocked(host), supported: dnrSupported() };
  },
  // Atomically "may I ask the user on this site?" + "I am asking now".
  async "ncp:claimPrompt"(msg, sender) {
    const host = sender.frameId === 0 ? senderTopHost(sender) : null;
    if (!host || promptedHosts.has(host)) return { prompt: false };
    markPrompted(host); // before any await, so concurrent claims cannot both win
    return { prompt: !(await isBlocked(host)) };
  },
  async "ncp:decision"(msg, sender) {
    const host = sender.frameId === 0 ? senderTopHost(sender) : null;
    if (!host || !["hide", "block", "leave"].includes(msg.action)) return { ok: false };
    markPrompted(host);
    if (msg.action === "block") {
      const res = await addBlock(host);
      if (res.ok) hideInTab(sender.tab.id);
      return res;
    }
    if (msg.action === "hide") hideInTab(sender.tab.id);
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
  module.exports = { validHost, hostFromUrl, blockRules, RESOURCE_TYPES };
}
