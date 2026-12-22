const fields = Object.keys(DEFAULT_SETTINGS);

function fill(s) {
  for (const k of fields) {
    const el = document.getElementById(k);
    if (el.type === "checkbox") el.checked = !!s[k];
    else el.value = s[k];
  }
}

function read() {
  const s = {};
  for (const k of fields) {
    const el = document.getElementById(k);
    if (el.type === "checkbox") s[k] = el.checked;
    else if (el.type === "number") s[k] = Number(el.value);
    else s[k] = el.value.trim();
  }
  s.maxLength = Math.max(500, s.maxLength || DEFAULT_SETTINGS.maxLength);
  s.scrollDelay = Math.min(20000, Math.max(600, s.scrollDelay || DEFAULT_SETTINGS.scrollDelay));
  s.endRetries = Math.min(20, Math.max(0, s.endRetries || 0));
  s.scrollOverlap = Math.min(500, Math.max(0, s.scrollOverlap || 0));
  // Saved the way it will be used, so a name Chrome would refuse is fixed now
  // rather than at the end of a long capture.
  s.folder = sanitizeFolder(s.folder).replace(/\/$/, "");
  return s;
}

function flash(msg) {
  const el = document.getElementById("saved");
  el.textContent = msg;
  setTimeout(() => (el.textContent = ""), 2000);
}

getSettings().then(fill);

document.getElementById("save").addEventListener("click", () => {
  const typed = document.getElementById("folder").value.trim();
  const s = read();
  chrome.storage.sync.set(s, () => { fill(s); flash(s.folder !== typed ? "Saved (folder name adjusted)" : "Saved"); });
});

document.getElementById("reset").addEventListener("click", () => {
  chrome.storage.sync.set(DEFAULT_SETTINGS, () => { fill(DEFAULT_SETTINGS); flash("Defaults restored"); });
});
