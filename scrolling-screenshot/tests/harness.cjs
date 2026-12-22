// Test harness: loads the extension unpacked in Chromium, captures a local
// test page and decodes the stitched PNG so tests can check every row.
//
// The upload did not include popup.html, popup.js, settings.js or the icons,
// so the harness makes a temporary copy of the extension with stand-ins:
// a settings.js with the defaults the README describes, an empty popup,
// no icons, and <all_urls> (tests can't click the toolbar button, which is
// what grants activeTab in real use).

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { chromium } = require("playwright");

// EXT_SRC=<dir> runs the tests against another copy (e.g. an older version).
const EXT_SRC = process.env.EXT_SRC ? path.resolve(process.env.EXT_SRC) : path.resolve(__dirname, "..");
const PAGES = path.join(__dirname, "pages");

const SETTINGS_STUB = `
const DEFAULT_SETTINGS = {
  maxLength: 20000, scrollDelay: 1500, endRetries: 2, scrollOverlap: 0,
  folder: "ScrollingScreenshots", startAtTop: true, hideFixed: true
};
function getSettings() { return chrome.storage.sync.get(DEFAULT_SETTINGS); }
`;

function makeExtensionCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-ext-"));
  for (const f of fs.readdirSync(EXT_SRC)) {
    const p = path.join(EXT_SRC, f);
    if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(dir, f));
  }
  if (!fs.existsSync(path.join(EXT_SRC, "settings.js"))) fs.writeFileSync(path.join(dir, "settings.js"), SETTINGS_STUB);
  fs.writeFileSync(path.join(dir, "popup.html"), "<!doctype html><title>popup</title>");
  const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  delete m.icons;
  delete m.action.default_icon;
  m.host_permissions = ["<all_urls>"];
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m, null, 2));
  return dir;
}

// Serves tests/pages on two origins (localhost and 127.0.0.1) so a test can
// navigate cross-origin mid-capture.
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, "http://x");
      const file = path.join(PAGES, path.normalize(u.pathname).replace(/^([/\\])+/, ""));
      if (!file.startsWith(PAGES) || !fs.existsSync(file)) { res.writeHead(404); res.end("not found"); return; }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(file));
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

async function launch({ dpr = 1, width = 1000, height = 700, scrollbars = false } = {}) {
  const ext = makeExtensionCopy();
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "ss-profile-"));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), "ss-dl-"));
  const context = await chromium.launchPersistentContext(userDir, {
    channel: "chromium",
    headless: true,
    viewport: null,
    acceptDownloads: true,
    // Playwright hides scrollbars in headless mode; some tests need them.
    ignoreDefaultArgs: scrollbars ? ["--hide-scrollbars"] : [],
    downloadsPath: downloads,
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      `--force-device-scale-factor=${dpr}`,
      `--window-size=${width},${height}`,
    ],
  });
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker");
  return { context, sw, ext, userDir, downloads };
}

