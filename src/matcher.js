(function (global) {
  "use strict";

  const L =
    (typeof window !== "undefined" && window.NCPLabels) ||
    (typeof module !== "undefined" && module.exports ? require("./labels.js") : null);

  const FILLER = new Set(L.FILLER);
  const MAX_BUTTON_LABEL = 60; // normalized chars; longer "buttons" are not consent buttons
  const MAX_CONTEXT_PIECE = 80; // longer sibling text is a description, not a heading
  const TOGGLE_SEL = "input[type='checkbox'], [role='switch'], [role='checkbox'], [aria-pressed]";

  function normalizeText(s) {
    return L.normalize(s);
  }

  function containsWords(t, p) {
    return (" " + t + " ").includes(" " + p + " ");
  }

  // ---------- button labels: whole-label matching ----------

  function isExact(text, phrases) {
    const t = normalizeText(text);
    return !!t && phrases.includes(t);
  }

  // True when the label is a phrase from the list, optionally surrounded by
  // filler words only. "Reject all cookies" matches "reject all"; "Confirm
  // order" does not match "confirm" because "order" is not filler.
  function matchesButtonLabel(text, phrases) {
    const t = normalizeText(text);
    if (!t || t.length > MAX_BUTTON_LABEL) return false;
    if (phrases.includes(t)) return true;
    const padded = " " + t + " ";
    for (const p of phrases) {
      const idx = padded.indexOf(" " + p + " ");
      if (idx < 0) continue;
      const rest = (padded.slice(0, idx) + " " + padded.slice(idx + p.length + 2)).trim();
      if (!rest || rest.split(" ").every((w) => FILLER.has(w))) return true;
    }
    return false;
  }

  const isRejectAll = (text) => matchesButtonLabel(text, L.REJECT_ALL);
  const isSettings = (text) => matchesButtonLabel(text, L.SETTINGS);
  const isSave = (text) => matchesButtonLabel(text, L.SAVE);
  const isAccept = (text) => matchesButtonLabel(text, L.ACCEPT);

  function attr(el, name) {
    try {
      return (el.getAttribute && el.getAttribute(name)) || "";
    } catch (e) {
      return "";
    }
  }

  function labelledByText(el) {
    const ids = attr(el, "aria-labelledby");
    if (!ids) return "";
    const root = el.getRootNode ? el.getRootNode() : null;
    const out = [];
    for (const id of ids.split(/\s+/)) {
      try {
        const ref = root && root.getElementById ? root.getElementById(id) : null;
        if (ref) out.push(ref.textContent || "");
      } catch (e) {}
    }
    return out.join(" ");
  }

  // Every candidate label of a button, checked separately (never concatenated).
  // textContent is used instead of innerText to avoid forcing layout.
  function buttonLabels(el) {
    if (!el) return [];
    const out = [attr(el, "aria-label"), labelledByText(el), attr(el, "title")];
    try {
      if (el.tagName === "INPUT") out.push(el.value || attr(el, "value"));
      else out.push(el.textContent || "");
    } catch (e) {}
    return out.map((s) => String(s).trim()).filter(Boolean);
  }

  // A button matches a list when one of its labels matches and none of its
  // labels grants consent (unless that label is an explicit entry of the list,
  // e.g. "Accept only necessary" in REJECT_ALL or "Accept selection" in SAVE).
  function buttonMatches(el, phrases) {
    const labels = buttonLabels(el);
    if (!labels.some((l) => matchesButtonLabel(l, phrases))) return false;
    for (const l of labels) {
      if (isAccept(l) && !isExact(l, phrases)) return false;
    }
    return true;
  }

  function isConsentGranting(el) {
    return buttonLabels(el).some(isAccept);
  }

  // ---------- toggle categories ----------

  function matchesCategory(text, phrases) {
    const t = normalizeText(text);
    if (!t) return false;
    const padded = " " + t;
    for (const p of phrases) {
      if (padded.includes(" " + p)) return true;
    }
    return false;
  }

  const isNecessary = (text) => matchesCategory(text, L.NECESSARY);
  const isOptionalCategory = (text) => matchesCategory(text, L.OPTIONAL);
  const isLegitimateInterest = (text) => matchesCategory(text, L.LEGITIMATE_INTEREST);
  const isBannerText = (text) => matchesCategory(text, L.BANNER_KEYWORDS);

  function classifyText(text) {
    if (!text || !normalizeText(text)) return null;
    if (isLegitimateInterest(text)) return "li";
    if (isNecessary(text)) return "necessary";
    if (isOptionalCategory(text)) return "optional";
    return null;
  }

  function ownToggleLabel(el) {
    const parts = [attr(el, "aria-label"), labelledByText(el), attr(el, "title")];
    try {
      if (el.labels) for (const lab of el.labels) parts.push(lab.textContent || "");
    } catch (e) {}
    try {
      const lab = el.closest && el.closest("label");
      if (lab) parts.push(lab.textContent || "");
    } catch (e) {}
    if (el.tagName !== "INPUT") {
      try {
        parts.push(el.textContent || "");
      } catch (e) {}
    }
    return parts.join(" ");
  }

  function isButtonishEl(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "BUTTON" || tag === "A") return true;
    if (tag === "INPUT") {
      const t = (el.type || attr(el, "type")).toLowerCase();
      return t === "submit" || t === "button";
    }
    return attr(el, "role") === "button";
  }

  function holdsOtherToggles(node, el) {
    try {
      for (const t of node.querySelectorAll(TOGGLE_SEL)) if (t !== el) return true;
    } catch (e) {}
    return false;
  }

  // Short, non-button text next to the toggle, closest level first. Stops at
  // the first container that holds other toggles: from there on, the text
  // belongs to the neighbouring rows (e.g. "Strictly necessary"), not to us.
  function contextLevels(el) {
    const levels = [];
    let node = el.parentElement;
    for (let i = 0; i < 3 && node; i++) {
      if (holdsOtherToggles(node, el)) break;
      const parts = [];
      try {
        for (const n of node.childNodes || []) {
          if (n === el) continue;
          if (n.nodeType === 3) parts.push(n.nodeValue || "");
          else if (n.nodeType === 1 && !isButtonishEl(n)) {
            const t = (n.textContent || "").trim();
            if (t && t.length <= MAX_CONTEXT_PIECE) parts.push(t);
          }
        }
      } catch (e) {}
      levels.push(parts.join(" "));
      node = node.parentElement;
    }
    return levels;
  }

  // "li" | "necessary" | "optional" | null (unlabeled)
  function classifyToggle(el) {
    const own = classifyText(ownToggleLabel(el));
    if (own) return own;
    for (const t of contextLevels(el)) {
      const c = classifyText(t);
      if (c) return c;
    }
    return null;
  }

  // Best-effort "on" detection for switches / checkboxes / toggle buttons.
  function toggleIsOn(el) {
    if (!el) return false;
    try {
      if (el.tagName === "INPUT") {
        const type = (el.type || attr(el, "type")).toLowerCase();
        if (type === "checkbox") return !!el.checked;
        return false;
      }
      const ac = el.getAttribute("aria-checked");
      if (ac !== null && ac !== undefined) return ac === "true";
      const ap = el.getAttribute("aria-pressed");
      if (ap !== null && ap !== undefined) return ap === "true";
      const cls = typeof el.className === "string" ? el.className.toLowerCase() : "";
      return /\b(on|active|checked|enabled|selected)\b/.test(cls);
    } catch (e) {
      return false;
    }
  }

  function toggleIsDisabled(el) {
    try {
      return !!el.disabled || attr(el, "aria-disabled") === "true" || attr(el, "aria-readonly") === "true";
    } catch (e) {
      return false;
    }
  }

  const api = {
    TOGGLE_SEL,
    normalizeText,
    matchesButtonLabel,
    isRejectAll,
    isSettings,
    isSave,
    isAccept,
    buttonLabels,
    buttonMatches,
    isConsentGranting,
    isNecessary,
    isOptionalCategory,
    isLegitimateInterest,
    isBannerText,
    classifyToggle,
    toggleIsOn,
    toggleIsDisabled,
    isButtonishEl,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.NCPMatcher = api;
})(typeof window !== "undefined" ? window : globalThis);
