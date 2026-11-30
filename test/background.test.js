"use strict";

// Unit tests for src/background.js with a fake chrome API.
// Focus: message trust boundaries, host validation, and race-free DNR rules.

const assert = require("assert");

const EXT_ID = "ncp-test-id";
const BASE = "chrome-extension://" + EXT_ID + "/";
const tick = () => new Promise((r) => setImmediate(r));

// Resource types Firefox's declarativeNetRequest schema accepts.
const FIREFOX_TYPES = new Set([
  "main_frame", "sub_frame", "stylesheet", "script", "image", "object", "object_subrequest",
  "xmlhttprequest", "xslt", "ping", "beacon", "xml_dtd", "font", "media", "websocket",
  "csp_report", "imageset", "web_manifest", "speculative", "other",
]);

function loadBackground(dnrState) {
  let listener = null;
  const sentToTabs = [];
  global.chrome = {
    runtime: {
      id: EXT_ID,
      lastError: null,
      getURL: (p) => BASE + p,
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    tabs: {
      sendMessage: (tabId, msg, cb) => {
        sentToTabs.push({ tabId, msg });
        if (cb) cb();
      },
    },
    declarativeNetRequest: {
      async getSessionRules() {
        await tick();
        return JSON.parse(JSON.stringify(dnrState.rules));
      },
      async updateSessionRules({ addRules = [], removeRuleIds = [] }) {
        await tick();
        const next = dnrState.rules.filter((r) => !removeRuleIds.includes(r.id));
        for (const r of addRules) {
          if (next.some((x) => x.id === r.id)) throw new Error("Rule with id " + r.id + " already exists");
          next.push(r);
        }
        dnrState.rules = next;
      },
    },
  };
  const modPath = require.resolve("../src/background.js");
  delete require.cache[modPath];
  require(modPath);
  return {
    sentToTabs,
    send(msg, sender) {
      return new Promise((resolve) => {
        const async = listener(msg, sender, resolve);
        if (async !== true) resolve(undefined); // not handled
      });
    },
  };
}

const popup = { id: EXT_ID, url: BASE + "src/popup.html" };
const topFrame = { id: EXT_ID, tab: { id: 7, url: "https://news.example/article" }, frameId: 0, url: "https://news.example/article" };
const subFrame = { id: EXT_ID, tab: { id: 7, url: "https://news.example/article" }, frameId: 4, url: "https://cmp.vendor.example/frame" };
const otherExtension = { id: "someone-else", url: "chrome-extension://someone-else/page.html" };

const hostsOf = (rules) => [...new Set(rules.map((r) => (r.condition.requestDomains || r.condition.initiatorDomains)[0]))].sort();

async function main() {
  // --- content scripts cannot block/unblock arbitrary sites ---
  {
    const dnr = { rules: [] };
    const bg = loadBackground(dnr);
    assert.strictEqual(await bg.send({ type: "ncp:block", host: "bank.example" }, topFrame), undefined);
    assert.strictEqual(await bg.send({ type: "ncp:unblock", host: "news.example" }, topFrame), undefined);
    assert.strictEqual(dnr.rules.length, 0, "content script must not create rules via block");

    // A decision always applies to the sender's own top-level site, whatever msg.host says.
    const res = await bg.send({ type: "ncp:decision", action: "block", host: "bank.example" }, topFrame);
    assert.ok(res.ok);
    assert.deepStrictEqual(hostsOf(dnr.rules), ["news.example"]);
    assert.ok(bg.sentToTabs.some((m) => m.tabId === 7 && m.msg.type === "ncp:hide-banner"));

    // Sub-frames cannot make decisions or claim the prompt.
    const dnr2 = { rules: [] };
    const bg2 = loadBackground(dnr2);
    assert.strictEqual((await bg2.send({ type: "ncp:decision", action: "block" }, subFrame)).ok, false);
    assert.strictEqual((await bg2.send({ type: "ncp:claimPrompt" }, subFrame)).prompt, false);
    assert.strictEqual((await bg2.send({ type: "ncp:decision", action: "nonsense" }, topFrame)).ok, false);
    assert.strictEqual(dnr2.rules.length, 0);

    // Messages from other extensions are ignored entirely.
    assert.strictEqual(await bg2.send({ type: "ncp:block", host: "x.example" }, otherExtension), undefined);
  }

  // --- popup host validation ---
  {
    const dnr = { rules: [] };
    const bg = loadBackground(dnr);
    for (const bad of ["", "evil.example/path", "*", "a..b", "-x.example", "x.example:443", "[::1]", "EXAMPLE.COM", 42, null]) {
      const res = await bg.send({ type: "ncp:block", host: bad }, popup);
      assert.strictEqual(res.ok, false, "must reject host " + JSON.stringify(bad));
    }
    assert.strictEqual(dnr.rules.length, 0);
  }

  // --- concurrent block/unblock is race-free ---
  {
    const dnr = { rules: [] };
    const bg = loadBackground(dnr);
    const results = await Promise.all([
      bg.send({ type: "ncp:block", host: "a.example" }, popup),
      bg.send({ type: "ncp:block", host: "a.example" }, popup),
      bg.send({ type: "ncp:block", host: "b.example" }, popup),
    ]);
    assert.ok(results.every((r) => r.ok), JSON.stringify(results));
    assert.deepStrictEqual(hostsOf(dnr.rules), ["a.example", "b.example"]);
    assert.strictEqual(dnr.rules.length, 4, "exactly two rules per host, no duplicates");
    assert.strictEqual(new Set(dnr.rules.map((r) => r.id)).size, 4, "rule ids must be unique");

    await Promise.all([
      bg.send({ type: "ncp:unblock", host: "a.example" }, popup),
      bg.send({ type: "ncp:block", host: "c.example" }, popup),
    ]);
    assert.deepStrictEqual(hostsOf(dnr.rules), ["b.example", "c.example"]);
    assert.strictEqual((await bg.send({ type: "ncp:status", host: "a.example" }, popup)).blocked, false);
    assert.strictEqual((await bg.send({ type: "ncp:status", host: "b.example" }, popup)).blocked, true);

    // Service worker restart: in-memory state is gone, rules remain. New ids must not collide.
    const bg2 = loadBackground(dnr);
    assert.strictEqual((await bg2.send({ type: "ncp:status", host: "b.example" }, popup)).blocked, true);
    assert.ok((await bg2.send({ type: "ncp:block", host: "d.example" }, popup)).ok);
    assert.ok((await bg2.send({ type: "ncp:unblock", host: "b.example" }, popup)).ok);
    assert.deepStrictEqual(hostsOf(dnr.rules), ["c.example", "d.example"]);

    // Sub-frames see the top-level site's block status.
    assert.ok((await bg2.send({ type: "ncp:block", host: "news.example" }, popup)).ok);
    assert.strictEqual((await bg2.send({ type: "ncp:status" }, subFrame)).blocked, true);
  }

  // --- prompt is claimed atomically, once per site ---
  {
    const bg = loadBackground({ rules: [] });
    const [a, b] = await Promise.all([
      bg.send({ type: "ncp:claimPrompt" }, topFrame),
      bg.send({ type: "ncp:claimPrompt" }, topFrame),
    ]);
    assert.strictEqual([a.prompt, b.prompt].filter(Boolean).length, 1, "only one prompt per site");
  }

  // --- rule shape: both directions, cookie headers, Firefox-compatible types ---
  {
    const dnr = { rules: [] };
    const bg = loadBackground(dnr);
    await bg.send({ type: "ncp:block", host: "shop.example" }, popup);
    const byRequest = dnr.rules.find((r) => r.condition.requestDomains);
    const byInitiator = dnr.rules.find((r) => r.condition.initiatorDomains);
    assert.ok(byRequest && byInitiator, "must cover requests to the site and requests made by the site");
    for (const r of dnr.rules) {
      assert.deepStrictEqual(r.action.requestHeaders, [{ header: "cookie", operation: "remove" }]);
      assert.ok(r.action.responseHeaders.some((h) => h.header === "set-cookie" && h.operation === "remove"));
      for (const t of r.condition.resourceTypes) assert.ok(FIREFOX_TYPES.has(t), "resource type unsupported by Firefox: " + t);
      assert.ok(r.condition.resourceTypes.includes("main_frame"));
    }
  }

  console.log("background.test.js: all assertions passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
