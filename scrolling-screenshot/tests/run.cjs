// Runs the Scrolling Screenshot capture tests in headless Chromium.
//   node scrolling-screenshot/tests/run.cjs            all tests
//   node scrolling-screenshot/tests/run.cjs seams      tests whose name contains "seams"

const { launch, capture, decodeColumns, checkBands, startServer, close } = require("./harness.cjs");

const pngs = (files) => files.filter((f) => /\.png$/.test(f.requested));
const text = (files, ext) => {
  const f = files.find((x) => x.requested.endsWith(ext));
  return f && f.bytes ? f.bytes.toString("utf8") : null;
};
const line = (txt, label) => {
  const m = txt && txt.match(new RegExp(`^${label}: (.*)$`, "m"));
  return m ? m[1].trim() : null;
};

function expectOneCompletePng(r) {
  const p = pngs(r.files);
  if (!r.result || !r.result.ok) throw new Error(`capture failed: ${JSON.stringify(r.result)}`);
  if (p.length !== 1) throw new Error(`expected 1 PNG, got ${p.length}: ${JSON.stringify(r.files.map((f) => [f.requested, f.state, f.error]))}`);
  if (p[0].state !== "complete") throw new Error(`PNG download ${p[0].state} ${p[0].error || ""}`);
  return p[0].bytes;
}

async function bandsCheck(env, r, dpr, { x = 10, top = 0, problemsOk = 0 } = {}) {
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [x]);
  const res = checkBands(img.cols[0], 4 * dpr, { from: Math.round(top * dpr) });
  if (res.problems.length > problemsOk) {
    throw new Error(`${res.problems.length} problems in ${img.width}x${img.height} image, e.g.:\n    ${res.problems.slice(0, 6).join("\n    ")}`);
  }
  return { ...res, width: img.width, height: img.height };
}

const TESTS = [];
const test = (name, opts, fn) => TESTS.push({ name, opts, fn });

// --- stitching geometry

for (const dpr of [1, 1.25, 1.5, 2]) {
  test(`seams: window page at DPR ${dpr} has no gaps or white rows`, { dpr }, async (env, base) => {
    const r = await capture(env, `${base}/bands.html?n=900`, { settings: { hideFixed: false } });
    const b = await bandsCheck(env, r, dpr);
    if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
  });
}

test("seams: 125% page zoom at DPR 1", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900`, { zoom: 1.25, settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1.25);
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("seams: inner panel with a fractional header (57.5px)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&panel=57.5`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { top: 58 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("panel: header that collapses while scrolling loses nothing", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&panel=120&collapse=60`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { top: 120 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("sticky header (hide off): header only at the top, no content lost under it", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&sticky=60`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { top: 60 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("sticky header (hide on): header only at the top, no content lost", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&sticky=60`, { settings: { hideFixed: true } });
  const b = await bandsCheck(env, r, 1, { top: 60 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("in-content sticky sub-heading stays in the image (hide on)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&sub=400`, { settings: { hideFixed: true } });
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [10]);
  const blue = img.cols[0].filter(([r, g, b]) => r === 0 && g === 0 && b === 255).length;
  if (blue < 20) throw new Error(`sub-heading rows in image: ${blue}, expected about 24`);
  const rest = checkBands(img.cols[0].filter(([r, g, b]) => !(r === 0 && g === 0 && b === 255)), 4);
  if (rest.problems.length) throw new Error(rest.problems.slice(0, 5).join("; "));
});

test("late fixed banner is hidden once it appears (hide on)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=1500&banner=1500`, { settings: { hideFixed: true } });
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [10]);
  const green = img.cols[0].filter(([r, g, b]) => r === 0 && g === 255 && b === 0).length;
  // It may show once at the bottom of the screen it appeared on, never repeatedly.
  if (green > 50) throw new Error(`banner rows in image: ${green}, expected at most 50`);
});

