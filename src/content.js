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
  const MUTATION_THROTTLE_MS = 400;
  const MAX_LATE_RESTARTS = 5; // re-scans triggered by banners appearing later
  const MIN_FRAME_PROMPT_SIZE = [250, 150]; // ignore tiny iframes (ads, widgets)
  const BACKDROP_ATTR = /backdrop|overlay|dimmer|modal-bg|mask|shade|scrim|dark-filter/i;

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
    bannerSeenAt: 0, // when an unresolved banner was first seen
    lateRestarts: 0,
    frameOrigins: new Set(), // origins of iframes that showed a consent banner on this site
    picks: [], // selectors of banners the user picked to hide on this site
  };

  const ownHosts = new WeakSet(); // our own prompt/picker elements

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

  const isCookieText = (t) => M.isCookieText(t);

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
      if (!M.mightBeConsentButton(b) || !isConsentButton(b)) continue;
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
  function hideEl(el) {
    if (hiddenBanners.has(el) || ownHosts.has(el)) return false;
    try {
      el.style.setProperty("display", "none", "important");
      hiddenBanners.add(el);
      return true;
    } catch (e) {
      return false;
    }
  }

  function hideBanners(banners) {
    let n = 0;
    for (const banner of banners) if (hideEl(banner)) n++;
    if (n) {
      reportMetric({ hidden: n });
      restorePage();
    }
  }

  // ---------- after hiding: give the page back ----------
  // Banners often lock scrolling (overflow:hidden or position:fixed on
  // html/body), dim the page with a separate backdrop, or make the content
  // inert. Only done in the top page, and only after we hid something.

  function isBackdrop(el) {
    if (ownHosts.has(el) || hiddenBanners.has(el)) return false;
    const label = (el.id || "") + " " + (typeof el.className === "string" ? el.className : "");
    if (!BACKDROP_ATTR.test(label)) return false;
    if ((el.textContent || "").trim().length > 3) return false;
    if (el.querySelector("a, button, input, select, textarea, iframe, video, canvas, img, svg")) return false;
    try {
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed" || cs.display === "none") return false;
      const r = el.getBoundingClientRect();
      return r.width >= window.innerWidth * 0.9 && r.height >= window.innerHeight * 0.9;
    } catch (e) {
      return false;
    }
  }

  function restorePage() {
    if (!IS_TOP || !document.documentElement) return;
    const de = document.documentElement;
    const body = document.body;
    const tall = Math.max(de.scrollHeight, body ? body.scrollHeight : 0) > window.innerHeight + 40;
    for (const el of [de, body]) {
      if (!el) continue;
      let cs;
      try {
        cs = getComputedStyle(el);
      } catch (e) {
        continue;
      }
      if (tall && (cs.overflowY === "hidden" || cs.overflowY === "clip")) {
        el.style.setProperty("overflow-y", "auto", "important");
      }
      if (el === body && tall && cs.position === "fixed") {
        const top = parseInt(body.style.top, 10) || 0;
        body.style.setProperty("position", "static", "important");
        body.style.setProperty("top", "auto", "important");
        if (top < 0) window.scrollTo(0, -top);
      }
    }
    if (body) {
      for (const c of body.children) if (c.hasAttribute("inert") && !ownHosts.has(c)) c.removeAttribute("inert");
    }
    for (const el of [...(body ? body.children : []), ...de.children]) if (isBackdrop(el)) hideEl(el);
  }

  // Consent dialogs in iframes: the frame hides its own content, the top page
  // hides the iframe (and its overlay container) so no empty box remains.
  function hideBannerFrames() {
    if (!IS_TOP || !state.frameOrigins.size) return;
    let n = 0;
    for (const f of deepQueryAll("iframe")) {
      let origin;
      try {
        origin = new URL(f.src, location.href).origin;
      } catch (e) {
        continue;
      }
      if (!state.frameOrigins.has(origin)) continue;
      if (hideEl(overlayAncestorOf(f) || f)) n++;
    }
    if (n) restorePage();
  }

  // Outermost overlay-like container around el that holds little else.
  function overlayAncestorOf(el) {
    let best = null;
    let node = el;
    for (let i = 0; i < 6 && node; i++) {
      node = parentAcross(node);
      if (!node || node === document.body || node === document.documentElement) break;
      if ((node.textContent || "").trim().length > 200) break;
      if (isOverlayLike(node)) best = node;
    }
    return best;
  }

  // Banners the user picked with "Hide a banner", remembered for this site.
  function applyPicks() {
    if (!IS_TOP || !state.picks.length) return;
    let n = 0;
    for (const sel of state.picks) {
      let els;
      try {
        els = document.querySelectorAll(sel);
      } catch (e) {
        continue;
      }
      for (const el of els) {
        if (el === document.body || el === document.documentElement) continue;
        if (hideEl(el)) n++;
      }
    }
    if (n) {
      reportMetric({ hidden: n });
      restorePage();
    }
  }

  // ---------- hide mode ----------

  function enterHideMode() {
    state.hideMode = true;
    hideBanners(findBanners(new Map()));
    hideBannerFrames();
    applyPicks();
    ensureObserver();
  }

  // ---------- watching the page after load ----------
  // One throttled observer: keeps hide mode and picked banners applied, and
  // restarts scanning when a banner shows up after the initial scan window.

  let observer = null;
  let flushTimer = 0;
  const mutated = new Set();

  function looksLikeNewBanner(node) {
    if (!node.isConnected || node === document.body || node === document.documentElement || ownHosts.has(node)) return false;
    try {
      if (node.matches(CMP_ROOT_SEL)) return true;
    } catch (e) {}
    const raw = node.textContent || "";
    if (!raw || raw.length > BANNER_TEXT_MAX * 2) return false;
    return isCookieText(raw) || (M.isBannerText(raw) && (isOverlayLike(node) || hasCookieishAttrs(node)));
  }

  function flushMutations() {
    flushTimer = 0;
    const nodes = Array.from(mutated);
    mutated.clear();
    try {
      if (state.hideMode) {
        hideBanners(findBanners(new Map()));
        hideBannerFrames();
      }
      applyPicks();
      if (
        !state.hideMode &&
        !state.rejected &&
        !loopTimer &&
        state.lateRestarts < MAX_LATE_RESTARTS &&
        nodes.some(looksLikeNewBanner)
      ) {
        state.lateRestarts++;
        startLoop(SCAN_WINDOW_MS);
      }
    } catch (e) {}
  }

  function ensureObserver() {
    if (observer || !document.documentElement) return;
    try {
      observer = new MutationObserver((records) => {
        for (const r of records) {
          if (mutated.size >= 200) break;
          if (r.target && r.target.nodeType === 1) mutated.add(r.target);
          if (r.type === "childList") for (const n of r.addedNodes) if (n.nodeType === 1) mutated.add(n);
        }
        if (!flushTimer) flushTimer = setTimeout(flushMutations, MUTATION_THROTTLE_MS);
      });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "open", "aria-hidden"],
      });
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

  // Ask the user once a banner has stayed unresolved for PROMPT_DELAY_MS.
  // Sub-frames (consent iframes) cannot show the card themselves: they ask
  // the background to show it in the top page.
  function maybePrompt(banners) {
    if (!banners.length || state.promptAsked || state.pending || !state.bannerSeenAt) return;
    if (Date.now() - state.bannerSeenAt <= PROMPT_DELAY_MS) return;
    if (IS_TOP) {
      state.promptAsked = true;
      sendMsg({ type: "ncp:claimPrompt" }, (res) => {
        if (res && res.prompt) showPrompt();
      });
    } else if (window.innerWidth >= MIN_FRAME_PROMPT_SIZE[0] && window.innerHeight >= MIN_FRAME_PROMPT_SIZE[1]) {
      state.promptAsked = true;
      sendMsg({ type: "ncp:frameBanner" });
    }
  }

  function showPrompt() {
    if (state.promptVisible || !document.documentElement) return;
    state.promptVisible = true;

    const hostEl = document.createElement("div");
    hostEl.id = "ncp-" + Math.random().toString(36).slice(2, 10);
    ownHosts.add(hostEl);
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
      ". What should happen? (applies to this site until the browser closes; nothing is saved to disk)";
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

  // ---------- "Hide a banner" picker (started from the popup) ----------
  // For banners the extension does not recognize: the user points at it and
  // clicks. Only trusted (real) input is accepted, and page handlers do not
  // see the clicks while picking.

  // Stable-ish CSS path for re-hiding the same banner on later page loads.
  function selectorFor(el) {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      if (n === document.body) {
        parts.unshift("body");
        break;
      }
      if (n.id && /^[A-Za-z][\w-]*$/.test(n.id) && !/\d{4,}/.test(n.id)) {
        try {
          if (document.querySelectorAll("#" + CSS.escape(n.id)).length === 1) {
            parts.unshift("#" + CSS.escape(n.id));
            break;
          }
        } catch (e) {}
      }
      let i = 1;
      for (let sib = n.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.tagName === n.tagName) i++;
      parts.unshift(n.tagName.toLowerCase() + ":nth-of-type(" + i + ")");
    }
    const sel = parts.join(" > ");
    return sel && sel !== "body" && sel.length <= 300 ? sel : null;
  }

  function hidePicked(el) {
    if (!el || el === document.body || el === document.documentElement) return;
    if (!hideEl(el)) return;
    reportMetric({ hidden: 1 });
    restorePage();
    const sel = selectorFor(el);
    if (sel && !state.picks.includes(sel)) {
      state.picks.push(sel);
      sendMsg({ type: "ncp:rememberHide", selector: sel });
    }
  }

  let picker = null;
  function startPicker() {
    if (picker || !IS_TOP || !document.documentElement) return;
    const hostEl = document.createElement("div");
    hostEl.id = "ncp-" + Math.random().toString(36).slice(2, 10);
    hostEl.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none";
    ownHosts.add(hostEl);
    document.documentElement.appendChild(hostEl);
    const root = hostEl.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = [
      ".box{position:fixed;pointer-events:none;border:2px solid #e0533d;background:rgba(224,83,61,.18);",
      "border-radius:3px;display:none;box-sizing:border-box}",
      ".bar{position:fixed;top:12px;left:50%;transform:translateX(-50%);max-width:calc(100vw - 32px);",
      "background:#1e1f24;color:#f1f1f1;font:13px/1.4 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;",
      "padding:8px 12px;border-radius:8px;border:1px solid #3a3d46;box-shadow:0 6px 20px rgba(0,0,0,.4)}",
    ].join("");
    const box = document.createElement("div");
    box.className = "box";
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.textContent = "Click the cookie banner to hide it · ↑ ↓ resize selection · Esc to cancel";
    root.append(style, box, bar);

    let chain = [];
    let idx = 0;
    const current = () => chain[idx] || null;
    const draw = () => {
      const el = current();
      if (!el) {
        box.style.display = "none";
        return;
      }
      const r = el.getBoundingClientRect();
      Object.assign(box.style, {
        display: "block",
        left: r.left + "px",
        top: r.top + "px",
        width: r.width + "px",
        height: r.height + "px",
      });
    };
    const aim = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      chain = [];
      for (let n = hit; n && n !== document.body && n !== document.documentElement; n = parentAcross(n)) {
        if (ownHosts.has(n)) {
          chain = [];
          break;
        }
        chain.push(n);
      }
      // Start at the closest overlay-like container (usually the banner itself).
      idx = Math.max(0, chain.findIndex((n) => isOverlayLike(n)));
      draw();
    };

    const swallow = (e) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const onMove = (e) => {
      if (e.isTrusted) aim(e.clientX, e.clientY);
    };
    const onClick = (e) => {
      if (!e.isTrusted) return;
      swallow(e);
      aim(e.clientX, e.clientY);
      const el = current();
      stop();
      hidePicked(el);
    };
    const onKey = (e) => {
      if (!e.isTrusted) return;
      if (e.key === "Escape") {
        swallow(e);
        stop();
      } else if (e.key === "ArrowUp" && chain.length) {
        swallow(e);
        idx = Math.min(idx + 1, chain.length - 1);
        draw();
      } else if (e.key === "ArrowDown" && chain.length) {
        swallow(e);
        idx = Math.max(idx - 1, 0);
        draw();
      }
    };
    const blocked = ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend", "contextmenu", "dblclick"];
    const timeout = setTimeout(() => stop(), 60000);
    function stop() {
      clearTimeout(timeout);
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", draw, true);
      for (const t of blocked) window.removeEventListener(t, swallow, true);
      try {
        hostEl.remove();
      } catch (e) {}
      picker = null;
    }
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", draw, true);
    for (const t of blocked) window.addEventListener(t, swallow, true);
    picker = { stop };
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
    if (banners.length && !state.bannerSeenAt) state.bannerSeenAt = Date.now();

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
        for (const o of Array.isArray(msg.frameOrigins) ? msg.frameOrigins : []) {
          if (typeof o === "string") state.frameOrigins.add(o);
        }
        enterHideMode();
      } else if (msg.type === "ncp:show-prompt") {
        if (IS_TOP) {
          state.promptAsked = true;
          showPrompt();
        }
      } else if (msg.type === "ncp:pick") {
        if (IS_TOP) startPicker();
        sendResponse({ ok: IS_TOP });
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
      if (!res) return;
      for (const o of Array.isArray(res.frameOrigins) ? res.frameOrigins : []) {
        if (typeof o === "string") state.frameOrigins.add(o);
      }
      if (Array.isArray(res.picks)) state.picks = res.picks.filter((x) => typeof x === "string").slice(0, 20);
      if (res.blocked || res.hidden) enterHideMode();
      else applyPicks();
    });
    startLoop(SCAN_WINDOW_MS);
    ensureObserver();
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
