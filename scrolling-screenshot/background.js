// Scrolling Screenshot - background service worker.
// Scrolls one tab slowly, grabs each screen with captureVisibleTab, stitches
// the screens into a PNG and saves it with a matching .txt metadata file.

importScripts("settings.js", "names.js");

// Chrome allows about 2 captureVisibleTab calls per second.
const MIN_CAPTURE_GAP_MS = 600;
// Chrome canvases top out at 32767px per side and ~268M pixels total.
// Stay well under both so encoding a PNG doesn't exhaust memory; anything
// taller is saved as numbered parts.
const MAX_PART_HEIGHT = 32000;
const MAX_PART_AREA = 100_000_000;
// Screens always overlap by at least this many CSS px, so rounding to device
// pixels can never open a gap between two of them.
const MIN_OVERLAP = 2;
// How many past captures are kept in chrome.storage.local for bug reports.
const HISTORY_SIZE = 20;

const NAVIGATED = "the page navigated to a new address (saved what was captured)";

let job = null; // the one capture that can run at a time
let lastResult = null;

// A planned early end (tab switched, page navigated, ...). Unlike an error,
// its message is the stop reason as is.
class Stop extends Error {}

// ---------------------------------------------------------------- messaging

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return false;
  if (msg.type === "start") {
    startCapture(msg.tabId, msg.windowId)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === "stop") {
    if (job) {
      job.stopRequested = true;
      if (job.wake) job.wake();
    }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "status") {
    if (job || lastResult) {
      sendResponse(publicStatus());
      return false;
    }
    // The worker may have been restarted since the last capture finished.
    chrome.storage.local.get("lastResult").then(
      (s) => { lastResult = lastResult || s.lastResult || null; sendResponse(publicStatus()); },
      () => sendResponse(publicStatus())
    );
    return true;
  }
  return false;
});

function publicStatus() {
  if (!job) return { running: false, last: lastResult };
  return {
    running: true,
    tabId: job.tabId,
    frames: job.frames.length,
    capturedPx: job.coveredPx,
    maxLength: job.settings.maxLength,
    phase: job.phase,
    stopRequested: job.stopRequested
  };
}

// Keeps the result for the popup and a short history for bug reports, in
// storage so both survive the service worker being stopped.
async function recordResult(result) {
  lastResult = result;
  try {
    const { history = [] } = await chrome.storage.local.get("history");
    await chrome.storage.local.set({ lastResult: result, history: [result, ...history].slice(0, HISTORY_SIZE) });
  } catch (e) {
    console.error(e);
  }
}

function setBadge(text, color) {
  chrome.action.setBadgeText({ text });
  if (color) chrome.action.setBadgeBackgroundColor({ color });
}

// ---------------------------------------------------------------- capture

async function startCapture(tabId, windowId) {
  if (job) throw new Error("A capture is already running.");
  // Take the slot before the first await, so two quick clicks can't start
  // two captures.
  job = {
    tabId, windowId, settings: { maxLength: 0 },
    frames: [], log: [], coveredPx: 0, phase: "starting",
    stopRequested: false, startedAt: new Date(), lastCaptureAt: 0
  };
  try {
    const settings = await getSettings();
    settings.scrollDelay = Math.min(20000, Math.max(MIN_CAPTURE_GAP_MS, Number(settings.scrollDelay) || 1500));
    settings.maxLength = Math.max(500, Number(settings.maxLength) || 20000);
    settings.scrollOverlap = Math.max(0, Number(settings.scrollOverlap) || 0);
    settings.endRetries = Math.max(0, Number(settings.endRetries) || 0);
    job.settings = settings;
    // Fail now, while the popup is still waiting for an answer, if Chrome
    // won't let the extension into this page (chrome:// pages, the Web Store).
    job.page = await inject(tabId, pagePrepare, [settings.startAtTop]);
  } catch (e) {
    job = null;
    recordResult({ ok: false, error: String(e.message || e), at: Date.now() });
    throw e;
  }
  setBadge("0%", "#1a73e8");

  // Run the capture without blocking the popup's response.
  runCapture().catch((e) => {
    console.error(e);
    recordResult({
      ok: false, error: String(e.message || e), at: Date.now(),
      url: job && job.page && job.page.url, version: chrome.runtime.getManifest().version
    });
    setBadge("ERR", "#d93025");
  }).finally(() => { job = null; });
}