test("horizontal overflow: no scrollbar strip and nothing skipped", { dpr: 1, scrollbars: true }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&wide=1`, { settings: { hideFixed: false } });
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [10, 4000]);
  const res = checkBands(img.cols[0].filter(([r, g, b]) => !(r === 255 && g === 255 && b === 0)), 4);
  if (res.problems.length) throw new Error(`${res.problems.length} problems: ${res.problems.slice(0, 5).join("; ")}`);
  if (res.first !== 0 || res.last !== 899) throw new Error(`bands ${res.first}..${res.last}`);
});

test("vertical scrollbar is not stamped down the right edge", { dpr: 1, scrollbars: true }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900`, { settings: { hideFixed: false } });
  const png = expectOneCompletePng(r);
  const img0 = await decodeColumns(env, png, [0]);
  const img = await decodeColumns(env, png, [img0.width - 3]);
  const res = checkBands(img.cols[0], 4);
  if (res.problems.length) throw new Error(`right edge is not page content: ${res.problems.slice(0, 3).join("; ")}`);
});

test("header that only appears after scrolling hides nothing (hide off)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&reveal=80`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1);
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("late banner with hide off: left out of every screen but the last", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=1500&banner=1500`, { settings: { hideFixed: false } });
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [10]);
  const col = img.cols[0];
  const green = col.filter(([r, g, b]) => r === 0 && g === 255 && b === 0).length;
  if (green > 50) throw new Error(`banner rows in image: ${green}, expected at most 50`);
  const res = checkBands(col.filter(([r, g, b]) => !(r === 0 && g === 255 && b === 0)), 4);
  if (res.problems.length) throw new Error(res.problems.slice(0, 5).join("; "));
});

test("page-sized fixed wrapper around a panel is not hidden (hide on)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&panel=60&wrap=1`, { settings: { hideFixed: true } });
  const b = await bandsCheck(env, r, 1, { top: 60 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

// --- cases from the review of 1.3.0

test("tall sticky header (49% of the screen) hides nothing", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&sticky=300`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { top: 300 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("narrow centred sticky header is left out of later screens", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&sticky=60&stickyw=280`, { settings: { hideFixed: true } });
  // Check the column under the header (x = 500).
  const b = await bandsCheck(env, r, 1, { x: 500, top: 60 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("sticky header with pointer-events:none is still found", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&sticky=60&pe=1`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { top: 60 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("scroll-snap page with a fixed header: no rows skipped", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&snap=150&fixed=70`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { top: 70 });
  // Bands 0-17 sit under the fixed header at the top of the page itself.
  if (b.first > 18 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 17..899`);
});

test("column-reverse chat panel is captured from the oldest message", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&panel=60&rev=1`, { settings: { hideFixed: false, startAtTop: true } });
  const b = await bandsCheck(env, r, 1, { top: 60 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("full-screen modal overlay is hidden after the first screen (hide on)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&modal=1`, { settings: { hideFixed: true } });
  const b = await bandsCheck(env, r, 1, { top: 700 });
  if (b.last !== 899) throw new Error(`last band ${b.last}, expected 899`);
});

test("banner inside a closed shadow root: hidden (hide on)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&shadowbanner=1`, { settings: { hideFixed: true } });
  const b = await bandsCheck(env, r, 1);
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}, expected 0..899`);
});

test("banner inside a closed shadow root: left out of all but the last screen (hide off)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&shadowbanner=1`, { settings: { hideFixed: false } });
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [10]);
  const res = checkBands(img.cols[0].filter(([r, g, b]) => !(r === 0 && g === 255 && b === 0)), 4);
  // The last 12 bands sit under the banner at the end of the page itself.
  if (res.problems.length || res.last < 886) throw new Error(`${res.problems.slice(0, 5).join("; ")} last=${res.last}`);
});

test("huge overlap setting with a tall header doesn't crawl", { dpr: 1 }, async (env, base) => {
  const t0 = Date.now();
  const r = await capture(env, `${base}/bands.html?n=900&sticky=150`, { settings: { hideFixed: false, scrollOverlap: 500 }, timeoutMs: 60000 });
  const b = await bandsCheck(env, r, 1, { top: 150 });
  if (b.last !== 899) throw new Error(`last band ${b.last}`);
  if (Date.now() - t0 > 45000) throw new Error(`took ${Date.now() - t0}ms`);
});

test("an element with id=__scrollShot doesn't break the capture", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=300&idclash=1`, {});
  expectOneCompletePng(r);
});

test("a cancelled image download still saves the .txt and reports it", { dpr: 1 }, async (env, base) => {
  await env.sw.evaluate(() => {
    let first = true;
    chrome.downloads.onCreated.addListener((d) => { if (first) { first = false; chrome.downloads.cancel(d.id); } });
  });
  const r = await capture(env, `${base}/bands.html?n=300`, { settings: { folder: "" } });
  // The cancel can lose the race with a small data URL; then everything saved.
  if (pngs(r.files).every((f) => f.state === "complete")) return;
  const txt = text(r.files, ".txt");
  if (!txt) throw new Error("no .txt saved");
  if (!/not saved/.test(line(txt, "Error") || "")) throw new Error(`.txt doesn't report it: ${line(txt, "Error")}`);
  if (r.result.ok || !/image was not saved/.test(r.result.error)) throw new Error(`result: ${JSON.stringify(r.result)}`);
});

// --- cases from the second review

const screens = (r) => Number(line(text(r.files, ".txt"), "Screens captured"));

test("table with a pinned first column: normal speed, nothing skipped", { dpr: 1 }, async (env, base) => {
  // Tall rows: each probe pass then reaches a whole row further.
  const r = await capture(env, `${base}/bands.html?n=60&bandh=140&pincol=1`, { settings: { hideFixed: false }, timeoutMs: 90000 });
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [600]);
  const res = checkBands(img.cols[0], 140);
  if (res.problems.length || res.first !== 0 || res.last !== 59) throw new Error(`${res.problems.slice(0, 4).join("; ")} bands ${res.first}..${res.last}`);
  if (screens(r) > 16) throw new Error(`${screens(r)} screens for an 8400px page`);
});

