// Save-path helpers shared by the service worker and the options page.

// Chrome refuses some names only when the download starts ("Invalid
// filename"): Windows device names, parts that start or end with a dot or
// space, reserved characters and shell-link extensions.
const RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$|desktop\.ini|thumbs\.db)(\..*)?$/i;
const RESERVED_EXT = /\.(lnk|local|scf|url|\{.*\})$/i;

function sanitizeFolder(folder) {
  const clean = String(folder || "")
    .split(/[\\/]+/)
    .map((s) => s.replace(/[<>:"|?*\x00-\x1f\x7f]/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 80).replace(/[. ]+$/, ""))
    .map((s) => (RESERVED_NAME.test(s) ? "_" + s : s).replace(RESERVED_EXT, (ext) => "_" + ext.slice(1)))
    .filter(Boolean)
    .join("/");
  return clean ? clean + "/" : "";
}

function fileBase(url, date) {
  let host = "page";
  try { host = new URL(url).hostname.replace(/^www\./, "") || "page"; } catch (_) {}
  host = host.replace(/[^a-z0-9.-]/gi, "_");
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `${host}_${stamp}`;
}