async function runCapture() {
  const { tabId, settings, page } = job;
  job.zoom = await chrome.tabs.getZoom(tabId).catch(() => null);

  let stopReason = "";
  try {
    await pause(settings.startAtTop ? settings.scrollDelay : 300);
    let state = await readState();
    job.start = state;
    const startPos = state.pos;
    const clip0Top = state.clip.top;
    const overlap = Math.max(MIN_OVERLAP, settings.scrollOverlap);

    while (true) {
      job.phase = "capturing";
      const blob = await captureScreen();
      // The first screen is kept whole. After that only the scrolling area
      // changes (the whole window, or the inner panel the page scrolls in),
      // minus any bar stuck to its top or bottom edge.
      const first = job.frames.length === 0;
      const clip = first ? { top: 0, left: 0, width: state.view.width, height: state.view.height } : state.clip;
      // Added to a y position on screen, gives its y in the image (CSS px).
      // Uses the panel's first position, so a header that collapses while
      // scrolling doesn't shift what comes after it.
      const shift = clip0Top + (state.pos - startPos) - state.clip.top;
      job.frames.push({
        blob, shift,
        left: clip.left, width: clip.width, top: clip.top, bottom: clip.top + clip.height,
        cutTop: first ? 0 : state.topBar, cutBottom: state.bottomBar
      });
      job.log.push({ at: Date.now(), pos: state.pos, scrollHeight: state.scrollHeight, url: state.url, topBar: state.topBar, bottomBar: state.bottomBar });
      const bottom = shift + clip.top + clip.height;
      job.coveredPx = Math.min(settings.maxLength, Math.max(job.coveredPx, bottom));
      setBadge(Math.min(99, Math.floor((job.coveredPx / settings.maxLength) * 100)) + "%");

      if (bottom >= settings.maxLength) { stopReason = "reached the length limit"; break; }
      if (job.stopRequested) { stopReason = "stopped by user"; break; }

      // Run every time: banners and pop-ups often appear part way down.
      if (settings.hideFixed) {
        const h = await inject(tabId, pageHideFixed, []);
        if (h.lost) throw new Stop(NAVIGATED);
        job.hidden = h;
      }

      // Scroll so the next screen's first clean row (below any bar at the
      // top) overlaps the last clean row of this one, then give the page
      // time to load more content. Positions are scroll offsets, CSS px.
      job.phase = "waiting for page";
      const reach = state.pos + state.clip.height - state.bottomBar - overlap;
      const target = Math.max(state.pos + 50, reach - state.topBar);
      let next = await scrollAndRead(target, settings.scrollDelay);

      // At the bottom: wait a few more times in case the feed is still loading.
      let retries = 0;
      while (next.pos <= state.pos + 0.5 && retries < settings.endRetries && !job.stopRequested) {
        retries++;
        next = await scrollAndRead(target, settings.scrollDelay);
      }
      if (job.stopRequested) { stopReason = "stopped by user"; break; }
      if (next.pos <= state.pos + 0.5) { stopReason = "reached the end of the page"; break; }

      // A bar that appeared or grew while scrolling would hide rows no screen
      // has shown yet: scroll back until they're below it.
      for (let k = 0; k < 2 && next.pos + next.topBar > reach + 0.5; k++) {
        const back = await scrollAndRead(Math.max(state.pos + 1, reach - next.topBar), 300);
        if (back.pos <= state.pos + 0.5) break;
        next = back;
      }

      const s0 = job.start;
      if (next.innerWidth !== s0.innerWidth || next.innerHeight !== s0.innerHeight || Math.abs(next.dpr - s0.dpr) > 0.001) {
        throw new Stop("the window was resized or zoomed (saved what was captured)");
      }
      state = next;
    }
  } catch (e) {
    if (e instanceof Stop) {
      stopReason = e.message;
    } else {
      console.error(e);
      job.error = String(e.message || e);
      stopReason = `${describeError(e)} (saved what was captured)`;
    }
  } finally {
    job.endState = await inject(tabId, pageRestore, [page.startPos]).catch(() => null);
  }

  if (!job.frames.length) {
    throw new Error(job.error ? `Nothing was captured: ${job.error}` : `Nothing was captured (${stopReason}).`);
  }

  job.phase = "saving";
  setBadge("...", "#1a73e8");
  const files = await stitchAndSave(stopReason);
  await recordResult({
    ok: true, files, stopReason, at: Date.now(), url: page.url, screens: job.frames.length,
    error: job.error || null, version: chrome.runtime.getManifest().version
  });
  setBadge("OK", "#188038");
  setTimeout(() => { if (!job) setBadge(""); }, 5000);
}