test("short sticky sidebar is not treated as a header", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&rail=250`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { x: 10 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}`);
  if (screens(r) > 8) throw new Error(`${screens(r)} screens for a 3600px page`);
});

test("invisible sticky menu is not a bar", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&sticky=60&ghost=1`, { settings: { hideFixed: false } });
  const b = await bandsCheck(env, r, 1, { top: 60 });
  if (b.first !== 0 || b.last !== 899) throw new Error(`bands ${b.first}..${b.last}`);
  if (screens(r) > 8) throw new Error(`${screens(r)} screens for a 3600px page`);
});

test("fixed full-screen map behind the content stays (hide on)", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=900&map=1`, { settings: { hideFixed: true } });
  const png = expectOneCompletePng(r);
  const img = await decodeColumns(env, png, [10, 800]);
  const teal = img.cols[1].filter(([r, g, b]) => r === 0 && g === 128 && b === 128).length;
  if (teal < img.height * 0.9) throw new Error(`map in ${teal} of ${img.height} rows`);
  const res = checkBands(img.cols[0], 4);
  if (res.problems.length || res.last !== 899) throw new Error(res.problems.slice(0, 4).join("; "));
});

// --- robustness

test("tab closed mid-capture: what was captured is still saved", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=3000`, {
    settings: { hideFixed: false },
    during: async (page) => { await page.waitForTimeout(3500); await page.close(); },
  });
  const png = expectOneCompletePng(r);
  if (!/closed|switched/.test(r.result.stopReason || "")) throw new Error(`stop reason: ${r.result.stopReason}`);
  const img = await decodeColumns(env, png, [10]);
  const res = checkBands(img.cols[0], 4);
  if (res.first !== 0 || res.last < 200) throw new Error(`bands ${res.first}..${res.last}`);
});

test("cross-origin navigation mid-capture: what was captured is still saved", { dpr: 1 }, async (env, base) => {
  const other = base.replace("127.0.0.1", "localhost");
  const r = await capture(env, `${base}/bands.html?n=3000`, {
    settings: { hideFixed: false },
    during: async (page) => { await page.waitForTimeout(3500); await page.goto(`${other}/bands.html?n=50`); },
  });
  expectOneCompletePng(r);
  const txt = text(r.files, ".txt");
  if (!txt) throw new Error("no .txt saved");
  if (!/navigat|error|closed|switched/i.test(line(txt, "Stopped because") || "")) throw new Error(`stop reason: ${line(txt, "Stopped because")}`);
});

test("window resized mid-capture: saved with a reason", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=3000`, {
    settings: { hideFixed: false },
    during: async (page) => { await page.waitForTimeout(2500); await page.setViewportSize({ width: 700, height: 500 }); },
  });
  expectOneCompletePng(r);
  if (!/resized/.test(r.result.stopReason)) throw new Error(`stop reason: ${r.result.stopReason}`);
});

