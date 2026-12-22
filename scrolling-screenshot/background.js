// Scrolling Screenshot - background service worker.
// Scrolls one tab slowly, grabs each screen with captureVisibleTab, stitches
// the screens into a PNG and saves it with a matching .txt metadata file.

importScripts("settings.js");

// Chrome allows about 2 captureVisibleTab calls per second.
const MIN_CAPTURE_GAP_MS = 600;
// Chrome canvases top out at 32767px per side and ~268M pixels total.
// Stay well under both so encoding a PNG doesn't exhaust memory; anything
// taller is saved as numbered parts.
const MAX_PART_HEIGHT = 32000;
const MAX_PART_AREA = 100_000_000;

let job = null; // the one capture that can run at a time

// ---------------------------------------------------------------- messaging

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "start") {
    startCapture(msg.tabId, msg.windowId)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === "stop") {
    if (job) job.stopRequested = true;
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === "status") {
    sendResponse(publicStatus());
    return false;
  }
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

let lastResult = null;

function setBadge(text, color) {
  chrome.action.setBadgeText({ text });
  if (color) chrome.action.setBadgeBackgroundColor({ color });
}

// ---------------------------------------------------------------- capture

async function startCapture(tabId, windowId) {
  if (job) throw new Error("A capture is already running.");
  const settings = await getSettings();
  settings.scrollDelay = Math.min(20000, Math.max(MIN_CAPTURE_GAP_MS, Number(settings.scrollDelay) || 1500));
  settings.maxLength = Math.max(500, Number(settings.maxLength) || 20000);
  settings.scrollOverlap = Math.max(0, Number(settings.scrollOverlap) || 0);
  settings.endRetries = Math.max(0, Number(settings.endRetries) || 0);

  job = {
    tabId, windowId, settings,
    frames: [], coveredPx: 0, phase: "starting",
    stopRequested: false, startedAt: new Date(), lastCaptureAt: 0
  };
  setBadge("0%", "#1a73e8");

  // Run the capture without blocking the popup's response.
  runCapture().catch((e) => {
    console.error(e);
    lastResult = { ok: false, error: String(e.message || e), at: Date.now() };
    setBadge("ERR", "#d93025");
  }).finally(() => { job = null; });
}

async function runCapture() {
  const { tabId, settings } = job;

  const page = await inject(tabId, pagePrepare, [settings.startAtTop]);
  job.page = page;
  job.zoom = await chrome.tabs.getZoom(tabId).catch(() => null);
  await sleep(settings.startAtTop ? settings.scrollDelay : 300);

  let stopReason = "";
  let state = await inject(tabId, pageScrollState, []);
  const startPos = state.pos;
  const fullView = { top: 0, left: 0, width: page.innerWidth, height: page.innerHeight };
  let fixedHidden = false;

  try {
    while (true) {
      // Only the tab the capture started on is ever captured.
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || !tab.active || tab.windowId !== job.windowId) {
        stopReason = "tab was switched or closed (saved what was captured)";
        break;
      }

      job.phase = "capturing";
      const blob = await captureScreen();
      // The first screen is kept whole. After that only the scrolling area
      // changes (the whole window, or the inner panel the page scrolls in).
      const clip = job.frames.length === 0 ? fullView : state.clip;
      const out = clip.top + (state.pos - startPos); // where it lands in the image, CSS px
      job.frames.push({ out, clip, blob });
      const bottom = out + clip.height;
      job.coveredPx = Math.min(settings.maxLength, Math.max(job.coveredPx, bottom));
      setBadge(Math.min(99, Math.floor((job.coveredPx / settings.maxLength) * 100)) + "%");

      if (bottom >= settings.maxLength) { stopReason = "reached the length limit"; break; }
      if (job.stopRequested) { stopReason = "stopped by user"; break; }

      if (settings.hideFixed && !fixedHidden) {
        await inject(tabId, pageHideFixed, []);
        fixedHidden = true;
      }

      // Scroll one screen, then give the page time to load more content.
      job.phase = "waiting for page";
      const step = Math.max(50, state.clip.height - settings.scrollOverlap);
      const target = state.pos + step;
      await inject(tabId, pageScrollTo, [target]);
      await sleep(settings.scrollDelay);
      let next = await inject(tabId, pageScrollState, []);

      // At the bottom: wait a few more times in case the feed is still loading.
      let retries = 0;
      while (next.pos <= state.pos && retries < settings.endRetries && !job.stopRequested) {
        retries++;
        await inject(tabId, pageScrollTo, [target]);
        await sleep(settings.scrollDelay);
        next = await inject(tabId, pageScrollState, []);
      }
      if (next.pos <= state.pos) {
        stopReason = job.stopRequested ? "stopped by user" : "reached the end of the page";
        break;
      }
      state = next;
    }
  } finally {
    const endState = await inject(tabId, pageRestore, [page.startPos]).catch(() => null);
    job.endState = endState;
  }

  job.phase = "saving";
  setBadge("...", "#1a73e8");
  const files = await stitchAndSave(stopReason);
  lastResult = { ok: true, files, stopReason, at: Date.now() };
  setBadge("OK", "#188038");
  setTimeout(() => { if (!job) setBadge(""); }, 5000);
}