// Turns the errors Chrome gives when a tab goes away into words.
function describeError(e) {
  const m = String((e && e.message) || e);
  if (/No tab with id|tab was closed/i.test(m)) return "the tab was closed";
  if (/Cannot access|cannot be scripted|Frame with ID \d+ (was removed|is showing error page)|error page/i.test(m)) {
    return "the page navigated away or can no longer be read";
  }
  return "error: " + m;
}

// Returns why the capture can't continue on this tab, or "".
async function tabProblem() {
  const tab = await chrome.tabs.get(job.tabId).catch(() => null);
  if (!tab) return "the tab was closed (saved what was captured)";
  if (!tab.active || tab.windowId !== job.windowId) return "the tab was switched (saved what was captured)";
  const win = await chrome.windows.get(job.windowId).catch(() => null);
  if (win && win.state === "minimized") return "the window was minimized (saved what was captured)";
  return "";
}

async function readState() {
  const s = await inject(job.tabId, pageScrollState, []);
  if (s.lost) throw new Stop(NAVIGATED);
  return s;
}

async function scrollAndRead(y, delay) {
  const r = await inject(job.tabId, pageScrollTo, [y]);
  if (r.lost) throw new Stop(NAVIGATED);
  await pause(delay);
  return readState();
}

async function captureScreen() {
  const wait = job.lastCaptureAt + MIN_CAPTURE_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  // Checked right before capturing: captureVisibleTab takes whatever tab is
  // in front, and only the tab the capture started on may be captured.
  const why = await tabProblem();
  if (why) throw new Stop(why);
  let dataUrl;
  for (let attempt = 0; ; attempt++) {
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(job.windowId, { format: "png" });
      break;
    } catch (e) {
      // Quota errors are transient; anything else ends the capture.
      if (attempt < 3 && /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(String(e.message))) {
        await sleep(1000);
        continue;
      }
      throw e;
    }
  }
  job.lastCaptureAt = Date.now();
  return (await fetch(dataUrl)).blob();
}

// ---------------------------------------------------------------- stitching

async function stitchAndSave(stopReason) {
  const { frames, settings, page } = job;
  const view = job.start.view;
  const first = await createImageBitmap(frames[0].blob);
  // Device pixels per CSS pixel (display scaling times zoom). The screenshot
  // also covers the scrollbars, so measure it against innerWidth; trust
  // devicePixelRatio unless the two clearly disagree.
  const measured = first.width / page.innerWidth;
  const scale = page.dpr > 0 && Math.abs(measured - page.dpr) / page.dpr <= 0.02 ? page.dpr : measured;
  const width = Math.min(first.width, Math.round(view.width * scale));
  first.close();

  // Rows of each screen that go into the image, in screen CSS px. The first
  // screen is kept whole; later ones leave out bars stuck to the top, and all
  // but the last leave out bars stuck to the bottom.
  const last = frames.length - 1;
  const rows = frames.map((f, i) => ({
    top: f.top + f.cutTop,
    bottom: i === 0 || i === last ? f.bottom : f.bottom - f.cutBottom
  }));
  const cssHeight = Math.min(settings.maxLength, Math.max(...frames.map((f, i) => f.shift + rows[i].bottom)));
  const totalHeight = Math.round(cssHeight * scale);
  const partHeight = Math.min(MAX_PART_HEIGHT, Math.floor(MAX_PART_AREA / width));
  const partCount = Math.ceil(totalHeight / partHeight);

  const folder = sanitizeFolder(settings.folder);
  const base = fileBase(page.url, job.startedAt);
  const saved = [];

  for (let p = 0; p < partCount; p++) {
    const top = p * partHeight;
    const h = Math.min(partHeight, totalHeight - top);
    const canvas = new OffscreenCanvas(width, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, h);
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      // Round the edges, not the sizes, and move every row by the same whole
      // number of device px, so neighbouring screens meet exactly.
      const sx = Math.round(f.left * scale);
      const sy = Math.round(rows[i].top * scale);
      const dy = sy + Math.round(f.shift * scale);
      let sw = Math.min(width, Math.round((f.left + f.width) * scale)) - sx;
      let sh = Math.round(rows[i].bottom * scale) - sy;
      if (dy + sh <= top || dy >= top + h || sw <= 0 || sh <= 0) continue;
      const bmp = await createImageBitmap(f.blob);
      sw = Math.min(sw, bmp.width - sx);
      sh = Math.min(sh, bmp.height - sy);
      if (sw > 0 && sh > 0) ctx.drawImage(bmp, sx, sy, sw, sh, sx, dy - top, sw, sh);
      bmp.close();
    }
    const png = await canvas.convertToBlob({ type: "image/png" });
    const name = partCount > 1 ? `${base}_part${p + 1}.png` : `${base}.png`;
    saved.push(await download(png, folder, name));
  }

  const txt = buildMetadata({ stopReason, width, totalHeight, cssHeight, scale, measured, saved, partCount });
  saved.push(await download(new Blob([txt], { type: "text/plain" }), folder, `${base}.txt`));
  return saved.map((s) => s.path);
}

