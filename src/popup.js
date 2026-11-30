"use strict";

/* global chrome */

const siteEl = document.getElementById("site");
const statusEl = document.getElementById("status");
const noteEl = document.getElementById("note");
const rejectBtn = document.getElementById("rejectNow");
const blockBtn = document.getElementById("toggleBlock");
const grantBtn = document.getElementById("grantAccess");
const pickBtn = document.getElementById("pickBanner");
const resetBtn = document.getElementById("resetSite");
const ALL_SITES = { origins: ["<all_urls>"] };

const pageMetricsEl = document.getElementById("pageMetrics");
const sessionMetricsEl = document.getElementById("sessionMetrics");

let currentTab = null;
let currentHost = "";

function sendToBackground(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        void chrome.runtime.lastError;
        resolve(res || {});
      });
    } catch (e) {
      resolve({});
    }
  });
}

function queryTopFrame(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { type: "ncp:frame-status" }, { frameId: 0 }, (res) => {
        void chrome.runtime.lastError;
        resolve(res || null);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

const METRIC_ROWS = [
  ["rejected", "Cookie banners rejected"],
  ["li", "Legitimate-interest toggles switched off"],
  ["optional", "Other optional purposes switched off"],
  ["hidden", "Banners hidden"],
];

function renderCounts(el, counts, extraRows) {
  el.textContent = "";
  const rows = METRIC_ROWS.map(([k, label]) => [label, (counts && counts[k]) || 0]).concat(extraRows || []);
  for (const [label, value] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = String(value);
    if (!value) dd.className = "zero";
    el.append(dt, dd);
  }
}

async function renderMetrics() {
  const m = await sendToBackground({ type: "ncp:metrics", tabId: currentTab ? currentTab.id : undefined });
  renderCounts(pageMetricsEl, m.page);
  renderCounts(sessionMetricsEl, m.session, [["Sites with cookies blocked", m.blockedSites || 0]]);
}

async function refresh() {
  renderMetrics();
  if (!currentTab || !currentHost) {
    statusEl.textContent = "Not active on this page (browser-internal page?).";
    for (const b of [rejectBtn, blockBtn, pickBtn]) b.disabled = true;
    return;
  }
  const bg = await sendToBackground({ type: "ncp:status", host: currentHost });
  const frame = await queryTopFrame(currentTab.id);

  if (!frame) {
    statusEl.textContent = "Not active on this page (browser-internal page?).";
  } else {
    const parts = [];
    if (frame.rejected) parts.push("cookie banner rejected");
    else if (frame.handled) parts.push("reject clicked, banner still visible");
    else if (frame.bannerFound) parts.push("banner detected, no reject-all found");
    else parts.push("no cookie banner detected");
    if (frame.promptVisible) parts.push("asking you on the page");
    if (bg.blocked) parts.push("cookies blocked for this site (session)");
    statusEl.textContent = parts.join(" · ");
  }

  resetBtn.hidden = !(bg.hidden || bg.picks);
  pickBtn.disabled = !frame;

  if (bg.blocked) {
    blockBtn.textContent = "Unblock cookies on this site";
    blockBtn.classList.add("blocking");
  } else {
    blockBtn.textContent = "Block cookies on this site (until browser closes)";
    blockBtn.classList.remove("blocking");
  }

  if (bg.ok === false && bg.error) {
    noteEl.textContent = "Cannot block cookies here: " + bg.error + ".";
  } else if (bg.supported === false) {
    noteEl.textContent = "This browser cannot strip cookie headers; only banner rejection/hiding is available.";
  } else {
    noteEl.textContent = "";
  }
}

// Firefox lets users revoke host access; without it nothing runs on pages.
async function checkAccess() {
  try {
    if (!chrome.permissions || !chrome.permissions.contains) return;
    grantBtn.hidden = await chrome.permissions.contains(ALL_SITES);
  } catch (e) {}
}

grantBtn.addEventListener("click", async () => {
  try {
    if (await chrome.permissions.request(ALL_SITES)) {
      grantBtn.hidden = true;
      noteEl.textContent = "Access granted. Reload the page to apply.";
    }
  } catch (e) {}
});

async function init() {
  checkAccess();
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tabs && tabs[0];
  } catch (e) {
    currentTab = null;
  }
  if (!currentTab || !currentTab.url) {
    renderMetrics();
    siteEl.textContent = "(unknown page)";
    statusEl.textContent = "Cannot inspect this tab.";
    return;
  }
  try {
    const u = new URL(currentTab.url);
    currentHost = u.protocol === "http:" || u.protocol === "https:" ? u.hostname : "";
  } catch (e) {
    currentHost = "";
  }
  siteEl.textContent = currentHost || currentTab.url;
  await refresh();
}

rejectBtn.addEventListener("click", async () => {
  if (!currentTab) return;
  try {
    chrome.tabs.sendMessage(currentTab.id, { type: "ncp:force-run" }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {}
  statusEl.textContent = "Re-scanning page…";
  setTimeout(refresh, 900);
});

blockBtn.addEventListener("click", async () => {
  if (!currentHost) return;
  const bg = await sendToBackground({ type: "ncp:status", host: currentHost });
  const res = bg.blocked
    ? await sendToBackground({ type: "ncp:unblock", host: currentHost })
    : await sendToBackground({ type: "ncp:block", host: currentHost, tabId: currentTab && currentTab.id });
  if (res && res.ok === false) {
    noteEl.textContent = "Cookie-header blocking failed here: " + (res.error || "not supported in this browser") + ". Banner hiding still works.";
  }
  await refresh();
});

// For banners the extension does not recognize: the page shows a picker,
// the user clicks the banner, and it is hidden on this site for the session.
pickBtn.addEventListener("click", () => {
  if (!currentTab) return;
  try {
    chrome.tabs.sendMessage(currentTab.id, { type: "ncp:pick" }, { frameId: 0 }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {}
  window.close();
});

resetBtn.addEventListener("click", async () => {
  if (!currentHost) return;
  await sendToBackground({ type: "ncp:resetSite", host: currentHost });
  noteEl.textContent = "Banners on this site will show again after a reload.";
  await refresh();
});

init();