// Runs one capture of `url` and returns { result, files, page }.
// `during(page, sw)` runs while the capture is in progress.
async function capture(env, url, { settings = {}, zoom, during, timeoutMs = 120000 } = {}) {
  const { context, sw } = env;
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(url);
  await page.bringToFront();
  await page.waitForTimeout(300);
  await sw.evaluate((s) => chrome.storage.sync.set(s), { scrollDelay: 600, endRetries: 0, ...settings });
  // Playwright saves downloads under random names, so remember the name the
  // extension asked for, by download id.
  await sw.evaluate(() => {
    if (self.__requested) return;
    self.__requested = {};
    const orig = chrome.downloads.download.bind(chrome.downloads);
    chrome.downloads.download = (opts, cb) => {
      const done = (id) => { if (id != null) self.__requested[id] = opts.filename; return id; };
      if (cb) return orig(opts, (id) => { done(id); cb(id); });
      return orig(opts).then(done);
    };
  });
  const ids = await sw.evaluate(async (z) => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (z) { await chrome.tabs.setZoom(tab.id, z); await new Promise((r) => setTimeout(r, 300)); }
    return { tabId: tab.id, windowId: tab.windowId };
  }, zoom || 0);
  await sw.evaluate(({ tabId, windowId }) => startCapture(tabId, windowId), ids);
  if (during) await during(page, sw, ids);
  const t0 = Date.now();
  while (await sw.evaluate(() => job !== null)) {
    if (Date.now() - t0 > timeoutMs) throw new Error("capture timed out");
    await new Promise((r) => setTimeout(r, 250));
  }
  const result = await sw.evaluate(() => lastResult);
  // Wait for Chrome to finish writing every download, then read them.
  let items = [];
  for (let i = 0; i < 100; i++) {
    items = await sw.evaluate(async () => (await chrome.downloads.search({})).map((d) => ({ ...d, requested: self.__requested[d.id] || d.filename })));
    if (items.every((d) => d.state !== "in_progress")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const files = items.map((d) => ({
    requested: d.requested, saved: d.filename, state: d.state, error: d.error, mime: d.mime,
    bytes: d.state === "complete" && fs.existsSync(d.filename) ? fs.readFileSync(d.filename) : null,
  }));
  await sw.evaluate(() => chrome.downloads.erase({}));
  return { result, files, page, ids };
}

// Decodes a PNG in the browser and returns its size and one pixel column
// (or several) as [r,g,b] triples.
async function decodeColumns(env, pngBytes, xs) {
  const page = await env.context.newPage();
  try {
    return await page.evaluate(async ({ b64, xs }) => {
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([u8], { type: "image/png" }));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      const cols = xs.map((x) => {
        const d = ctx.getImageData(Math.min(x, bmp.width - 1), 0, 1, bmp.height).data;
        const out = [];
        for (let i = 0; i < d.length; i += 4) out.push([d[i], d[i + 1], d[i + 2]]);
        return out;
      });
      return { width: bmp.width, height: bmp.height, cols };
    }, { b64: pngBytes.toString("base64"), xs });
  } finally {
    await page.close();
  }
}

// Band pages paint band i (4 CSS px tall) as rgb(i % 200, 30 + 20*floor(i/200), 100).
function bandIndex([r, g, b]) {
  if (b !== 100 || r >= 200 || (g - 30) % 20 !== 0) return null;
  return r + 200 * ((g - 30) / 20);
}

// Checks a decoded column: band indices must run without gaps or repeats,
// each band `expect` device px tall (the first and last may be cut).
function checkBands(col, expect, { from = 0, to = col.length } = {}) {
  const runs = [];
  for (let y = from; y < to; y++) {
    const i = bandIndex(col[y]);
    const key = i === null ? `other:${col[y].join(",")}` : i;
    const last = runs[runs.length - 1];
    if (last && last.key === key) last.len++;
    else runs.push({ key, start: y, len: 1 });
  }
  const problems = [];
  const bands = runs.filter((r) => typeof r.key === "number");
  for (const r of runs) if (typeof r.key !== "number") problems.push(`non-band rows ${r.start}-${r.start + r.len - 1} (${r.key})`);
  for (let k = 1; k < bands.length; k++) {
    const a = bands[k - 1], b = bands[k];
    if (b.key !== a.key + 1) problems.push(`band ${a.key} at y=${a.start} followed by band ${b.key} at y=${b.start}`);
  }
  for (let k = 1; k < bands.length - 1; k++) {
    if (Math.abs(bands[k].len - expect) > 0.5 + (expect % 1 ? 1 : 0)) problems.push(`band ${bands[k].key} at y=${bands[k].start} is ${bands[k].len}px, expected ${expect}`);
  }
  return { problems, first: bands[0] && bands[0].key, last: bands.length ? bands[bands.length - 1].key : null, runs: runs.length };
}

async function close(env) {
  await env.context.close().catch(() => {});
  for (const d of [env.ext, env.userDir, env.downloads]) fs.rmSync(d, { recursive: true, force: true });
}

module.exports = { launch, capture, decodeColumns, checkBands, bandIndex, startServer, close };