// Saves a blob and waits until Chrome has written it. Returns the name Chrome
// actually used (it adds " (1)" when the name is taken).
async function download(blob, folder, name) {
  // Service workers have no URL.createObjectURL, so hand Chrome a data URL.
  const url = `data:${blob.type};base64,${await blobToBase64(blob)}`;
  let id;
  if (folder && !job.folderRejected) {
    try {
      id = await startDownload(url, folder + name);
    } catch (e) {
      // Chrome rejects some folder names only at this point. Save into
      // Downloads itself rather than lose the capture.
      if (!/invalid filename/i.test(String(e.message))) throw e;
      job.folderRejected = true;
    }
  }
  if (id == null) id = await startDownload(url, name);
  const item = await downloadFinished(id);
  const actual = item.filename.split(/[\\/]/).pop();
  return { name: actual, path: (job.folderRejected ? "" : folder) + actual, bytes: item.fileSize > 0 ? item.fileSize : blob.size };
}

function startDownload(url, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" }, (id) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(id);
    });
  });
}

function downloadFinished(id) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      chrome.downloads.onChanged.removeListener(onChanged);
      fn(value);
    };
    const check = async () => {
      const [item] = await chrome.downloads.search({ id });
      if (!item) finish(reject, new Error("The download was removed before it finished."));
      else if (item.state === "complete") finish(resolve, item);
      else if (item.state === "interrupted") finish(reject, new Error(`Saving ${item.filename || "the file"} failed (${item.error || "interrupted"}).`));
    };
    const onChanged = (delta) => { if (delta.id === id && delta.state) check(); };
    // Listen first: a small data URL can finish before search() returns.
    chrome.downloads.onChanged.addListener(onChanged);
    check();
  });
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// Page text goes into the .txt on its own line: drop line breaks and other
// control characters so a page can't add lines of its own.
function clean(s) {
  return String(s == null ? "" : s).replace(/[\x00-\x1f\x7f]+/g, " ").slice(0, 2000);
}

