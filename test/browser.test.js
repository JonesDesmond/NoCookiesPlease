"use strict";

// End-to-end tests: loads the real extension into Chromium (Playwright) and
// runs it against local fixture pages. Requires:
//   npm install && npx playwright install chromium
// Usage: node test/browser.test.js [scenario-name-filter]

const assert = require("assert");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch (e) {
  console.error("browser.test.js: Playwright is not installed. Run: npm install && npx playwright install chromium");
  process.exit(1);
}

const ROOT = path.join(__dirname, "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- fixtures ----------

const CLICK_LOG = `<script>
  window.__clicks = [];
  document.addEventListener("click", (e) => {
    const t = e.target;
    __clicks.push(t.id || (t.textContent || "").trim().slice(0, 40));
  }, true);
</script>`;

const page = (body, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8">${CLICK_LOG}${head}</head><body>${body}</body></html>`;

const FIXED = "position:fixed;left:0;right:0;bottom:0;background:#eee;padding:10px";

function togglesPage(stuck) {
  return page(`
    <div id="banner" style="${FIXED}">
      This site uses cookies.
      <button id="manage" onclick="banner.hidden = true; panel.hidden = false">Manage preferences</button>
      <button id="accept">Accept all</button>
    </div>
    <div id="panel" role="dialog" style="position:fixed;top:10%;left:10%;right:10%;background:#fff;padding:10px" hidden>
      <h2>Cookie preferences</h2>
      <div><label for="li">Legitimate interest</label>
        <input type="checkbox" id="li" checked ${stuck ? 'onclick="event.preventDefault()"' : ""}></div>
      <div><span>Marketing</span> <input type="checkbox" id="mk" checked></div>
      <div><label><input type="checkbox" id="nec" checked disabled> Strictly necessary cookies</label></div>
      <div><label><input type="checkbox" id="dev" checked> Store and/or access information on a device</label></div>
      <div><span>Analytics</span>
        <div role="switch" id="sw" aria-checked="true" style="width:30px;height:14px;background:#888"
             onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'true' ? 'false' : 'true')"></div></div>
      <p>These cookies are not strictly necessary for the website to function, but they help us measure and improve it.</p>
      <button id="save" onclick="window.__saved = {li: li.checked, mk: mk.checked, nec: nec.checked, dev: dev.checked, sw: sw.getAttribute('aria-checked')}; panel.hidden = true">Save my choices</button>
      <button id="accept2">Accept all</button>
    </div>`);
}

const fixtures = {
  reject: () => page(`
    <p>Article text.</p>
    <div id="banner" style="${FIXED}">
      We use cookies to improve your experience.
      <button id="accept" onclick="banner.remove()">Accept all</button>
      <button id="reject" onclick="banner.remove()">Reject all</button>
    </div>`),

  onetrust: () => page(`
    <div id="onetrust-consent-sdk">
      <div id="onetrust-banner-sdk" style="${FIXED}">
        We and our partners use cookies.
        <button id="onetrust-pc-btn-handler">Cookie Settings</button>
        <button id="onetrust-reject-all-handler" onclick="this.parentNode.remove()">Reject All</button>
        <button id="onetrust-accept-btn-handler">Accept All</button>
      </div>
    </div>`),

  onetrustTwoLayer: () => page(`
    <div id="onetrust-consent-sdk">
      <div id="onetrust-banner-sdk" style="${FIXED}">
        We and our partners use cookies.
        <button id="onetrust-pc-btn-handler" onclick="document.getElementById('onetrust-pc-sdk').hidden = false">Cookie Settings</button>
        <button id="onetrust-accept-btn-handler">Accept All</button>
      </div>
      <div id="onetrust-pc-sdk" style="position:fixed;top:10%;left:10%;background:#fff" hidden>
        Privacy preference center. Manage consent preferences.
        <button class="ot-pc-refuse-all-handler" id="pc-reject" onclick="this.parentNode.parentNode.remove()">Reject All</button>
        <button id="accept-recommended-btn-handler">Allow All</button>
      </div>
    </div>`),

  // Consent dialog in a cross-origin iframe that offers no reject option.
  frameNoRejectTop: (port) => page(`
    <div style="height:3000px">Long article</div>
    <div id="cmpwrap" style="position:fixed;inset:0;background:rgba(0,0,0,.5)">
      <iframe id="cmpframe" src="http://127.0.0.1:${port}/frame-accept-only"
              style="display:block;width:60%;height:60%;margin:10% auto;border:0;background:#fff"></iframe>
    </div>`, "<style>html{overflow:hidden}</style>"),

  frameAcceptOnly: () => page(`
    <div><h2>We use cookies</h2><p>We and our partners store cookies on your device.</p>
      <button id="frame-accept">Accept all</button></div>`),

  // A banner the extension cannot recognize (Welsh, no cookie wording),
  // with a separate backdrop and a scroll lock.
  unrecognized: () => page(`
    <div style="height:3000px">Long article</div>
    <div class="modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,.5)"></div>
    <div id="weird" style="position:fixed;left:20%;right:20%;bottom:20%;background:#fff;padding:20px">
      Mae'r wefan hon yn defnyddio data. <button id="iawn" onclick="window.__pageSawClick = true">Iawn</button>
    </div>`, "<style>body{overflow:hidden}</style>"),

  late: () => page(`<p>Article</p>
    <script>
      setTimeout(() => {
        document.body.insertAdjacentHTML("beforeend",
          '<div id="lb" style="${FIXED}">We use cookies. <button id="late-accept">Accept all</button>' +
          '<button id="late-reject" onclick="lb.remove()">Reject all</button></div>');
      }, 27000);
    </script>`),

  langPl: () => page(`<div id="b" style="${FIXED}">Używamy plików cookie, aby ulepszyć serwis.
    <button id="pl-accept">Akceptuj wszystkie</button><button id="pl-reject" onclick="b.remove()">Odrzuć wszystkie</button></div>`),
  langSv: () => page(`<div id="b" style="${FIXED}">Vi använder kakor för att förbättra webbplatsen.
    <button id="sv-accept">Godkänn alla</button><button id="sv-reject" onclick="b.remove()">Avvisa alla</button></div>`),
  langPt: () => page(`<div id="b" style="${FIXED}">Utilizamos cookies para melhorar a sua experiência.
    <button id="pt-accept">Aceitar tudo</button><button id="pt-reject" onclick="b.remove()">Rejeitar tudo</button></div>`),

  toggles: () => togglesPage(false),
  togglesStuck: () => togglesPage(true),

  falsePositives: () => page(`
    <section style="position:sticky;top:0;background:#fff">
      <span>Privacy &amp; consent center</span>
      <a id="navlink" href="/elsewhere">Manage settings</a>
    </section>
    <main>
      <section><h2>Review your order</h2><p>Total 1,249.00 EUR</p>
        <p>By placing your order you agree to our Terms and Privacy Notice.</p>
        <form onsubmit="event.preventDefault(); window.__orders = (window.__orders || 0) + 1">
          <button id="order">Confirm order</button></form></section>
      <section><h3>Protect your account</h3><p>Turn on two-step verification. See our privacy policy.</p>
        <button id="enable">Turn on</button><button id="nothanks">No thanks</button></section>
      <section><h3>Invite: Q4 data privacy review</h3>
        <button id="accept-invite">Accept</button><button id="decline-invite">Decline</button></section>
      <section><h2>Privacy settings</h2>
        <label><input type="checkbox" id="ads" checked> Personalized ads</label>
        <button id="save-settings">Save</button></section>
      <section><h3>Pick a plan</h3><button id="select-plan">Select plan</button>
        <button id="apply-now">Apply now</button></section>
    </main>
    <footer><a href="#privacy">Privacy policy</a> <a id="manage-subs" href="/unsubscribe">Manage subscriptions</a></footer>`),

  linkGuard: () => page(`
    <div id="banner" style="${FIXED}">
      We use cookies.
      <a id="settings-link" href="/cookie-policy">Cookie settings</a>
      <button id="accept">Accept all</button>
    </div>`),

  iframeTop: (port) => page(`
    <p>Publisher page.</p>
    <iframe id="cmp" src="http://localhost:${port}/frame-banner" style="position:fixed;inset:20%;width:60%;height:60%"></iframe>`),

  frameBanner: () => page(`
    <div><h2>We value your consent</h2>
      <p>We and our partners store and access cookies on your device.</p>
      <button id="frame-accept">Accept</button>
      <button id="frame-reject" onclick="window.__rejected = true">Reject all</button></div>`),

  heavy: () => {
    let links = "";
    for (let i = 0; i < 4000; i++) links += `<a href="/item/${i}">Item number ${i} with some description text</a> `;
    let buttons = "";
    for (let i = 0; i < 1500; i++) buttons += `<button>Action ${i}</button>`;
    return page(`<div>${links}</div><div>${buttons}</div><footer>Privacy policy · Cookie policy</footer>`,
      `<script>
        window.__longTasks = [];
        new PerformanceObserver((l) => { for (const e of l.getEntries()) __longTasks.push(e.duration); })
          .observe({ type: "longtask", buffered: true });
      </script>`);
  },

  prompt: (port) => page(`
    <div id="banner" style="${FIXED}">
      We use cookies. <button id="accept">Accept all</button>
    </div>
    <img id="tracker" src="http://127.0.0.1:${port}/set-cookie?name=tp" width="1" height="1">`),
};

// ---------- server ----------

const seenCookies = []; // { path, cookie }

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x");
      seenCookies.push({ path: url.pathname, host: req.headers.host, cookie: req.headers.cookie || "" });
      if (url.pathname === "/set-cookie") {
        res.writeHead(200, { "content-type": "image/gif", "set-cookie": `${url.searchParams.get("name") || "c"}=1; Path=/; SameSite=None; Secure` });
        return res.end(Buffer.from("R0lGODlhAQABAAAAACw=", "base64"));
      }
      const name = url.pathname.slice(1).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
      const fx = fixtures[name];
      if (!fx) {
        res.writeHead(404);
        return res.end("not found");
      }
      const headers = { "content-type": "text/html; charset=utf-8" };
      if (name === "prompt") headers["set-cookie"] = "first=1; Path=/";
      res.writeHead(200, headers);
      res.end(fx(srv.address().port));
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

// ---------- helpers ----------

// Finds a button inside any (including closed) shadow root via the DevTools
// protocol and returns its centre, so it can be clicked with a real mouse.
async function locateInClosedShadow(pg, text) {
  const cdp = await pg.context().newCDPSession(pg);
  try {
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    let found = null;
    const walk = (n) => {
      if (found || !n) return;
      if (n.nodeName === "BUTTON" && (n.children || []).some((c) => c.nodeType === 3 && c.nodeValue.includes(text))) {
        found = n;
        return;
      }
      for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c);
    };
    walk(root);
    if (!found) return null;
    const { model } = await cdp.send("DOM.getBoxModel", { nodeId: found.nodeId });
    const q = model.content;
    return { x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 };
  } catch (e) {
    return null;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function main() {
  const filter = process.argv[2] || "";
  const server = await startServer();
  const port = server.address().port;
  const A = `http://127.0.0.1:${port}`;
  const B = `http://localhost:${port}`;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ncp-test-"));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
  });

  const foreignRequests = [];
  ctx.on("request", (r) => {
    const u = r.url();
    if (/^(chrome-extension|data|about|blob):/.test(u)) return;
    const { hostname, port: p } = new URL(u);
    const ours = Number(p) === port && (hostname === "127.0.0.1" || hostname === "localhost" || hostname.endsWith(".localhost"));
    if (!ours) foreignRequests.push(u);
  });

  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  const extId = new URL(sw.url()).host;
  const extPage = await ctx.newPage();
  await extPage.goto(`chrome-extension://${extId}/src/popup.html`);

  const frameStatus = (url) =>
    extPage.evaluate(async (url) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => t.url === url);
      return new Promise((r) => chrome.tabs.sendMessage(tab.id, { type: "ncp:frame-status" }, { frameId: 0 }, r));
    }, url);

  const tabMetrics = (url) =>
    extPage.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
      const m = await chrome.runtime.sendMessage({ type: "ncp:metrics", tabId: tab.id });
      return { ...m, badge: await chrome.action.getBadgeText({ tabId: tab.id }) };
    }, url);

  const open = async (url, waitMs) => {
    const pg = await ctx.newPage();
    await pg.goto(url);
    await sleep(waitMs);
    return pg;
  };

  const scenarios = {
    async "rejects a cookie banner with exactly one click"() {
      const pg = await open(`${A}/reject`, 2000);
      assert.deepStrictEqual(await pg.evaluate(() => __clicks), ["reject"]);
      const st = await frameStatus(`${A}/reject`);
      assert.strictEqual(st.rejected, true, "rejection must be verified once the banner is gone");
      const m = await tabMetrics(`${A}/reject`);
      assert.deepStrictEqual(m.page, { rejected: 1, li: 0, optional: 0, hidden: 0 });
      assert.strictEqual(m.badge, "1");
      await pg.close();
    },

    async "OneTrust: clicks Reject All, never Cookie Settings or Accept"() {
      const pg = await open(`${A}/onetrust`, 2000);
      assert.deepStrictEqual(await pg.evaluate(() => __clicks), ["onetrust-reject-all-handler"]);
      await pg.close();
    },

    async "OneTrust two-layer: opens Cookie Settings, then clicks the panel's Reject All"() {
      const pg = await open(`${A}/onetrust-two-layer`, 3000);
      assert.deepStrictEqual(await pg.evaluate(() => __clicks), ["onetrust-pc-btn-handler", "pc-reject"]);
      assert.strictEqual((await frameStatus(`${A}/onetrust-two-layer`)).rejected, true);
      await pg.close();
    },

    async "toggles: switches off LI/optional (native + ARIA), keeps necessary, saves once"() {
      const pg = await open(`${A}/toggles`, 3500);
      const saved = await pg.evaluate(() => window.__saved);
      assert.deepStrictEqual(saved, { li: false, mk: false, nec: true, dev: false, sw: "false" });
      const clicks = await pg.evaluate(() => __clicks);
      assert.strictEqual(clicks.filter((c) => c === "save").length, 1, "save clicked exactly once: " + clicks);
      assert.ok(!clicks.includes("accept") && !clicks.includes("accept2"), "accept must never be clicked");
      const m = await tabMetrics(`${A}/toggles`);
      assert.deepStrictEqual(m.page, { rejected: 1, li: 1, optional: 3, hidden: 0 }, "LI + marketing/device/analytics");
      assert.strictEqual(m.badge, "5");
      await pg.close();
    },

    async "toggles: does not save when a toggle cannot be switched off"() {
      const pg = await open(`${A}/toggles-stuck`, 4000);
      const r = await pg.evaluate(() => ({ saved: window.__saved, clicks: __clicks, li: li.checked }));
      assert.strictEqual(r.saved, undefined, "must not save with legitimate interest still ON");
      assert.strictEqual(r.li, true);
      assert.ok(!r.clicks.includes("accept") && !r.clicks.includes("accept2"));
      const m = await tabMetrics(`${A}/toggles-stuck`);
      assert.deepStrictEqual(m.page, { rejected: 0, li: 0, optional: 0, hidden: 0 }, "nothing saved, nothing counted");
      assert.strictEqual(m.badge, "");
      await pg.close();
    },

    async "false positives: checkout, 2FA, invites, settings pages, plans, links are never clicked"() {
      const pg = await open(`${A}/false-positives`, 3500);
      const r = await pg.evaluate(() => ({ clicks: __clicks, orders: window.__orders, ads: ads.checked, href: location.href }));
      assert.deepStrictEqual(r.clicks, [], "nothing may be clicked: " + r.clicks);
      assert.strictEqual((await tabMetrics(`${A}/false-positives`)).badge, "");
      assert.strictEqual(r.orders, undefined);
      assert.strictEqual(r.ads, true);
      assert.strictEqual(r.href, `${A}/false-positives`);
      await pg.close();
    },

    async "never follows a link that navigates away, never clicks accept"() {
      const pg = await open(`${A}/link-guard`, 3000);
      const r = await pg.evaluate(() => ({ clicks: __clicks, href: location.href }));
      assert.deepStrictEqual(r.clicks, []);
      assert.strictEqual(r.href, `${A}/link-guard`);
      await pg.close();
    },

    async "rejects a consent dialog inside a cross-origin iframe"() {
      const pg = await open(`${A}/iframe-top`, 3000);
      const frame = pg.frames().find((f) => f.url().endsWith("/frame-banner"));
      assert.ok(frame, "iframe loaded");
      assert.deepStrictEqual(await frame.evaluate(() => __clicks), ["frame-reject"]);
      await pg.close();
    },

    async "stays responsive on a large page"() {
      const pg = await open(`${A}/heavy`, 3000);
      const tasks = await pg.evaluate(() => window.__longTasks);
      const worst = Math.max(0, ...tasks);
      assert.ok(worst < 150, "long task of " + Math.round(worst) + "ms");
      assert.deepStrictEqual(await pg.evaluate(() => __clicks), []);
      await pg.close();
    },

    async "prompt: closed to the page, needs a real click; block strips cookies both ways; unblock restores"() {
      const url = `${B}/prompt`;
      const pg = await open(url, 0);
      let pos = null;
      for (let i = 0; i < 40 && !pos; i++) {
        await sleep(250);
        pos = await locateInClosedShadow(pg, "Hide + block");
      }
      assert.ok(pos, "prompt must appear when no reject option exists");
      const before = (await ctx.cookies()).map((c) => c.name).sort();
      assert.deepStrictEqual(before, ["first", "tp"], "baseline: first- and third-party cookies are set before blocking");

      // The page cannot reach into the prompt.
      const pageView = await pg.evaluate(() => {
        const host = [...document.documentElement.children].find((e) => /^ncp-/.test(e.id));
        return { found: !!host, shadow: host ? host.shadowRoot : "n/a" };
      });
      assert.deepStrictEqual(pageView, { found: true, shadow: null });
      assert.deepStrictEqual(await pg.evaluate(() => __clicks), [], "accept must not be clicked");

      await pg.mouse.click(pos.x, pos.y);
      await sleep(500);
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(banner).display), "none", "banner hidden");
      assert.strictEqual((await tabMetrics(url)).page.hidden, 1);

      // Now blocked for localhost: existing cookies are not sent, new ones not set,
      // and third-party responses on this site cannot set cookies either.
      await ctx.clearCookies();
      await ctx.addCookies([{ name: "old", value: "1", url: B }]);
      seenCookies.length = 0;
      await pg.reload();
      await sleep(800);
      const docReq = seenCookies.find((s) => s.path === "/prompt");
      assert.strictEqual(docReq.cookie, "", "Cookie header must be stripped");
      const names = (await ctx.cookies()).map((c) => c.name).sort();
      assert.deepStrictEqual(names, ["old"], "no new first- or third-party cookies: " + names);
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(banner).display), "none", "still hidden after reload");

      // Unblock from the extension's own page (the popup's privilege).
      const res = await extPage.evaluate(() => chrome.runtime.sendMessage({ type: "ncp:unblock", host: "localhost" }));
      assert.strictEqual(res.ok, true);
      seenCookies.length = 0;
      await pg.reload();
      await sleep(800);
      assert.strictEqual(seenCookies.find((s) => s.path === "/prompt").cookie, "old=1");
      const after = (await ctx.cookies()).map((c) => c.name).sort();
      assert.ok(after.includes("first") && after.includes("tp"), "cookies flow again: " + after);
      await pg.close();
    },
  };

  scenarios["popup shows page and session metrics"] = async () => {
    const rejectPage = await open(`${A}/reject`, 2000); // self-contained: two banners in this scenario
    await rejectPage.close();
    const pg = await open(`${A}/toggles`, 3500);
    const popupPage = await ctx.newPage();
    await popupPage.setViewportSize({ width: 340, height: 600 });
    await popupPage.goto(`chrome-extension://${extId}/src/popup.html`);
    await sleep(500);
    const read = (id) =>
      popupPage.evaluate((id) => {
        const dts = [...document.querySelectorAll(`#${id} dt`)].map((e) => e.textContent);
        const dds = [...document.querySelectorAll(`#${id} dd`)].map((e) => Number(e.textContent));
        return Object.fromEntries(dts.map((t, i) => [t, dds[i]]));
      }, id);
    const sessionRows = await read("sessionMetrics");
    assert.ok(sessionRows["Cookie banners rejected"] >= 2, JSON.stringify(sessionRows));
    assert.ok(sessionRows["Legitimate-interest toggles switched off"] >= 1, JSON.stringify(sessionRows));
    assert.ok("Sites with cookies blocked" in sessionRows);
    if (process.env.NCP_SCREENSHOT) await popupPage.screenshot({ path: process.env.NCP_SCREENSHOT, fullPage: true });
    await popupPage.close();
    await pg.close();
  };

  const tabIdFor = (url) =>
    extPage.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, url);

  Object.assign(scenarios, {
    async "Polish, Swedish and Portuguese banners are rejected"() {
      for (const [path, id] of [["lang-pl", "pl-reject"], ["lang-sv", "sv-reject"], ["lang-pt", "pt-reject"]]) {
        const pg = await open(`${A}/${path}`, 2000);
        assert.deepStrictEqual(await pg.evaluate(() => __clicks), [id], path);
        await pg.close();
      }
    },

    async "consent iframe without reject: card in top page; Hide removes the overlay and unlocks scrolling"() {
      const url = `http://frame.localhost:${port}/frame-no-reject-top`;
      const pg = await open(url, 0);
      let pos = null;
      for (let i = 0; i < 48 && !pos; i++) {
        await sleep(250);
        pos = await locateInClosedShadow(pg, "Hide banner");
      }
      assert.ok(pos, "the top page must ask about a banner it cannot see (inside the iframe)");
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(document.documentElement).overflowY), "hidden");
      await pg.mouse.click(pos.x, pos.y);
      await sleep(800);
      const r = await pg.evaluate(() => {
        window.scrollTo(0, 500);
        return { wrap: getComputedStyle(cmpwrap).display, y: window.scrollY };
      });
      assert.deepStrictEqual(r, { wrap: "none", y: 500 }, "overlay hidden and page scrollable");
      const frame = pg.frames().find((f) => f.url().includes("frame-accept-only"));
      assert.deepStrictEqual(await frame.evaluate(() => __clicks), [], "accept never clicked");
      assert.ok((await tabMetrics(url)).page.hidden >= 1);

      await pg.reload();
      await sleep(1500);
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(cmpwrap).display), "none", "remembered for the session");
      await pg.close();
    },

    async "picker hides an unrecognized banner + backdrop, unlocks scrolling, remembers it; reset restores"() {
      const url = `http://pick.localhost:${port}/unrecognized`;
      const pg = await open(url, 1500);
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(weird).display), "block", "not auto-detected");

      const tabId = await tabIdFor(url);
      await extPage.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: "ncp:pick" }, { frameId: 0 }), tabId);
      const b = await pg.locator("#iawn").boundingBox();
      await pg.mouse.move(b.x + 5, b.y + 5);
      await sleep(200);
      await pg.mouse.click(b.x + 5, b.y + 5);
      await sleep(500);
      const r = await pg.evaluate(() => {
        window.scrollTo(0, 400);
        return {
          banner: getComputedStyle(weird).display,
          backdrop: getComputedStyle(document.querySelector(".modal-backdrop")).display,
          y: window.scrollY,
          pageSawClick: !!window.__pageSawClick || __clicks.length > 0,
        };
      });
      assert.deepStrictEqual(r, { banner: "none", backdrop: "none", y: 400, pageSawClick: false });
      assert.strictEqual((await tabMetrics(url)).page.hidden, 1);

      await pg.reload();
      await sleep(1200);
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(weird).display), "none", "picked banner remembered");

      const res = await extPage.evaluate(() => chrome.runtime.sendMessage({ type: "ncp:resetSite", host: "pick.localhost" }));
      assert.strictEqual(res.ok, true);
      await pg.reload();
      await sleep(1200);
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(weird).display), "block", "reset shows it again");
      await pg.close();
    },

    async "a banner appearing after the first 25 s is still rejected"() {
      const pg = await open(`${A}/late`, 29500);
      assert.deepStrictEqual(await pg.evaluate(() => __clicks), ["late-reject"]);
      await pg.close();
    },
  });

  let failed = 0;
  for (const [name, fn] of Object.entries(scenarios)) {
    if (filter && !name.includes(filter)) continue;
    try {
      await fn();
      console.log("  ok   " + name);
    } catch (e) {
      failed++;
      console.log("  FAIL " + name + "\n       " + (e && e.message ? e.message : e));
    }
  }

  try {
    assert.deepStrictEqual(foreignRequests, [], "the extension must not make network requests");
    console.log("  ok   no requests to any other host");
  } catch (e) {
    failed++;
    console.log("  FAIL " + e.message);
  }

  await ctx.close();
  server.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
  if (failed) {
    console.log(`browser.test.js: ${failed} failed`);
    process.exit(1);
  }
  console.log("browser.test.js: all scenarios passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
