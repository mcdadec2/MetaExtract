# MetaExtract

A Chrome (Manifest V3) extension that saves the video playing on a page as a
file with a JSON metadata sidecar. Everything runs locally in the browser; the
extension makes no requests of its own beyond downloading what you ask for.

See [docs/PLAN.md](docs/PLAN.md) for the review of existing video capture
extensions, the architecture and the phased build plan.

## Status

**Phases 1, 2 and 3 are done.** It can:

- detect progressive video (MP4, WebM, …) from network traffic and from the
  page (`<video>`, `og:video`, JSON-LD), plus HLS and DASH manifests;
- list what it found per tab in the popup, with a quality picker for streams;
- save progressive files directly, and HLS/DASH streams as one MP4 with
  video and audio merged (no re-encoding), including AES-128 HLS and
  CDNs that check the Referer;
- prefer H.264/HEVC qualities and save HEVC so QuickTime plays it, warning
  when a chosen quality (AV1, VP9) may not play in QuickTime;
- show a download queue with progress, cancel and retry in the side panel;
- write a JSON sidecar next to every saved video.

It refuses DRM-protected and live streams with a message saying why.

**Facebook** (Phase 3, first half): feed videos, reels, Watch and stories
are read from the data Facebook already sent to the page, saved at the best
quality as one MP4 (or as Facebook's own single MP4 file, if you pick it),
with the poster, caption, post time and post link in the sidecar. Live
broadcasts are listed but can't be saved yet. Facebook often gives Chrome
its best qualities only in VP9 or AV1, which QuickTime can't play; then the
default choice is Facebook's single MP4 file (checked to be H.264), saved as
a standard MP4, and the VP9/AV1 qualities stay available with a warning.

**Instagram** (Phase 3, second half): posts, reels, carousel videos
(numbered "(1/3)") and stories are read the same way, from the page's
initial data and Instagram's GraphQL and `/api/v1/` responses, with the
poster's username, caption, post time and link in the sidecar.

If a Facebook or Instagram video doesn't show up or won't save, open the
popup on that page and click **Copy diagnostic report**, then paste it
into your bug report. It describes what the extension found without any
URLs, names or captions.

Not yet: recording `blob:` players (Phase 4).

## Install (unpacked)

1. Build it (see below), or download `extension` from a CI run's artifacts.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `.output/chrome-mv3` folder.

To update, rebuild (or replace the folder) and click the extension's reload
button on `chrome://extensions`.

## Development

Requires Node 22.

```bash
npm install
```

```bash
npm run dev        # Chrome with the extension loaded and hot reload
npm run build      # production build in .output/chrome-mv3
npm run typecheck
npm test           # unit tests (Vitest)
npm run test:e2e   # builds, then runs Playwright against a local test site
```

The first `npm run test:e2e` on a new machine needs a browser:
`npx playwright install chromium`. Tests that check merged files decode
cleanly need `ffmpeg`/`ffprobe` on the PATH, and are skipped without them.
`tests/e2e/make-stream-fixtures.sh` regenerates the HLS/DASH fixtures.

Layout:

- `src/entrypoints/background.ts`: service worker: network sniffing, per-tab
  media list, stream inspection; `src/background/`: download queue,
  offscreen engine control, Referer/Origin rules
- `src/entrypoints/offscreen/`: the stream engine (runs jobs, stores parts
  in the origin private file system)
- `src/entrypoints/content.ts`: DOM scan in every frame
- `src/entrypoints/popup/`, `sidepanel/`, `options/`: UI (Preact)
- `src/lib/streams/`: HLS/DASH manifest parsing; `src/lib/mp4/`: fragmented
  MP4 parsing and merging; `src/lib/engine/`: fetching, decryption,
  transmuxing and the job runner
- `tests/unit/`: Vitest tests, including the whole engine against the fixtures
- `tests/e2e/`: Playwright tests and the local test site they load

## License

GNU General Public License v3.0; see [LICENSE](LICENSE). Bundled libraries
are listed in [THIRD_PARTY.md](THIRD_PARTY.md).