function buildMetadata({ stopReason, width, totalHeight, cssHeight, scale, measured, saved, partCount }) {
  const { page, settings, frames, startedAt, endState, zoom, hidden, log } = job;
  const finishedAt = new Date();
  const lines = [
    "Scrolling Screenshot - capture metadata",
    "=======================================",
    "",
    "[Page]",
    `URL: ${clean(page.url)}`,
    `Title: ${clean(page.title)}`,
    `Referrer: ${clean(page.referrer) || "(none)"}`,
    `Page height at start: ${page.scrollHeight}px`,
    `Page height at end: ${endState ? endState.scrollHeight + "px" : "unknown"}`,
    `URL at end: ${endState ? clean(endState.url) : "unknown (the page could not be read at the end)"}`,
    "",
    "[Capture]",
    `Started: ${startedAt.toISOString()} (local: ${startedAt.toString()})`,
    `Finished: ${finishedAt.toISOString()} (local: ${finishedAt.toString()})`,
    `Duration: ${((finishedAt - startedAt) / 1000).toFixed(1)}s`,
    `Stopped because: ${clean(stopReason)}`
  ];
  if (job.error) lines.push(`Error: ${clean(job.error)}`);
  lines.push(
    `Scrolled: ${clean(page.scrollTarget)}`,
    `Screens captured: ${frames.length}`,
    `Captured height: ${Math.round(cssHeight)} CSS px`,
    `Image size: ${width} x ${totalHeight} px${partCount > 1 ? ` (split into ${partCount} parts)` : ""}`,
    `Image file(s): ${saved.map((s) => s.name).join(", ")}`,
    `Saved in: ${job.folderRejected ? "Downloads (Chrome refused the save folder name)" : "Downloads/" + sanitizeFolder(settings.folder)}`,
    `Fixed elements hidden: ${hidden ? `${hidden.hidden} (${hidden.keptLarge} page-sized ones left visible)` : "none (setting off)"}`,
    "",
    "[Browser]",
    `User agent: ${page.userAgent}`,
    `Browser brands: ${page.brands || "unknown"}`,
    `Platform: ${page.platform}`,
    `Language: ${page.language} (${page.languages})`,
    `Time zone: ${page.timeZone}`,
    `Viewport: ${page.innerWidth} x ${page.innerHeight} CSS px (${job.start.view.width} x ${job.start.view.height} without scrollbars)`,
    `Device pixel ratio: ${page.dpr} (capture scale ${scale.toFixed(3)}, measured ${measured.toFixed(3)})`,
    `Page zoom: ${zoom != null ? Math.round(zoom * 100) + "%" : "unknown"}`,
    `Screen: ${page.screenWidth} x ${page.screenHeight} (available ${page.availWidth} x ${page.availHeight}), ${page.colorDepth}-bit color`,
    `Online: ${page.online}`,
    `Extension version: ${chrome.runtime.getManifest().version}`,
    "",
    "[Settings used]",
    `Max length: ${settings.maxLength}px`,
    `Scroll delay: ${settings.scrollDelay}ms`,
    `Scroll overlap: ${settings.scrollOverlap}px (at least ${MIN_OVERLAP}px is always used)`,
    `Start at top: ${settings.startAtTop}`,
    `Hide fixed banners and pop-ups after the first screen: ${settings.hideFixed}`,
    `Extra waits at page end: ${settings.endRetries}`,
    "",
    "[Screens]",
    "#   time     scroll px  page height  top bar  bottom bar  URL"
  );
  let lastUrl = page.url;
  log.forEach((e, i) => {
    const url = e.url !== lastUrl ? clean(e.url) : "";
    lastUrl = e.url;
    lines.push([
      String(i + 1).padEnd(3),
      `+${((e.at - startedAt) / 1000).toFixed(1)}s`.padEnd(8),
      String(Math.round(e.pos)).padStart(9),
      String(e.scrollHeight).padStart(12),
      String(Math.round(e.topBar)).padStart(8),
      String(Math.round(e.bottomBar)).padStart(11),
      url ? " " + url : ""
    ].join(" ").trimEnd());
  });
  lines.push("");
  return lines.join("\r\n");
}

// ---------------------------------------------------------------- helpers

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Like sleep, but "Stop and save" cuts it short.
function pause(ms) {
  return new Promise((resolve) => {
    if (!job || job.stopRequested) { resolve(); return; }
    const done = () => { clearTimeout(timer); if (job && job.wake === done) job.wake = null; resolve(); };
    const timer = setTimeout(done, ms);
    job.wake = done;
  });
}

// Every page-side function returns an object, so a missing result means the
// page went away under us.
async function inject(tabId, func, args) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  if (!res || res.result == null) throw new Error("The page stopped responding to the extension.");
  return res.result;
}

// ---------------------------------------------------------------- page side
// These functions are serialized and run inside the captured tab.

