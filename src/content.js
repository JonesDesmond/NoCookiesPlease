(function () {
  "use strict";

  if (window.__ncpContentLoaded) return;
  window.__ncpContentLoaded = true;

  const L = window.NCPLabels;
  const M = window.NCPMatcher;

  const IS_TOP = window.top === window;
  const HOST = location.hostname;

  const BTN_SEL = "button, [role='button'], a, input[type='submit'], input[type='button']";
  const TOGGLE_SEL = M.TOGGLE_SEL;
  const CMP_ROOT_SEL = L.CMP_ROOTS.join(", ");
  const SPECIFIC_REJECT_SEL = L.SPECIFIC_REJECT.join(", ");
  const COOKIEISH_ATTR = /cookie|consent|gdpr|\bcmp\b/i;

  const SCAN_TICK_MS = 400;
  const SCAN_WINDOW_MS = 25000;
  const PROMPT_DELAY_MS = 6000;
  const ANCESTOR_DEPTH = 12;
  const BANNER_TEXT_MAX = 6000;
  const MAX_CLICKS_PER_ELEMENT = 2;
  const MAX_CLICKS_PER_PAGE = 15;
  const RECLICK_GAP_MS = 1500;
  const VERIFY_WINDOW_MS = 3000;
  const SETTINGS_ATTEMPTS = 2;
  const MUTATION_THROTTLE_MS = 250;

  const state = {
    handled: false, // a reject/save click was made
    rejected: false, // ...and the banner went away afterwards (verified)
    bannerFound: false,
    promptVisible: false,
    promptAsked: false,
    hideMode: false,
    startedAt: 0,
    clicks: 0,
    settingsClicks: 0,
    pending: null, // { el, banner, at } awaiting verification
  };

  let clickLog = new WeakMap(); // element -> { n, at }
  const switchedByUs = new WeakSet(); // toggles this script switched off

  // ---------- DOM helpers (shadow-DOM aware) ----------

  function parentAcross(node) {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode ? node.getRootNode() : null;
    return root && root.host ? root.host : null;
  }

  function deepQueryAll(selector, root) {
    const out = [];
    let budget = 20000;
    const stack = [root || document];
    while (stack.length && budget > 0) {
      const node = stack.pop();
      try {
        if (node !== document && node.nodeType === 1 && node.matches(selector)) out.push(node);
      } catch (e) {}
      try {
        for (const el of node.querySelectorAll(selector)) {
          budget--;
          out.push(el);
        }
      } catch (e) {
        continue;
      }
      let all;
      try {
        all = node.querySelectorAll("*");
      } catch (e) {
        continue;
      }
      for (const el of all) {
        if (--budget <= 0) break;
        if (el.shadowRoot) stack.push(el.shadowRoot);
      }
    }
    return out;
  }

  function visible(el) {
    try {
      if (!el.isConnected) return false;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return false;
      if (typeof el.checkVisibility === "function") {
        return el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function attr(el, name) {
    try {
      return el.getAttribute(name) || "";
    } catch (e) {
      return "";
    }
  }

  // ---------- click safety ----------

  function navigatesAway(a) {
    const href = a.getAttribute("href");
    if (href === null) return false;
    const h = href.trim();
    if (h === "" || h.startsWith("#") || /^javascript:/i.test(h)) return false;
    try {
      const u = new URL(h, location.href);
      return !(u.origin === location.origin && u.pathname === location.pathname && u.search === location.search);
    } catch (e) {
      return true;
    }
  }

  function inSensitiveForm(el) {
    try {
      const form = el.form || (el.closest && el.closest("form"));
      return !!(form && form.querySelector("input[type='password'], [autocomplete^='cc-']"));
    } catch (e) {
      return false;
    }
  }

  function underClickCaps(el) {
    if (state.clicks >= MAX_CLICKS_PER_PAGE) return false;
    const log = clickLog.get(el);
    return !(log && (log.n >= MAX_CLICKS_PER_ELEMENT || Date.now() - log.at < RECLICK_GAP_MS));
  }

  function canClickButton(el) {
    if (!el || !el.isConnected || !M.isButtonishEl(el)) return false;
    if (el.disabled || attr(el, "aria-disabled") === "true") return false;
    if (!underClickCaps(el)) return false;
    if (el.tagName === "A" && navigatesAway(el)) return false;
    if (inSensitiveForm(el)) return false;
    return visible(el);
  }

  // Exactly ONE click. el.click() already dispatches a click event; firing a
  // second synthetic event would flip checkboxes back and double-submit forms.
  function clickOnce(el) {
    const log = clickLog.get(el) || { n: 0, at: 0 };
    log.n++;
    log.at = Date.now();
    clickLog.set(el, log);
    state.clicks++;
    try {
      if (typeof el.click === "function") el.click();
      else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    } catch (e) {}
  }

  // ---------- banner discovery ----------

  function isCookieText(t) {
    return M.isLegitimateInterest(t) || (" " + M.normalizeText(t)).includes(" cookie");
  }

  function isOverlayLike(el) {
    if (el.tagName === "DIALOG") return true;
    const role = attr(el, "role");
    if (role === "dialog" || role === "alertdialog") return true;
    if (attr(el, "aria-modal") === "true") return true;
    try {
      if (el.matches(CMP_ROOT_SEL)) return true;
    } catch (e) {}
    try {
      const pos = getComputedStyle(el).position;
      return pos === "fixed" || pos === "sticky";
    } catch (e) {
      return false;
    }
  }

  function hasCookieishAttrs(el) {
    const cls = typeof el.className === "string" ? el.className : "";
    return COOKIEISH_ATTR.test(el.id || "") || COOKIEISH_ATTR.test(cls) || COOKIEISH_ATTR.test(attr(el, "aria-label"));
  }

  // A container counts as a consent banner when it is overlay-like (dialog,
  // fixed/sticky, known CMP root) and mentions consent/cookies, or when its
  // id/class/aria-label say "cookie/consent" and its text mentions cookies.
  // Plain page sections (footers, checkout forms, settings pages) never count.
  function verifiedContainer(el, cache) {
    if (cache.has(el)) return cache.get(el);
    let ok = false;
    const overlay = isOverlayLike(el);
    if (overlay || hasCookieishAttrs(el)) {
      const raw = el.textContent || "";
      if (raw.length <= BANNER_TEXT_MAX * 2) {
        const t = M.normalizeText(raw);
        if (t.length <= BANNER_TEXT_MAX) ok = isCookieText(t) || (overlay && M.isBannerText(t));
      }
    }
    cache.set(el, ok);
    return ok;
  }

  function frameBodyIsBanner(cache) {
    // Consent dialogs are often a whole (cross-origin) iframe; there the frame
    // body itself is the banner. Never applies to the top-level page.
    const body = document.body;
    if (IS_TOP || !body) return null;
    if (cache.has(body)) return cache.get(body) ? body : null;
    const raw = body.textContent || "";
    const ok = raw.length <= BANNER_TEXT_MAX * 2 && M.isBannerText(raw) && M.normalizeText(raw).length <= BANNER_TEXT_MAX;
    cache.set(body, ok);
    return ok ? body : null;
  }

  function containerFor(el, cache) {
    let node = el;
    for (let i = 0; i < ANCESTOR_DEPTH && node; i++) {
      node = parentAcross(node);
      if (!node || node.nodeType !== 1) break;
      if (node === document.body || node === document.documentElement) break;
      if (verifiedContainer(node, cache)) return node;
    }
    return frameBodyIsBanner(cache);
  }

  function isConsentButton(b) {
    return (
      M.buttonMatches(b, L.REJECT_ALL) ||
      M.buttonMatches(b, L.SAVE) ||
      M.buttonMatches(b, L.SETTINGS) ||
      M.isConsentGranting(b)
    );
  }

  function findBanners(cache) {
    const found = new Set();
    for (const r of deepQueryAll(CMP_ROOT_SEL)) found.add(r);
    for (const b of deepQueryAll(BTN_SEL)) {
      if (!M.isButtonishEl(b)) continue;
      if ((b.textContent || "").length > 200) continue;
      if (!isConsentButton(b)) continue;
      const c = containerFor(b, cache);
      if (c) found.add(c);
    }
    // Keep only banners currently showing a consent button (CMP wrappers stay
    // in the DOM after consent was given), and drop nested duplicates.
    const list = Array.from(found).filter((banner) =>
      deepQueryAll(BTN_SEL, banner).some((b) => M.isButtonishEl(b) && isConsentButton(b) && visible(b))
    );
    return list.filter((b) => !list.some((o) => o !== b && o.contains(b)));
  }

  // ---------- actions ----------

  // counts: what this action denies, reported only once it is verified.
  function markPending(el, banner, counts) {
    state.handled = true;
    state.pending = { el, banner, at: Date.now(), counts };
  }

  function reportMetric(counts) {
    sendMsg({ type: "ncp:metric", counts });
  }

  function tryRejectSpecific(cache) {
    for (const el of deepQueryAll(SPECIFIC_REJECT_SEL)) {
      if (M.isConsentGranting(el) && !M.buttonMatches(el, L.REJECT_ALL)) continue;
      if (!canClickButton(el)) continue;
      clickOnce(el);
      markPending(el, containerFor(el, cache) || el, { rejected: 1 });
      return true;
    }
    return false;
  }

  function tryRejectGeneric(banners) {
    for (const banner of banners) {
      for (const b of deepQueryAll(BTN_SEL, banner)) {
        if (!M.buttonMatches(b, L.REJECT_ALL) || !canClickButton(b)) continue;
        clickOnce(b);
        markPending(b, banner, { rejected: 1 });
        return true;
      }
    }
    return false;
  }

  // Switch off every non-necessary toggle (legitimate interest, optional
  // categories, unlabeled purposes) and report whether all of them are now
  // verified OFF.
  function switchOffToggles(banner) {
    let total = 0;
    let stillOn = 0;
    for (const t of deepQueryAll(TOGGLE_SEL, banner)) {
      if (M.toggleIsDisabled(t)) continue;
      if (M.classifyToggle(t) === "necessary") continue;
      total++;
      if (!M.toggleIsOn(t)) continue;
      if (underClickCaps(t)) {
        clickOnce(t);
        switchedByUs.add(t);
      }
      if (M.toggleIsOn(t)) stillOn++;
    }
    return { total, allOff: total > 0 && stillOn === 0 };
  }

  // What saving this banner denies: the toggles we switched off ourselves.
  function savedCounts(banner) {
    const counts = { rejected: 1, li: 0, optional: 0 };
    for (const t of deepQueryAll(TOGGLE_SEL, banner)) {
      if (!switchedByUs.has(t) || M.toggleIsOn(t)) continue;
      if (M.classifyToggle(t) === "li") counts.li++;
      else counts.optional++;
    }
    return counts;
  }

  function trySave(banner) {
    for (const b of deepQueryAll(BTN_SEL, banner)) {
      if (!M.buttonMatches(b, L.SAVE) || !canClickButton(b)) continue;
      const counts = savedCounts(banner);
      clickOnce(b);
      markPending(b, banner, counts);
      return true;
    }
    return false;
  }

  function tryOpenSettings(banners) {
    if (state.settingsClicks >= SETTINGS_ATTEMPTS) return false;
    for (const banner of banners) {
      for (const b of deepQueryAll(BTN_SEL, banner)) {
        if (!M.buttonMatches(b, L.SETTINGS) || !canClickButton(b)) continue;
        state.settingsClicks++;
        clickOnce(b);
        return true;
      }
    }
    return false;
  }

  // After a reject/save click, wait for the banner to disappear before
  // claiming success. Returns true while we are still waiting.
  function verifyPending() {
    const p = state.pending;
    if (!p) return false;
    if (!p.banner.isConnected || !visible(p.el)) {
      state.rejected = true;
      state.pending = null;
      reportMetric(p.counts);
      return true;
    }
    if (Date.now() - p.at < VERIFY_WINDOW_MS) return true;
    state.pending = null; // the click did not take (e.g. page not hydrated yet); allow retries
    return false;
  }

  const hiddenBanners = new WeakSet();
  function hideBanners(banners) {
    let n = 0;
    for (const banner of banners) {
      if (hiddenBanners.has(banner)) continue;
      try {
        banner.style.setProperty("display", "none", "important");
        hiddenBanners.add(banner);
        n++;
      } catch (e) {}
    }
    if (n) reportMetric({ hidden: n });
  }

  // ---------- hide mode ----------

  let observer = null;
  let mutationTimer = 0;
  function enterHideMode() {
    state.hideMode = true;
    hideBanners(findBanners(new Map()));
    if (observer || !document.documentElement) return;
    try {
      observer = new MutationObserver(() => {
        if (mutationTimer) return;
        mutationTimer = setTimeout(() => {
          mutationTimer = 0;
          try {
            hideBanners(findBanners(new Map()));
          } catch (e) {}
        }, MUTATION_THROTTLE_MS);
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  // ---------- per-site prompt (top frame only) ----------

  function sendMsg(msg, cb) {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        void chrome.runtime.lastError;
        if (cb) cb(res);
      });
    } catch (e) {
      if (cb) cb(undefined);
    }
  }

  function maybePrompt(banners) {
    if (!IS_TOP || state.promptAsked || !banners.length || state.pending) return;
    if (Date.now() - state.startedAt <= PROMPT_DELAY_MS) return;
    state.promptAsked = true;
    sendMsg({ type: "ncp:claimPrompt" }, (res) => {
      if (res && res.prompt) showPrompt();
    });
  }

  function showPrompt() {
    if (state.promptVisible || !document.documentElement) return;
    state.promptVisible = true;

    const hostEl = document.createElement("div");
    hostEl.id = "ncp-" + Math.random().toString(36).slice(2, 10);
    document.documentElement.appendChild(hostEl);
    // Closed: page scripts cannot reach into, restyle or press the card.
    const root = hostEl.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = [
      ":host{all:initial}",
      ".ncp-card{position:fixed;right:12px;bottom:12px;z-index:2147483647;max-width:320px;",
      "background:#1e1f24;color:#f1f1f1;font:13px/1.45 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;",
      "border:1px solid #3a3d46;border-radius:10px;padding:12px 14px;box-shadow:0 8px 28px rgba(0,0,0,.45);}",
      ".ncp-card h1{font-size:13px;margin:0 0 6px;font-weight:600;}",
      ".ncp-card p{margin:0 0 10px;color:#c9cbd1;}",
      ".ncp-card .ncp-row{display:flex;flex-wrap:wrap;gap:6px;}",
      ".ncp-card button{cursor:pointer;border:1px solid #4a4e59;background:#2b2d34;color:#f1f1f1;",
      "border-radius:6px;padding:6px 10px;font-size:12px;}",
      ".ncp-card button:hover{background:#383b44;}",
      ".ncp-card button.ncp-primary{background:#7a2e2e;border-color:#9c3a3a;}",
      ".ncp-card button.ncp-primary:hover{background:#8f3636;}",
      ".ncp-card .ncp-note{margin:8px 0 0;font-size:11px;color:#8b8e96;}",
    ].join("");
    root.appendChild(style);

    const card = document.createElement("div");
    card.className = "ncp-card";

    const h = document.createElement("h1");
    h.textContent = "NoCookiesPlease";
    card.appendChild(h);

    const p = document.createElement("p");
    p.textContent =
      "No “reject all” option was found on " + HOST +
      ". What should happen? (applies until the browser closes; nothing is saved)";
    card.appendChild(p);

    const row = document.createElement("div");
    row.className = "ncp-row";

    const mkBtn = (label, primary, action) => {
      const b = document.createElement("button");
      b.textContent = label;
      if (primary) b.className = "ncp-primary";
      b.addEventListener("click", (e) => {
        if (!e.isTrusted) return; // only a real user click decides
        sendMsg({ type: "ncp:decision", action });
        if (action !== "leave") enterHideMode();
        state.promptVisible = false;
        try {
          hostEl.remove();
        } catch (err) {}
      });
      return b;
    };

    row.appendChild(mkBtn("Hide banner", false, "hide"));
    row.appendChild(mkBtn("Hide + block cookies (this session)", true, "block"));
    row.appendChild(mkBtn("Leave banner", false, "leave"));
    card.appendChild(row);

    const note = document.createElement("div");
    note.className = "ncp-note";
    note.textContent = "Fully local — nothing is saved to disk or sent anywhere.";
    card.appendChild(note);

    root.appendChild(card);
  }

  // ---------- scan loop ----------

  function runScan() {
    if (state.hideMode) {
      hideBanners(findBanners(new Map()));
      return;
    }
    if (state.rejected) return;

    const cache = new Map();
    const banners = findBanners(cache);
    state.bannerFound = banners.length > 0;

    if (verifyPending()) return;
    if (tryRejectSpecific(cache)) return;
    if (!banners.length) return;
    if (tryRejectGeneric(banners)) return;

    let sawToggles = false;
    for (const banner of banners) {
      const s = switchOffToggles(banner);
      if (s.total) sawToggles = true;
      if (s.allOff && trySave(banner)) return;
    }
    if (!sawToggles && tryOpenSettings(banners)) return;

    maybePrompt(banners);
  }

  let loopUntil = 0;
  let loopTimer = 0;
  function startLoop(durationMs) {
    loopUntil = Math.max(loopUntil, Date.now() + durationMs);
    if (loopTimer) return;
    const tick = () => {
      loopTimer = 0;
      try {
        runScan();
      } catch (e) {}
      if (Date.now() < loopUntil && !state.rejected) loopTimer = setTimeout(tick, SCAN_TICK_MS);
    };
    tick();
  }

  // ---------- messaging ----------

  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg !== "object") return;
      if (sender && sender.id && sender.id !== chrome.runtime.id) return;
      if (msg.type === "ncp:hide-banner") {
        enterHideMode();
      } else if (msg.type === "ncp:force-run") {
        // Explicit user request from the popup: start over with fresh budgets.
        Object.assign(state, { handled: false, rejected: false, pending: null, clicks: 0, settingsClicks: 0 });
        clickLog = new WeakMap();
        startLoop(10000);
        sendResponse({ ok: true });
      } else if (msg.type === "ncp:frame-status") {
        sendResponse({
          host: HOST,
          isTop: IS_TOP,
          handled: state.handled,
          rejected: state.rejected,
          bannerFound: state.bannerFound,
          promptVisible: state.promptVisible,
          hideMode: state.hideMode,
        });
      }
    });
  } catch (e) {}

  // ---------- init ----------

  function init() {
    state.startedAt = Date.now();
    sendMsg({ type: "ncp:status" }, (res) => {
      if (res && res.blocked) enterHideMode();
    });
    startLoop(SCAN_WINDOW_MS);
    window.addEventListener("load", () =>
      setTimeout(() => {
        try {
          runScan();
        } catch (e) {}
      }, 300)
    );
  }

  if (document.documentElement) init();
  else document.addEventListener("DOMContentLoaded", init);
})();
