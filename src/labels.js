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
  // Languages: English, German, French, Spanish, Italian, Dutch, Greek,
  // Polish, Portuguese, Swedish, Danish, Norwegian, Finnish, Czech, Romanian,
  // Hungarian.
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
      // PL
      "odrzuć wszystkie", "odrzuć", "odmów", "odrzucam", "nie zgadzam się", "tylko niezbędne",
      "zezwól tylko na niezbędne", "odrzuć wszystkie pliki cookie",
      // PT
      "rejeitar tudo", "rejeitar todos", "rejeitar", "recusar", "recusar tudo", "recusar todos",
      "não aceito", "não aceitar", "apenas necessários", "somente necessários",
      "aceitar apenas necessários", "continuar sem aceitar",
      // SV
      "avvisa alla", "avvisa", "neka", "neka alla", "endast nödvändiga", "bara nödvändiga",
      "godkänn endast nödvändiga", "tillåt endast nödvändiga",
      // DA
      "afvis alle", "afvis", "kun nødvendige", "tillad kun nødvendige", "accepter kun nødvendige",
      // NO
      "avvis alle", "avvis", "kun nødvendige", "godta kun nødvendige", "bare nødvendige",
      // FI
      "hylkää kaikki", "hylkää", "kieltäydy", "vain välttämättömät", "salli vain välttämättömät",
      "hyväksy vain välttämättömät",
      // CS
      "odmítnout vše", "odmítnout", "zamítnout vše", "odmítnout všechny", "jen nezbytné",
      "pouze nezbytné",
      // RO
      "respinge tot", "respinge toate", "respinge", "refuz", "refuză tot", "refuză toate",
      "doar necesare", "numai necesare",
      // HU
      "összes elutasítása", "elutasítás", "elutasítom", "mind elutasítása", "csak a szükségesek",
      "csak a szükséges sütik",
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
      // PL
      "ustawienia", "dostosuj", "zarządzaj", "zarządzaj opcjami", "więcej opcji",
      "ustawienia plików cookie", "ustawienia prywatności",
      // PT
      "definições", "configurações", "personalizar", "gerir preferências", "gerenciar preferências",
      "gerir cookies", "mais opções", "opções",
      // SV
      "inställningar", "anpassa", "hantera", "hantera inställningar", "fler alternativ",
      "cookieinställningar",
      // DA
      "indstillinger", "tilpas", "administrer", "flere valgmuligheder",
      // NO
      "innstillinger", "tilpass", "administrer", "flere alternativer",
      // FI
      "asetukset", "evästeasetukset", "mukauta", "hallinnoi", "lisää vaihtoehtoja",
      // CS
      "nastavení", "přizpůsobit", "spravovat", "více možností", "nastavení cookies",
      // RO
      "setări", "personalizează", "gestionează", "mai multe opțiuni", "setări cookie",
      // HU
      "beállítások", "testreszabás", "kezelés", "további lehetőségek", "süti beállítások",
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
      // PL
      "zapisz", "zapisz ustawienia", "zapisz wybór", "zapisz moje wybory", "potwierdź",
      "potwierdź wybór", "potwierdź moje wybory",
      // PT
      "guardar", "salvar", "confirmar escolhas", "guardar preferências", "salvar preferências",
      "confirmar as minhas escolhas", "aceitar seleção",
      // SV
      "spara", "spara inställningar", "spara val", "bekräfta", "bekräfta val", "bekräfta mina val",
      // DA
      "gem", "gem indstillinger", "gem valg", "bekræft", "bekræft valg",
      // NO
      "lagre", "lagre innstillinger", "lagre valg", "bekreft", "bekreft valg",
      // FI
      "tallenna", "tallenna asetukset", "tallenna valinnat", "vahvista", "vahvista valinnat",
      // CS
      "uložit", "uložit nastavení", "uložit výběr", "potvrdit", "potvrdit výběr",
      // RO
      "salvează", "salvează setările", "salvează preferințele", "confirmă", "confirmă alegerile",
      // HU
      "mentés", "beállítások mentése", "kiválasztottak mentése", "megerősítés",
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
      // PL
      "wszystkie", "pliki", "zamknij", "moje",
      // PT
      "tudo", "os", "fechar", "as", "minhas",
      // SV
      "alla", "och", "stäng", "kakor", "mina",
      // DA / NO
      "og", "luk", "lukk", "informasjonskapsler", "mine",
      // FI
      "kaikki", "ja", "sulje", "evästeet",
      // CS
      "vše", "všechny", "zavřít",
      // RO
      "tot", "toate", "și", "închide", "cookie urile",
      // HU
      "összes", "és", "bezárás", "sütik",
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
      // PL
      "akceptuj", "akceptuję", "zaakceptuj", "zaakceptuj wszystkie", "akceptuj wszystkie",
      "zgadzam się", "zezwól na wszystkie", "przejdź do serwisu",
      // PT
      "aceitar", "aceito", "aceitar tudo", "aceitar todos", "concordo", "permitir todos",
      // SV
      "godkänn", "godkänn alla", "acceptera", "acceptera alla", "tillåt alla", "jag godkänner",
      // DA
      "accepter", "accepter alle", "tillad alle", "jeg accepterer",
      // NO
      "godta", "godta alle", "aksepter", "aksepter alle", "tillat alle", "jeg godtar",
      // FI
      "hyväksy", "hyväksy kaikki", "salli kaikki", "hyväksyn",
      // CS
      "přijmout", "přijmout vše", "souhlasím", "povolit vše", "přijmout všechny",
      // RO
      "acceptă", "acceptă tot", "acceptă toate", "accept tot", "sunt de acord", "permite toate",
      // HU
      "elfogadom", "összes elfogadása", "elfogadás", "mind elfogadása", "engedélyezem",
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
      // PL
      "niezbędne", "konieczne", "wymagane", "funkcjonalne", "techniczne",
      // PT
      "necessários", "essenciais", "estritamente", "obrigatórios", "funcionais",
      // SV
      "nödvändiga", "nödvändig", "funktionella", "strikt nödvändiga",
      // DA / NO
      "nødvendige", "nødvendig", "funktionelle", "strengt",
      // FI
      "välttämättömät", "välttämätön", "pakolliset", "toiminnalliset",
      // CS
      "nezbytné", "nutné", "funkční",
      // RO
      "necesare", "esențiale", "strict necesare", "funcționale",
      // HU
      "szükséges", "elengedhetetlen", "funkcionális",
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
      // PL
      "reklam", "analityczn", "statystyczn", "personalizac", "media społecznościowe",
      // PT
      "publicidade", "análise", "analíticos", "estatísticas", "personalização", "desempenho",
      // SV
      "marknadsföring", "statistik", "analys", "anpassning", "annonser",
      // DA / NO
      "markedsføring", "statistikk", "præferencer", "annonser",
      // FI
      "markkinointi", "tilastot", "analytiikka", "mainonta", "personointi",
      // CS
      "marketingové", "analytické", "statistické", "personalizace", "reklamní",
      // RO
      "analitice", "statistice", "publicitate", "personalizare",
      // HU
      "statisztika", "analitika", "hirdetés", "személyre szabás",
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
      "prawnie uzasadniony interes", "uzasadniony interes", // PL
      "interesse legítimo", // PT
      "berättigat intresse", // SV
      "legitim interesse", // DA
      "berettiget interesse", // NO
      "oikeutettu etu", // FI
      "oprávněný zájem", // CS
      "interes legitim", // RO
      "jogos érdek", // HU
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
      "zgoda", "zgody", "zgodę", // PL
      "consentimento", // PT
      "samtycke", // SV
      "samtykke", // DA / NO
      "suostumus", // FI
      "souhlas", // CS
      "consimțământ", "consimtamant", // RO
      "hozzájárulás", // HU
    ],

    // Words for "cookie(s)" (matched as word prefixes). A banner must mention
    // one of these (or legitimate interest) unless it is a dialog/overlay.
    COOKIE_WORDS: [
      "cookie", "kakor", "kakan", "informasjonskapsl", "ciastecz", "evaste", "suti",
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