function pagePrepare(startAtTop) {
  const root = document.documentElement;
  const vw = window.innerWidth, vh = window.innerHeight;
  const instant = (el, top) =>
    (el || window).scrollTo({ top, left: el ? el.scrollLeft : window.scrollX, behavior: "instant" });
  const posOf = (el) => (el ? el.scrollTop : window.scrollY);
  // Nudge by 1px and back to see whether something really scrolls.
  const canScroll = (el) => {
    const before = posOf(el);
    instant(el, before > 0 ? before - 1 : before + 1);
    const moved = posOf(el) !== before;
    instant(el, before);
    return moved;
  };
  const visibleArea = (el) => {
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, vw) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? w * h : 0;
  };
  const scrollsY = (el) => /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY);

  // An earlier capture that never finished may have left elements hidden.
  const old = window.__scrollShot;
  if (old && old.hidden) {
    for (const [h, v, p] of old.hidden) {
      if (v) h.style.setProperty("visibility", v, p); else h.style.removeProperty("visibility");
    }
  }

  // Many sites (web apps, some social feeds) lock the window and scroll an
  // inner panel instead. Find the biggest visible panel that scrolls.
  const winScrollEl = document.scrollingElement || root;
  const winRange = winScrollEl.scrollHeight - vh;
  const winScrolls = winRange > 10 && canScroll(null);
  let best = null, bestArea = 0;
  for (const el of document.querySelectorAll("body, body *")) {
    if (el === winScrollEl || el.scrollHeight - el.clientHeight < 20) continue;
    if (!scrollsY(el)) continue;
    const area = visibleArea(el);
    if (area > bestArea && canScroll(el)) { best = el; bestArea = area; }
  }
  const panelWins = best && bestArea > 0.25 * vw * vh &&
    (!winScrolls || (winRange < vh / 2 && best.scrollHeight - best.clientHeight > winRange));
  const target = panelWins ? best : null;

  // Feeds like LinkedIn re-render and can swap the panel for a new element
  // mid-capture, so remember how to find it again: the same id, or else the
  // biggest visible scrolling element with the same tag.
  const targetId = target && target.id;
  const targetTag = target && target.tagName;
  const getTarget = function () {
    if (!this.target || this.target.isConnected) return this.target;
    let found = targetId ? document.getElementById(targetId) : null;
    if (!found) {
      let most = 0;
      for (const el of document.getElementsByTagName(targetTag)) {
        if (el.scrollHeight - el.clientHeight < 20 || !scrollsY(el)) continue;
        const area = visibleArea(el);
        if (area > most) { most = area; found = el; }
      }
    }
    if (found) this.target = found;
    return this.target;
  };
  window.__scrollShot = {
    prevBehavior: [root.style.getPropertyValue("scroll-behavior"), root.style.getPropertyPriority("scroll-behavior")],
    hidden: [], target, getTarget
  };
  root.style.setProperty("scroll-behavior", "auto", "important");
  const describe = (el) => {
    let d = el.tagName.toLowerCase();
    if (el.id) d += "#" + el.id;
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
    return cls ? d + "." + cls : d;
  };
  const info = {
    url: location.href,
    title: document.title,
    referrer: document.referrer,
    startPos: posOf(target),
    scrollTarget: target ? `inner panel <${describe(target)}>` : (winScrolls ? "whole window" : "whole window (page did not appear scrollable)"),
    scrollHeight: target ? target.scrollHeight : Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0),
    innerWidth: vw,
    innerHeight: vh,
    dpr: window.devicePixelRatio,
    userAgent: navigator.userAgent,
    brands: navigator.userAgentData ? navigator.userAgentData.brands.map((b) => `${b.brand} ${b.version}`).join(", ") : "",
    platform: (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform,
    language: navigator.language,
    languages: (navigator.languages || []).join(", "),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    screenWidth: screen.width, screenHeight: screen.height,
    availWidth: screen.availWidth, availHeight: screen.availHeight,
    colorDepth: screen.colorDepth,
    online: navigator.onLine
  };
  if (startAtTop) instant(target, 0);
  return info;
}