async function captureScreen() {
  const wait = job.lastCaptureAt + MIN_CAPTURE_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  let dataUrl;
  for (let attempt = 0; ; attempt++) {
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(job.windowId, { format: "png" });
      break;
    } catch (e) {
      // Quota errors are transient; anything else is fatal.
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
  const first = await createImageBitmap(frames[0].blob);
  // Device pixels per CSS pixel (accounts for display scaling and zoom).
  const scale = first.width / page.innerWidth;
  const width = first.width;
  first.close();

  const cssHeight = Math.min(settings.maxLength, Math.max(...frames.map((f) => f.out + f.clip.height)));
  const totalHeight = Math.round(cssHeight * scale);
  const partHeight = Math.min(MAX_PART_HEIGHT, Math.floor(MAX_PART_AREA / width));
  const partCount = Math.ceil(totalHeight / partHeight);

  const base = `${sanitizeFolder(settings.folder)}${fileBase(page.url, job.startedAt)}`;
  const pngNames = [];

  for (let p = 0; p < partCount; p++) {
    const top = p * partHeight;
    const h = Math.min(partHeight, totalHeight - top);
    const canvas = new OffscreenCanvas(width, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, h);
    for (const f of frames) {
      const fy = Math.round(f.out * scale);
      const sx = Math.round(f.clip.left * scale), sy = Math.round(f.clip.top * scale);
      const sw = Math.round(f.clip.width * scale), sh = Math.round(f.clip.height * scale);
      if (fy + sh <= top || fy >= top + h || sw <= 0 || sh <= 0) continue;
      const bmp = await createImageBitmap(f.blob);
      ctx.drawImage(bmp, sx, sy, sw, sh, sx, fy - top, sw, sh);
      bmp.close();
    }
    const png = await canvas.convertToBlob({ type: "image/png" });
    const name = partCount > 1 ? `${base}_part${p + 1}.png` : `${base}.png`;
    await download(png, name);
    pngNames.push(name);
  }

  const txtName = `${base}.txt`;
  const txt = buildMetadata({ stopReason, width, totalHeight, cssHeight, scale, pngNames, partCount });
  await download(new Blob([txt], { type: "text/plain" }), txtName);
  return [...pngNames, txtName];
}

async function download(blob, filename) {
  // Service workers have no URL.createObjectURL, so hand Chrome a data URL.
  const url = `data:${blob.type};base64,${await blobToBase64(blob)}`;
  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" }, (id) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(id);
    });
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

function buildMetadata({ stopReason, width, totalHeight, cssHeight, scale, pngNames, partCount }) {
  const { page, settings, frames, startedAt, endState, zoom } = job;
  const finishedAt = new Date();
  const lines = [
    "Scrolling Screenshot - capture metadata",
    "=======================================",
    "",
    "[Page]",
    `URL: ${page.url}`,
    `Title: ${page.title}`,
    `Referrer: ${page.referrer || "(none)"}`,
    `Page height at start: ${page.scrollHeight}px`,
    `Page height at end: ${endState ? endState.scrollHeight + "px" : "unknown"}`,
    "",
    "[Capture]",
    `Started: ${startedAt.toISOString()} (local: ${startedAt.toString()})`,
    `Finished: ${finishedAt.toISOString()} (local: ${finishedAt.toString()})`,
    `Duration: ${((finishedAt - startedAt) / 1000).toFixed(1)}s`,
    `Stopped because: ${stopReason}`,
    `Scrolled: ${page.scrollTarget}`,
    `Screens captured: ${frames.length}`,
    `Captured height: ${Math.round(cssHeight)} CSS px`,
    `Image size: ${width} x ${totalHeight} px${partCount > 1 ? ` (split into ${partCount} parts)` : ""}`,
    `Image file(s): ${pngNames.map((n) => n.split("/").pop()).join(", ")}`,
    "",
    "[Browser]",
    `User agent: ${page.userAgent}`,
    `Browser brands: ${page.brands || "unknown"}`,
    `Platform: ${page.platform}`,
    `Language: ${page.language} (${page.languages})`,
    `Time zone: ${page.timeZone}`,
    `Viewport: ${page.innerWidth} x ${page.innerHeight} CSS px`,
    `Device pixel ratio: ${page.dpr} (capture scale ${scale.toFixed(3)})`,
    `Page zoom: ${zoom != null ? Math.round(zoom * 100) + "%" : "unknown"}`,
    `Screen: ${page.screenWidth} x ${page.screenHeight} (available ${page.availWidth} x ${page.availHeight}), ${page.colorDepth}-bit color`,
    `Online: ${page.online}`,
    `Extension version: ${chrome.runtime.getManifest().version}`,
    "",
    "[Settings used]",
    `Max length: ${settings.maxLength}px`,
    `Scroll delay: ${settings.scrollDelay}ms`,
    `Scroll overlap: ${settings.scrollOverlap}px`,
    `Start at top: ${settings.startAtTop}`,
    `Hide sticky headers after first screen: ${settings.hideFixed}`,
    `Extra waits at page end: ${settings.endRetries}`,
    ""
  ];
  return lines.join("\r\n");
}

