(function (global) {
  "use strict";

  function normalize(s) {
    if (!s) return "";
    return String(s)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  }

  // Raw, human-readable label lists. They are normalized (lowercased,
  // diacritics stripped, punctuation removed) at load time, so e.g.
  // "Intérêt légitime" is matched as "interet legitime".
  // Languages: English, German, French, Spanish, Italian, Dutch, Greek.
  //
  // Button lists (REJECT_ALL, SETTINGS, SAVE) are matched against the WHOLE
  // button label: the label must equal a phrase, or be a phrase plus only
  // FILLER words ("Reject all cookies" = "reject all" + "cookies"). This is
  // what keeps "Confirm order" or "Decline invitation" from matching.
  const RAW = {
    // Buttons that reject every optional cookie outright.
    REJECT_ALL: [
      // EN
      "reject all", "reject optional", "reject non-essential", "reject nonessential",
      "reject additional", "refuse all", "refuse cookies", "decline all", "decline optional",
      "decline cookies", "deny all", "deny optional", "only necessary", "necessary only",
      "only essential", "essential only", "only required", "accept only necessary",
      "accept only essential", "allow only necessary", "allow only essential",
      "use necessary cookies only", "continue without accepting", "do not accept",
      "disagree", "i disagree", "no thanks", "reject", "refuse", "decline", "deny",
      // DE
      "alle ablehnen", "ablehnen", "verweigern", "alle verweigern", "nur notwendige",
      "nur erforderliche", "nur essenzielle", "nur funktionale", "nur technisch notwendige",
      "optionale ablehnen", "weiter ohne einwilligung", "ohne einwilligung fortfahren",
      // FR
      "tout refuser", "refuser tout", "tout rejeter", "rejeter tout", "je refuse", "refuser",
      "uniquement les nécessaires", "uniquement nécessaires", "uniquement les cookies nécessaires",
      "refuser les cookies optionnels", "refuser tous les cookies", "continuer sans accepter",
      // ES
      "rechazar todo", "rechazar todas", "rechazar", "denegar todo", "denegar todas",
      "solo necesarias", "solo esenciales", "solo cookies necesarias", "rechazar cookies opcionales",
      "continuar sin aceptar",
      // IT
      "rifiuta tutti", "rifiuta tutto", "rifiuta", "solo necessari", "solo essenziali",
      "rifiuta i cookie non necessari", "rifiuta tutti i cookie non necessari",
      "continua senza accettare",
      // NL
      "alles weigeren", "weigeren", "alle cookies weigeren", "alleen strikt noodzakelijk",
      "alleen noodzakelijke", "alleen essentiële", "alleen functionele",
      // EL
      "απόρριψη όλων", "απόρριψη", "απόρριψη όλων των cookies", "μόνο τα απαραίτητα",
      "μόνο τα αναγκαία", "άρνηση όλων",
    ],

    // Buttons that open the preferences / categories panel.
    SETTINGS: [
      // EN
      "manage options", "manage preferences", "manage choices", "cookie settings",
      "cookie preferences", "manage settings", "manage cookies", "preferences", "settings",
      "customize", "customise", "manage", "options", "more options", "personalize",
      "choose cookies", "let me choose", "show purposes",
      // DE
      "einstellungen", "verwalten", "optionen", "anpassen", "einstellungen verwalten",
      "cookie einstellungen", "auswählen", "individuelle einstellungen",
      // FR
      "gérer", "paramètres", "parametres", "options", "personnaliser", "choisir",
      "gérer les cookies", "gérer mes choix", "paramétrer",
      // ES
      "configurar", "ajustes", "opciones", "personalizar", "elegir", "gestionar",
      "elegir cookies", "configuración",
      // IT
      "gestisci", "impostazioni", "opzioni", "personalizza", "scegli", "gestisci cookie",
      "gestisci preferenze",
      // NL
      "beheren", "instellingen", "opties", "aanpassen", "kiezen", "cookies beheren",
      "voorkeuren",
      // EL
      "διαχείριση", "ρυθμίσεις", "επιλογές", "προσαρμογή", "διαχείριση cookies",
    ],

    // Buttons that persist the current selection (after toggles were switched off).
    SAVE: [
      // EN
      "save", "save preferences", "save my preferences", "save my choices", "save choices",
      "save settings", "save and exit", "confirm", "confirm my choices", "confirm choices",
      "confirm selection", "confirm my selection", "apply", "accept selection",
      "accept my selection", "allow selection", "use selection",
      // DE
      "speichern", "auswahl speichern", "einstellungen speichern", "bestätigen", "anwenden",
      "übernehmen", "auswahl bestätigen", "auswahl erlauben", "auswahl akzeptieren",
      // FR
      "enregistrer", "confirmer", "valider", "appliquer", "enregistrer mes choix",
      "confirmer mes choix", "valider mes choix", "accepter la sélection",
      // ES
      "guardar", "confirmar", "aplicar", "guardar cambios", "guardar preferencias",
      "aceptar selección", "confirmar mis preferencias",
      // IT
      "salva", "conferma", "applica", "salva preferenze", "salva le mie scelte",
      "conferma scelte", "accetta selezionati",
      // NL
      "opslaan", "bevestigen", "toepassen", "mijn keuzes opslaan", "keuze opslaan",
      "selectie accepteren", "voorkeuren opslaan",
      // EL
      "αποθήκευση", "επιβεβαίωση", "εφαρμογή", "αποθήκευση επιλογών",
    ],

    // Words allowed around a button phrase without changing its meaning.
    FILLER: [
      // EN
      "all", "the", "and", "close", "exit", "my", "your", "cookie", "cookies",
      "choices", "choice", "selection", "settings", "preferences", "optional", "non",
      "essential", "nonessential", "necessary", "tracking", "consent",
      // DE
      "alle", "und", "schließen", "schliessen", "auswahl", "meine",
      "optionalen", "nicht", "notwendigen", "zustimmung",
      // FR
      "tous", "tout", "les", "des", "et", "fermer", "mes", "choix", "optionnels",
      // ES
      "todas", "todos", "las", "los", "y", "cerrar", "mis", "opciones", "no", "opcionales",
      // IT
      "tutti", "i", "e", "chiudi", "le", "mie", "scelte", "opzionali",
      // NL
      "alles", "en", "sluiten", "mijn", "keuzes", "niet", "optionele",
      // EL
      "όλα", "όλων", "των", "τα", "και", "κλείσιμο", "μου",
    ],

    // Labels that grant consent. A button whose label contains one of these is
    // never clicked unless its whole label is an explicit entry of the list it
    // is being matched against (e.g. "Accept only necessary", "Accept selection").
    ACCEPT: [
      "accept", "accept all", "allow", "allow all", "agree", "i agree", "i accept", "ok",
      "got it", "akzeptieren", "alle akzeptieren", "zustimmen", "einverstanden", "erlauben",
      "accepter", "tout accepter", "j accepte", "autoriser", "aceptar", "aceptar todo",
      "acepto", "permitir", "accetta", "accetto", "accetta tutti", "consenti",
      "accepteren", "alles accepteren", "akkoord", "toestaan", "αποδοχή", "αποδοχή όλων",
      "συμφωνώ", "αποδέχομαι",
    ],

    // Categories that must stay ON (strictly necessary / functional / security).
    NECESSARY: [
      // EN
      "necessary", "essential", "required", "strictly", "functional", "security", "core cookies",
      // DE
      "notwendig", "erforderlich", "essentiell", "essenziell", "funktional", "sicherheit", "strikt",
      // FR
      "nécessaire", "indispensable", "essentiel", "fonctionnel", "strictement", "sécurité",
      // ES
      "necesaria", "esencial", "estrictamente", "obligatoria", "seguridad", "funcional",
      // IT
      "necessario", "necessari", "essenziale", "essenziali", "strettamente", "obbligatorio",
      "obbligatori", "sicurezza", "funzionale", "funzionali",
      // NL
      "noodzakelijk", "noodzakelijke", "essentieel", "essentiële", "strikt", "verplicht",
      "verplichte", "beveiliging", "functioneel", "functionele",
      // EL
      "απαραίτητο", "απαραίτητα", "αναγκαίο", "αναγκαία", "βασικό", "βασικά", "υποχρεωτικό",
      "υποχρεωτικά", "αυστηρά", "ασφάλεια", "λειτουργικό", "λειτουργικά",
    ],

    // Optional categories that get switched OFF.
    OPTIONAL: [
      // EN
      "marketing", "advertising", "ads", "analytics", "statistics", "statistical", "performance",
      "personalization", "personalisation", "preferences", "social media", "tracking", "profiling",
      "third party", "third-party", "measurement", "targeting",
      // DE
      "werbung", "analyse", "statistik", "personalisierung", "social media", "tracking", "drittanbieter",
      // FR
      "marketing", "publicité", "publicite", "analyse", "statistiques", "personnalisation",
      "médias sociaux", "medias sociaux", "suivi", "tiers", "mesure d audience",
      // ES
      "marketing", "publicidad", "analítica", "analitica", "estadísticas", "estadisticas",
      "personalización", "personalizacion", "redes sociales", "seguimiento",
      // IT
      "marketing", "pubblicità", "pubblicita", "analitici", "statistiche", "personalizzazione",
      "social media", "monitoraggio",
      // NL
      "marketing", "advertenties", "analyse", "statistieken", "personalisatie", "social media", "tracking",
      // EL
      "μάρκετινγκ", "διαφήμιση", "διαφημιση", "αναλυτικά", "αναλυτικα", "στατιστικά", "στατιστικα",
      "εξατομίκευση", "κοινωνικά δίκτυα", "παρακολούθηση",
    ],

    // "Legitimate interest" toggles — always switched OFF.
    LEGITIMATE_INTEREST: [
      "legitimate interest", // EN
      "berechtigtes interesse", // DE
      "intérêt légitime", // FR
      "interés legítimo", // ES
      "interesse legittimo", // IT
      "gerechtvaardigd belang", // NL
      "έννομο συμφέρον", // EL
    ],

    // Words that identify a cookie/consent banner. Deliberately specific:
    // generic words like "privacy" appear in every footer and checkout page.
    BANNER_KEYWORDS: [
      "cookie", "consent", "gdpr", "ccpa", "legitimate interest", "tcf",
      "einwilligung", "dsgvo", "berechtigtes interesse",
      "consentement", "rgpd", "traceurs", "intérêt légitime",
      "consentimiento", "interés legítimo",
      "consenso", "interesse legittimo",
      "toestemming", "gerechtvaardigd belang",
      "συγκατάθεση", "έννομο συμφέρον",
    ],
  };

  // Known CMP-specific "reject all" selectors, tried before generic matching.
  // Only buttons that actually reject belong here; settings/preferences
  // openers must NOT be listed (clicking them ends the reject flow early).
  const SPECIFIC_REJECT = [
    "#onetrust-reject-all-handler",
    ".ot-pc-refuse-all-handler", // OneTrust preference center "Reject All"
    "#CybotCookiebotDialogBodyButtonDecline",
    ".cky-btn-reject",
    ".osano-cm-denyAll",
    "#didomi-notice-disagree-button",
  ];

  // Root elements of well-known consent tools. A button inside one of these
  // is inside a consent banner even when the generic heuristics would miss it.
  const CMP_ROOTS = [
    "#onetrust-consent-sdk",
    "#onetrust-banner-sdk",
    "#onetrust-pc-sdk",
    "#CybotCookiebotDialog",
    "#usercentrics-root",
    "#qc-cmp2-container",
    "#didomi-host",
    ".osano-cm-window",
    ".cky-consent-container",
    ".cky-preference-center",
    "#truste-consent-track",
    ".fc-consent-root",
    "#cmpbox",
  ];

  const NCPLabels = { normalize, SPECIFIC_REJECT, CMP_ROOTS };
  for (const key of Object.keys(RAW)) {
    NCPLabels[key] = Array.from(new Set(RAW[key].map(normalize).filter(Boolean)));
  }

  if (typeof module !== "undefined" && module.exports) module.exports = NCPLabels;
  else global.NCPLabels = NCPLabels;
})(typeof window !== "undefined" ? window : globalThis);