test("stop request ends a long wait quickly", { dpr: 1 }, async (env, base) => {
  let stoppedAt = 0;
  const r = await capture(env, `${base}/bands.html?n=3000`, {
    settings: { hideFixed: false, scrollDelay: 15000 },
    during: async (page, sw) => {
      await page.waitForTimeout(2000);
      // Send it the way the popup does, from an extension page.
      const ext = await env.context.newPage();
      await ext.goto(sw.url().replace("background.js", "options.html"));
      await page.bringToFront();
      stoppedAt = Date.now();
      await ext.evaluate(() => chrome.runtime.sendMessage({ type: "stop" }));
    },
  });
  expectOneCompletePng(r);
  const took = Date.now() - stoppedAt;
  if (took > 6000) throw new Error(`stop took ${took}ms`);
  if (r.result.stopReason !== "stopped by user") throw new Error(`stop reason: ${r.result.stopReason}`);
});

test("second start while one is running is refused", { dpr: 1 }, async (env, base) => {
  await capture(env, `${base}/bands.html?n=600`, {
    during: async (page, sw, ids) => {
      const err = await sw.evaluate((ids) => startCapture(ids.tabId, ids.windowId).then(() => null, (e) => e.message), ids);
      if (!/already running/.test(err || "")) throw new Error(`second start: ${err}`);
    },
  });
});

test("two starts in the same moment run only one capture", { dpr: 1 }, async (env, base) => {
  const page = env.context.pages()[0];
  await page.goto(`${base}/bands.html?n=300`);
  const out = await env.sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const a = startCapture(tab.id, tab.windowId).then(() => "ok", (e) => e.message);
    const b = startCapture(tab.id, tab.windowId).then(() => "ok", (e) => e.message);
    const res = await Promise.all([a, b]);
    while (job) await new Promise((r) => setTimeout(r, 200));
    return res;
  });
  if (out.filter((x) => x === "ok").length !== 1) throw new Error(`results: ${JSON.stringify(out)}`);
});

test("a page Chrome won't let extensions into fails at once", { dpr: 1 }, async (env) => {
  const page = env.context.pages()[0];
  await page.goto("chrome://version");
  const out = await env.sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const t0 = Date.now();
    const err = await startCapture(tab.id, tab.windowId).then(() => null, (e) => e.message);
    return { err, ms: Date.now() - t0, running: job !== null };
  });
  if (!out.err || out.running) throw new Error(JSON.stringify(out));
});

test("save folder with a trailing dot still saves", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=200`, { settings: { folder: "My shots. /CON/ok" } });
  expectOneCompletePng(r);
});

test("metadata .txt lists the files actually written", { dpr: 1 }, async (env, base) => {
  const r = await capture(env, `${base}/bands.html?n=200`, {});
  const txt = text(r.files, ".txt");
  const listed = line(txt, "Image file\\(s\\)");
  const png = pngs(r.files)[0];
  if (!listed || !png) throw new Error("missing files");
  // Under Playwright Chrome writes downloads under random names; the .txt
  // must name the file actually written, whatever it is.
  if (!listed.includes(png.saved.split(/[\\/]/).pop())) throw new Error(`.txt lists ${listed}, PNG saved as ${png.saved}`);
});

test("result survives a service-worker restart", { dpr: 1 }, async (env, base) => {
  await capture(env, `${base}/bands.html?n=200`, {});
  const stored = await env.sw.evaluate(() => chrome.storage.local.get(null));
  const last = stored.lastResult || (stored.history && stored.history[0]);
  if (!last || !last.ok) throw new Error(`nothing persisted: ${JSON.stringify(stored).slice(0, 300)}`);
});

(async () => {
  const filter = process.argv[2] || "";
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  let failed = 0;
  for (const t of TESTS.filter((x) => x.name.includes(filter))) {
    const env = await launch(t.opts);
    const t0 = Date.now();
    try {
      await t.fn(env, base);
      console.log(`PASS  ${t.name}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${t.name}\n    ${String(e.message || e).split("\n").join("\n    ")}`);
    } finally {
      await close(env);
    }
  }
  server.close();
  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
