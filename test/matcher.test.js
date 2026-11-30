"use strict";

const assert = require("assert");
const L = require("../src/labels.js");
const M = require("../src/matcher.js");

// --- normalization ---
assert.strictEqual(M.normalizeText("Intérêt légitime!"), "interet legitime");
assert.strictEqual(M.normalizeText("Έννομο συμφέρον"), "εννομο συμφερον");
assert.strictEqual(M.normalizeText("  Cookie-Einstellungen  "), "cookie einstellungen");
assert.strictEqual(M.normalizeText(""), "");
assert.strictEqual(M.normalizeText(null), "");

// --- reject-all buttons in all 7 languages ---
const rejectLabels = [
  "Reject all", "Decline all cookies", "Only necessary cookies", "Refuse",
  "Alle ablehnen", "Nur notwendige Cookies",
  "Tout refuser", "Uniquement les nécessaires", "Je refuse",
  "Rechazar todo", "Solo cookies necesarias",
  "Rifiuta tutti", "Solo necessari",
  "Alles weigeren", "Alleen strikt noodzakelijk",
  "Απόρριψη όλων", "Μόνο τα απαραίτητα",
];
for (const label of rejectLabels) {
  assert.ok(M.isRejectAll(label), "should be reject-all: " + label);
}

// --- must NOT be treated as reject-all ---
const nonReject = [
  "Accept all", "Allow all cookies", "Agree", "OK", "Save preferences", "Manage options",
  "Learn more", "Preferences",
  // Ordinary app buttons that merely contain a reject-ish word.
  "Decline invitation", "Deny access request", "Reject pull request", "Refuse delivery",
  "No thanks, I don't want to save money", "Reject all and accept terms",
];
for (const label of nonReject) {
  assert.ok(!M.isRejectAll(label), "should NOT be reject-all: " + label);
}

// --- ordinary app buttons must not match save/settings either ---
const appButtons = [
  "Confirm order", "Confirm purchase", "Confirm and pay", "Apply now", "Apply coupon",
  "Save 20%", "Save draft", "Select plan", "Manage subscription", "Options for this item",
];
for (const label of appButtons) {
  assert.ok(!M.isSave(label), "should NOT be save: " + label);
  assert.ok(!M.isSettings(label), "should NOT be settings: " + label);
  assert.ok(!M.isRejectAll(label), "should NOT be reject: " + label);
}

// --- reject phrases with filler words still match ---
for (const label of ["Reject all cookies", "Reject All & Close", "Alle Cookies ablehnen", "Refuser et fermer", "Continue without accepting"]) {
  assert.ok(M.isRejectAll(label), "should be reject-all: " + label);
}

// --- consent-granting labels are recognized (and vetoed for clicks) ---
for (const label of ["Accept all", "Accept all cookies", "Alle akzeptieren", "Tout accepter", "I agree"]) {
  assert.ok(M.isAccept(label), "should be accept: " + label);
}
assert.ok(!M.isAccept("Accept only necessary cookies"));
const btn = (aria, text) => ({ tagName: "BUTTON", getAttribute: (n) => (n === "aria-label" ? aria : null), textContent: text });
assert.ok(M.buttonMatches(btn(null, "Reject all"), L.REJECT_ALL));
assert.ok(!M.buttonMatches(btn("Accept all cookies", "Reject"), L.REJECT_ALL), "accept aria-label must veto");
assert.ok(M.buttonMatches(btn(null, "Accept only necessary"), L.REJECT_ALL), "explicit entry is not vetoed");
assert.ok(M.buttonMatches(btn(null, "Accept selection"), L.SAVE), "explicit save entry is not vetoed");

// --- legitimate interest in all 7 languages ---
const liLabels = [
  "Legitimate interest",
  "Berechtigtes Interesse",
  "Intérêt légitime",
  "Interés legítimo",
  "Interesse legittimo",
  "Gerechtvaardigd belang",
  "Έννομο συμφέρον",
];
for (const label of liLabels) {
  assert.ok(M.isLegitimateInterest(label), "should be LI: " + label);
}
assert.ok(!M.isLegitimateInterest("Necessary cookies"));
assert.ok(!M.isLegitimateInterest("Marketing"));

// --- necessary vs optional categories ---
assert.ok(M.isNecessary("Strictly necessary"));
assert.ok(M.isNecessary("Nur erforderliche Cookies"));
assert.ok(M.isNecessary("Cookies nécessaires"));
assert.ok(M.isNecessary("Solo necesarias"));
assert.ok(M.isNecessary("Necessari"));
assert.ok(M.isNecessary("Noodzakelijke cookies"));
assert.ok(M.isNecessary("Απαραίτητα cookies"));

assert.ok(M.isOptionalCategory("Marketing"));
assert.ok(M.isOptionalCategory("Analytics & statistics"));
assert.ok(M.isOptionalCategory("Publicité"));
assert.ok(M.isOptionalCategory("Personalización"));
assert.ok(M.isOptionalCategory("Statistiche"));
assert.ok(M.isOptionalCategory("Personalisatie"));
assert.ok(M.isOptionalCategory("Διαφήμιση"));

assert.ok(!M.isNecessary("Marketing"));
assert.ok(!M.isOptionalCategory("Strictly necessary"));