function pageScrollState() {
  const st = window.__scrollShot;
  // A new document has no capture state: the tab navigated.
  if (!st) return { lost: true };
  const root = document.documentElement;
  // The viewport without scrollbars (quirks-mode pages report it on body).
  const vp = document.compatMode === "BackCompat" && document.body ? document.body : root;
  const vw = Math.min(window.innerWidth, vp.clientWidth || window.innerWidth);
  const vh = Math.min(window.innerHeight, vp.clientHeight || window.innerHeight);
  const el = st.getTarget();
  let pos, clip, scrollHeight;
  if (!el) {
    pos = window.scrollY;
    clip = { top: 0, left: 0, width: vw, height: vh };
    scrollHeight = Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0);
  } else {
    // The panel's visible content box (no borders or scrollbar), kept inside the viewport.
    const r = el.getBoundingClientRect();
    const top = Math.max(0, r.top + el.clientTop), left = Math.max(0, r.left + el.clientLeft);
    const bottom = Math.min(vh, r.top + el.clientTop + el.clientHeight);
    const right = Math.min(vw, r.left + el.clientLeft + el.clientWidth);
    pos = el.scrollTop;
    clip = { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
    scrollHeight = el.scrollHeight;
  }

  // Bars stuck to the top or bottom edge of the scrolling area (site headers,
  // cookie bars, sticky table headings) cover page content, so later screens
  // leave those rows out. Probe a few points along each edge for a fixed or
  // sticky element, then look just past it for another one stacked on it.
  const barOf = (hit) => {
    let found = null;
    for (let e = hit; e && e !== root && e !== document.body; e = e.parentElement) {
      if (el && (e === el || e.contains(el))) break;
      const p = getComputedStyle(e).position;
      if (p === "fixed" || p === "sticky") found = e;
    }
    return found;
  };
  const xs = [0.05, 0.25, 0.5, 0.75, 0.95].map((f) => clip.left + clip.width * f);
  const cover = (fromTop) => {
    let c = 0;
    for (let pass = 0; pass < 3; pass++) {
      const y = fromTop ? clip.top + c + 1 : clip.top + clip.height - c - 1;
      let reach = c;
      for (const x of xs) {
        const bar = barOf(document.elementFromPoint(x, y));
        if (!bar) continue;
        const r = bar.getBoundingClientRect();
        // A floating button or a page-sized layer is not a bar.
        if (r.width < clip.width * 0.3 || r.height > clip.height * 0.5) continue;
        reach = Math.max(reach, fromTop ? r.bottom - clip.top : clip.top + clip.height - r.top);
      }
      if (reach <= c) break;
      c = reach;
    }
    return Math.max(0, Math.min(c, clip.height * 0.4));
  };

  return {
    pos, clip, scrollHeight,
    topBar: cover(true),
    bottomBar: cover(false),
    view: { width: vw, height: vh },
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    dpr: window.devicePixelRatio,
    url: location.href
  };
}

function pageScrollTo(y) {
  const st = window.__scrollShot;
  if (!st) return { lost: true };
  const el = st.getTarget();
  if (el) el.scrollTo({ top: y, left: el.scrollLeft, behavior: "instant" });
  else window.scrollTo({ top: y, left: window.scrollX, behavior: "instant" });
  return { ok: true };
}

// Hides fixed elements (chat buttons, cookie bars, pop-ups) so they don't
// repeat down the image. Sticky elements stay: they are part of the content,
// and pageScrollState already leaves them out where they stick to an edge.
function pageHideFixed() {
  const st = window.__scrollShot;
  if (!st) return { lost: true };
  const target = st.getTarget();
  const pageSized = 0.8 * window.innerWidth * window.innerHeight;
  st.done = st.done || new WeakSet();
  st.keptLarge = st.keptLarge || 0;
  for (const el of document.querySelectorAll("body *")) {
    if (st.done.has(el)) continue;
    // Never hide the panel being captured or anything wrapping it.
    if (target && el.contains(target)) continue;
    if (getComputedStyle(el).position !== "fixed") continue;
    st.done.add(el);
    // Hiding a page-sized fixed element can blank the whole page (some
    // sites put all their content in one), so leave those alone.
    const r = el.getBoundingClientRect();
    if (r.width * r.height >= pageSized) { st.keptLarge++; continue; }
    st.hidden.push([el, el.style.getPropertyValue("visibility"), el.style.getPropertyPriority("visibility")]);
    el.style.setProperty("visibility", "hidden", "important");
  }
  return { hidden: st.hidden.length, keptLarge: st.keptLarge };
}

function pageRestore(startPos) {
  const st = window.__scrollShot;
  const root = document.documentElement;
  const el = st && st.getTarget();
  const endHeight = el ? el.scrollHeight : Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0);
  if (st) {
    for (const [h, v, p] of st.hidden) {
      if (v) h.style.setProperty("visibility", v, p); else h.style.removeProperty("visibility");
    }
    const [v, p] = st.prevBehavior;
    if (v) root.style.setProperty("scroll-behavior", v, p); else root.style.removeProperty("scroll-behavior");
    delete window.__scrollShot;
    if (el) el.scrollTo({ top: startPos, left: el.scrollLeft, behavior: "instant" });
    else window.scrollTo({ top: startPos, left: window.scrollX, behavior: "instant" });
  }
  return { scrollHeight: endHeight, url: location.href };
}