// ---------------------------------------------------------------- helpers

function fileBase(url, date) {
  let host = "page";
  try { host = new URL(url).hostname.replace(/^www\./, "") || "page"; } catch (_) {}
  host = host.replace(/[^a-z0-9.-]/gi, "_");
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `${host}_${stamp}`;
}

function sanitizeFolder(folder) {
  const clean = String(folder || "").trim()
    .split(/[\\/]+/).map((s) => s.replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/^\.+$/, "_")).filter(Boolean).join("/");
  return clean ? clean + "/" : "";
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function inject(tabId, func, args) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res && res.result;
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

  // Many sites (web apps, some social feeds) lock the window and scroll an
  // inner panel instead. Find the biggest visible panel that scrolls.
  const winScrollEl = document.scrollingElement || root;
  const winRange = winScrollEl.scrollHeight - vh;
  const winScrolls = winRange > 10 && canScroll(null);
  let best = null, bestArea = 0;
  for (const el of document.querySelectorAll("body, body *")) {
    if (el === winScrollEl || el.scrollHeight - el.clientHeight < 20) continue;
    if (!/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) continue;
    const area = visibleArea(el);
    if (area > bestArea && canScroll(el)) { best = el; bestArea = area; }
  }
  const panelWins = best && bestArea > 0.25 * vw * vh &&
    (!winScrolls || (winRange < vh / 2 && best.scrollHeight - best.clientHeight > winRange));
  const target = panelWins ? best : null;

  // Feeds like LinkedIn re-render and can swap the panel for a new element
  // mid-capture, so remember how to find it again.
  const targetId = target && target.id;
  const targetTag = target && target.tagName;
  const getTarget = function () {
    if (!this.target || this.target.isConnected) return this.target;
    let found = targetId ? document.getElementById(targetId) : null;
    if (!found) {
      let most = 0;
      for (const el of document.getElementsByTagName(targetTag)) {
        const range = el.scrollHeight - el.clientHeight;
        if (range > most) { most = range; found = el; }
      }
    }
    if (found) this.target = found;
    return this.target;
  };
  window.__scrollShot = { prevBehavior: root.style.scrollBehavior, hidden: [], target, getTarget };
  root.style.scrollBehavior = "auto";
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
  const root = document.documentElement;
  const vw = window.innerWidth, vh = window.innerHeight;
  const el = window.__scrollShot && window.__scrollShot.getTarget();
  if (!el) {
    return {
      pos: Math.round(window.scrollY),
      clip: { top: 0, left: 0, width: vw, height: vh },
      scrollHeight: Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0)
    };
  }
  // The panel's visible content box (no borders or scrollbar), kept inside the viewport.
  const r = el.getBoundingClientRect();
  const top = Math.max(0, r.top + el.clientTop), left = Math.max(0, r.left + el.clientLeft);
  const bottom = Math.min(vh, r.top + el.clientTop + el.clientHeight);
  const right = Math.min(vw, r.left + el.clientLeft + el.clientWidth);
  return {
    pos: Math.round(el.scrollTop),
    clip: { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) },
    scrollHeight: el.scrollHeight
  };
}

function pageScrollTo(y) {
  const el = window.__scrollShot && window.__scrollShot.getTarget();
  if (el) el.scrollTo({ top: y, left: el.scrollLeft, behavior: "instant" });
  else window.scrollTo({ top: y, left: window.scrollX, behavior: "instant" });
}

function pageHideFixed() {
  const st = window.__scrollShot || (window.__scrollShot = { hidden: [] });
  for (const el of document.querySelectorAll("body *")) {
    // Never hide the panel being captured or anything wrapping it.
    const target = st.getTarget && st.getTarget();
    if (target && el.contains(target)) continue;
    const pos = getComputedStyle(el).position;
    if (pos === "fixed" || pos === "sticky") {
      st.hidden.push([el, el.style.getPropertyValue("visibility"), el.style.getPropertyPriority("visibility")]);
      el.style.setProperty("visibility", "hidden", "important");
    }
  }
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
    root.style.scrollBehavior = st.prevBehavior || "";
    delete window.__scrollShot;
  }
  if (el) el.scrollTo({ top: startPos, left: el.scrollLeft, behavior: "instant" });
  else window.scrollTo({ top: startPos, left: window.scrollX, behavior: "instant" });
  return { scrollHeight: endHeight };
}