// --- save / settings ---
assert.ok(M.isSave("Save my choices"));
assert.ok(M.isSave("Speichern"));
assert.ok(M.isSave("Enregistrer mes choix"));
assert.ok(M.isSave("Guardar"));
assert.ok(M.isSave("Salva"));
assert.ok(M.isSave("Opslaan"));
assert.ok(M.isSave("Αποθήκευση"));
assert.ok(!M.isSave("Accept all"));

assert.ok(M.isSettings("Manage preferences"));
assert.ok(M.isSettings("Einstellungen"));
assert.ok(M.isSettings("Gérer les cookies"));
assert.ok(M.isSettings("Configurar"));
assert.ok(M.isSettings("Gestisci"));
assert.ok(M.isSettings("Beheren"));
assert.ok(M.isSettings("Ρυθμίσεις"));

// --- banner keywords ---
assert.ok(M.isBannerText("We use cookies to improve your experience"));
assert.ok(M.isBannerText("Wir verwenden Cookies"));
assert.ok(M.isBannerText("Nous utilisons des cookies"));
assert.ok(M.isBannerText("Χρησιμοποιούμε cookies"));
assert.ok(!M.isBannerText("Latest news today"));
assert.ok(!M.isBannerText("By placing your order you agree to our Privacy Notice"), "privacy alone is not a banner");

// --- toggle state heuristics ---
assert.strictEqual(M.toggleIsOn({ tagName: "INPUT", type: "checkbox", checked: true }), true);
assert.strictEqual(M.toggleIsOn({ tagName: "INPUT", type: "checkbox", checked: false }), false);
const sw = { tagName: "DIV", getAttribute: (n) => (n === "aria-checked" ? "true" : null), className: "" };
assert.strictEqual(M.toggleIsOn(sw), true);
const swOff = { tagName: "DIV", getAttribute: (n) => (n === "aria-checked" ? "false" : null), className: "" };
assert.strictEqual(M.toggleIsOn(swOff), false);
const pressed = { tagName: "BUTTON", getAttribute: (n) => (n === "aria-pressed" ? "true" : null), className: "" };
assert.strictEqual(M.toggleIsOn(pressed), true);
const clsOn = { tagName: "DIV", getAttribute: () => null, className: "toggle switch-on" };
assert.strictEqual(M.toggleIsOn(clsOn), true);
assert.strictEqual(M.toggleIsOn(null), false);

// --- buttonLabels: each source checked separately ---
const fakeBtn = {
  tagName: "BUTTON",
  getAttribute: (n) => (n === "aria-label" ? "Reject all cookies" : null),
  textContent: "Reject all cookies",
};
assert.deepStrictEqual(M.buttonLabels(fakeBtn), ["Reject all cookies", "Reject all cookies"]);
assert.ok(M.buttonMatches(fakeBtn, L.REJECT_ALL));

// --- label table sanity: every pattern list is non-empty and normalized ---
for (const key of ["REJECT_ALL", "SETTINGS", "SAVE", "FILLER", "ACCEPT", "COOKIE_WORDS", "NECESSARY", "OPTIONAL", "LEGITIMATE_INTEREST", "BANNER_KEYWORDS", "SPECIFIC_REJECT", "CMP_ROOTS"]) {
  assert.ok(Array.isArray(L[key]) && L[key].length > 0, key + " must be a non-empty array");
  for (const p of L[key]) {
    if (key === "SPECIFIC_REJECT" || key === "CMP_ROOTS") continue; // CSS selectors are not normalized text
    assert.strictEqual(p, L.normalize(p), key + " pattern not normalized: " + p);
  }
}

// --- additional languages ---
for (const label of [
  "Odrzuć wszystkie", "Rejeitar tudo", "Recusar", "Avvisa alla", "Afvis alle", "Avvis alle",
  "Hylkää kaikki", "Odmítnout vše", "Respinge tot", "Összes elutasítása", "Tylko niezbędne",
]) {
  assert.ok(M.isRejectAll(label), "should be reject-all: " + label);
}
for (const label of ["Akceptuj wszystkie", "Aceitar tudo", "Godkänn alla", "Hyväksy kaikki", "Přijmout vše", "Elfogadom"]) {
  assert.ok(M.isAccept(label), "should be accept: " + label);
  assert.ok(!M.isRejectAll(label), "accept is not reject: " + label);
}
for (const label of ["Godkänn endast nödvändiga", "Hyväksy vain välttämättömät", "Aceitar apenas necessários"]) {
  assert.ok(M.buttonMatches(btn(null, label), L.REJECT_ALL), "'accept only necessary' rejects: " + label);
}
for (const label of ["Prawnie uzasadniony interes", "Interesse legítimo", "Berättigat intresse", "Oikeutettu etu", "Oprávněný zájem", "Jogos érdek"]) {
  assert.ok(M.isLegitimateInterest(label), "should be LI: " + label);
}
// Banners that never say "cookie" in English.
for (const text of ["Vi använder kakor", "Vi bruker informasjonskapsler", "Käytämme evästeitä", "Używamy ciasteczek", "Ez a weboldal sütiket használ"]) {
  assert.ok(M.isCookieText(text), "cookie wording: " + text);
}
assert.ok(!M.isCookieText("Latest news today"));

// --- known settings-openers must never be in the reject list ---
assert.ok(!L.SPECIFIC_REJECT.includes("#onetrust-pc-btn-handler"), "OneTrust 'Cookie Settings' is not a reject button");

// --- no filler word may itself grant consent ---
for (const w of L.FILLER) assert.ok(!L.ACCEPT.includes(w), "filler word grants consent: " + w);

console.log("matcher.test.js: all assertions passed");
