import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { withPageHeaders } from '../background/header-rules';
import { JobManager } from '../background/jobs';
import { baseMimeType, classifyMedia, isRangePiece, totalSize } from '../lib/classify';
import { fetchRange, fetchText } from '../lib/engine/fetch';
import { probeMp4 } from '../lib/mp4/probe';
import { extensionFor, renderFilename } from '../lib/filename';
import {
  CONTENT_SCRIPT_REQUESTS,
  ENGINE_EVENT_TYPES,
  REQUEST_TYPES,
  validateReport,
  type BackgroundEvent,
  type DownloadResult,
  type EngineEvent,
  type Request,
} from '../lib/messages';
import { siteName } from '../lib/sidecar';
import {
  candidateFromSiteVideo,
  displayTitle,
  fileChoices,
  mergeSiteCandidate,
  playableDefault,
} from '../lib/sites/candidate';
import { SITE_CDN } from '../lib/sites/registry';
import { buildReport, emptyNetworkCounts, type NetworkCounts } from '../lib/sites/report';
import type { ExtractStats } from '../lib/sites/types';
import { validateSiteVideos, validateStats } from '../lib/sites/validate';
import { loadSettings, onSettingsChanged, type Settings } from '../lib/settings';
import { mediaId, TabMediaStore, type StoreSnapshot } from '../lib/store';
import { inspectStream, type StreamKind } from '../lib/streams/inspect';
import { BLOCK_MESSAGES, type StreamInfo } from '../lib/streams/types';
import type { MediaCandidate, SiteFile } from '../lib/types';

const SNAPSHOT_KEY = 'media';
const INSPECT_TIMEOUT_MS = 15_000;

export default defineBackground(() => {
  // MV3 service workers stop when idle, so state is mirrored to storage and
  // reloaded on wake. Every handler awaits `ready` first.
  let store = new TabMediaStore();
  let settings: Settings;
  const jobs = new JobManager(() => settings.writeSidecar);
  const ready = Promise.all([
    browser.storage.session.get(SNAPSHOT_KEY).then((stored) => {
      store = TabMediaStore.fromSnapshot((stored[SNAPSHOT_KEY] as StoreSnapshot | undefined) ?? {});
    }),
    loadSettings().then((loaded) => {
      settings = loaded;
    }),
  ]).then(() => jobs.load());
  onSettingsChanged((changed) => {
    settings = changed;
  });

  // For the diagnostic report only; fine to lose when the worker restarts.
  const siteStats = new Map<number, ExtractStats>();
  const networkCounts = new Map<number, NetworkCounts>();

  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      void browser.storage.session.set({ [SNAPSHOT_KEY]: store.snapshot() });
    }, 250);
  }

  function changed(tabId: number) {
    persist();
    const count = store.list(tabId).length;
    void browser.action.setBadgeText({ tabId, text: count ? String(count) : '' }).catch(() => {
      // the tab may have closed in the meantime
    });
    const event: BackgroundEvent = { type: 'media/changed', tabId };
    browser.runtime.sendMessage(event).catch(() => {
      // no popup open
    });
  }

  function addCandidate(tabId: number, candidate: MediaCandidate) {
    if (store.add(tabId, candidate)) changed(tabId);
  }

  void browser.action.setBadgeBackgroundColor({ color: '#2563eb' });

  browser.webRequest.onResponseStarted.addListener(
    (details) => {
      void ready.then(() => onResponse(details));
    },
    { urls: ['<all_urls>'], types: ['main_frame', 'media', 'xmlhttprequest', 'other'] },
    ['responseHeaders'],
  );

  function onResponse(details: Browser.webRequest.OnResponseStartedDetails) {
    // Requests from service workers or the extension itself have no tab.
    if (details.tabId < 0) return;
    const headers = details.responseHeaders ?? [];
    const contentType = headers.find((h) => h.name.toLowerCase() === 'content-type')?.value;
    const kind = classifyMedia(details.url, contentType);

    // A new top-level document starts a fresh list (a media file opened
    // directly in the tab is the exception: it's both).
    if (details.type === 'main_frame') {
      siteStats.delete(details.tabId);
      networkCounts.delete(details.tabId);
      if (store.clear(details.tabId)) changed(details.tabId);
    }

    // For the diagnostic report: what Facebook's or Instagram's player fetched.
    if (SITE_CDN.test(new URL(details.url).hostname) && details.type !== 'main_frame') {
      const counts = networkCounts.get(details.tabId) ?? emptyNetworkCounts();
      if (isRangePiece(details.url)) counts.rangePieces++;
      else if (kind) counts.files++;
      else counts.other++;
      networkCounts.set(details.tabId, counts);
    }

    if (!kind || kind === 'segment' || isRangePiece(details.url)) return;
    if (details.statusCode >= 400) return;
    const size = totalSize(headers);
    if (kind === 'progressive' && size !== undefined && size < settings.minSizeKB * 1024) return;

    addCandidate(details.tabId, {
      id: mediaId(details.url),
      url: details.url,
      kind,
      source: 'network',
      mimeType: baseMimeType(contentType) || undefined,
      size,
      detectedAt: Date.now(),
    });
  }

  browser.tabs.onRemoved.addListener((tabId) => {
    void ready.then(() => {
      if (store.clear(tabId)) persist();
    });
  });

  browser.downloads.onChanged.addListener((delta) => {
    void ready.then(() => jobs.onDownloadChanged(delta));
  });

  /** Network detections don't know their page; take it from the tab. */
  async function withPageInfo(tabId: number, candidate: MediaCandidate): Promise<MediaCandidate> {
    if (candidate.pageUrl && candidate.pageTitle) return candidate;
    const tab = await browser.tabs.get(tabId).catch(() => undefined);
    store.update(tabId, candidate.id, {
      pageUrl: candidate.pageUrl || tab?.url,
      pageTitle: candidate.pageTitle || tab?.title,
    });
    persist();
    return candidate;
  }

  /**
   * Reads the header of each single file not yet probed: its codecs, and
   * whether it's fragmented. Small range requests, never the whole file;
   * a file that can't be probed is simply left unknown.
   */
  async function probeFiles(candidate: MediaCandidate): Promise<SiteFile[]> {
    return Promise.all(
      (candidate.files ?? []).map(async (file): Promise<SiteFile> => {
        if (file.probed) return file;
        const signal = AbortSignal.timeout(INSPECT_TIMEOUT_MS);
        const probe = await withPageHeaders(candidate.pageUrl, file.url, () =>
          probeMp4((offset, length) => fetchRange(fetch, file.url, offset, length, signal)),
        ).catch(() => undefined);
        return { ...file, probed: true, ...(probe && { videoCodec: probe.videoCodec, audioCodec: probe.audioCodec, fragmented: probe.fragmented }) };
      }),
    );
  }

  // Manifests and file headers are read when the popup lists them, not on
  // detection, so pages the user never asks about cost no extra requests.
  const inspecting = new Set<string>();
  function inspectStreams(tabId: number) {
    for (const candidate of store.list(tabId)) {
      const key = `${tabId}:${candidate.id}`;
      if (candidate.stream || candidate.streamError || inspecting.has(key)) continue;
      const hasFiles = (candidate.files?.length ?? 0) > 0;
      if (candidate.kind === 'progressive' && !hasFiles) continue;
      inspecting.add(key);
      const read = (url: string) =>
        candidate.manifestText !== undefined && url === candidate.url
          ? Promise.resolve(candidate.manifestText)
          : fetchText(fetch, url, AbortSignal.timeout(INSPECT_TIMEOUT_MS));
      void withPageInfo(tabId, candidate)
        .then(async (): Promise<Partial<MediaCandidate>> => {
          const [inspected, files] = await Promise.all([
            candidate.kind === 'progressive'
              ? undefined
              : withPageHeaders(candidate.pageUrl, candidate.url, () =>
                  inspectStream(candidate.kind as StreamKind, candidate.url, read),
                ).then(
                  (stream) => ({ stream }),
                  (error: unknown) => ({ error }),
                ),
            probeFiles(candidate),
          ]);
          const choices = fileChoices(files);
          if (inspected && 'error' in inspected) {
            const error = inspected.error;
            // The single files may still work when the manifest doesn't.
            return choices.length > 0
              ? { files, stream: { renditions: choices, childUrls: [] } satisfies StreamInfo }
              : { files, streamError: `Couldn’t read this stream: ${error instanceof Error ? error.message : String(error)}` };
          }
          const stream = inspected?.stream ?? { renditions: [], childUrls: [] };
          if (stream.blocked) return { files, stream };
          return { files, stream: { ...stream, renditions: playableDefault(stream.renditions, choices) } };
        })
        .then((patch) => store.update(tabId, candidate.id, patch))
        .finally(() => {
          inspecting.delete(key);
          changed(tabId);
        });
    }
  }

  function fileLabel(candidate: MediaCandidate, choice: string): string {
    return candidate.stream?.renditions.find((r) => r.id === choice)?.label ?? 'single MP4 file';
  }

  async function download(tabId: number, id: string, renditionId?: string): Promise<DownloadResult> {
    const found = store.get(tabId, id);
    if (!found) return { ok: false, error: 'This video is no longer listed. Reload the page.' };
    if (found.blocked) return { ok: false, error: BLOCK_MESSAGES[found.blocked] };
    let candidate = await withPageInfo(tabId, found);
    // A single-file choice on a stream (or among a site video's files) saves that file directly.
    const choice = renditionId ?? candidate.stream?.renditions[0]?.id;
    const file = choice?.startsWith('file:') ? candidate.files?.[Number(choice.slice(5))] : undefined;
    if (file) candidate = { ...candidate, kind: 'progressive', url: file.url, manifestText: undefined, mimeType: 'video/mp4' };
    const isStream = candidate.kind !== 'progressive';
    const filename = renderFilename(settings.filenameTemplate, {
      site: siteName(candidate.pageUrl, candidate.url),
      title: displayTitle(candidate) ?? candidate.pageTitle ?? '',
      author: candidate.site?.author,
      date: new Date(),
      id: candidate.site?.videoId ?? candidate.id,
      ext: isStream ? 'mp4' : extensionFor(candidate.url, candidate.mimeType),
    });
    // Jobs keep their own copy, without the (possibly long) quality list.
    const snapshot: MediaCandidate = { ...candidate, stream: undefined, streamError: undefined, files: undefined };
    if (file?.fragmented) {
      // QuickTime may refuse a fragmented file: the engine rewrites it as a standard MP4.
      const job = await jobs.enqueueStream(snapshot, choice!, fileLabel(found, choice!), filename, true);
      return { ok: true, jobId: job.id };
    }
    if (!isStream) {
      const job = await jobs.enqueueProgressive(snapshot, filename, file ?? {});
      return job.state === 'failed' ? { ok: false, error: job.error! } : { ok: true, jobId: job.id };
    }
    const info = candidate.stream;
    if (!info) return { ok: false, error: candidate.streamError ?? 'Still reading the stream; try again in a moment.' };
    if (info.blocked) return { ok: false, error: BLOCK_MESSAGES[info.blocked] };
    const rendition = info.renditions.find((r) => r.id === renditionId) ?? info.renditions[0]!;
    const job = await jobs.enqueueStream(snapshot, rendition.id, rendition.label, filename);
    return { ok: true, jobId: job.id };
  }

  async function handle(message: Request, sender: Browser.runtime.MessageSender): Promise<unknown> {
    await ready;
    switch (message.type) {
      case 'media/list':
        inspectStreams(message.tabId);
        return store.list(message.tabId);
      case 'media/download':
        return download(message.tabId, message.id, message.renditionId);
      case 'media/report': {
        // Report contents come from web pages, so they're validated.
        const tabId = sender.tab?.id;
        if (tabId === undefined || tabId < 0) return;
        for (const item of validateReport(message.items)) {
          addCandidate(tabId, { ...item, id: mediaId(item.url), source: 'dom', detectedAt: Date.now() });
        }
        return;
      }
      case 'site/videos': {
        const tabId = sender.tab?.id;
        if (tabId === undefined || tabId < 0) return;
        siteStats.set(tabId, validateStats(message.stats));
        const pageUrl = sender.tab?.url ?? sender.url ?? '';
        for (const video of validateSiteVideos(message.videos)) {
          const incoming = candidateFromSiteVideo(video, pageUrl, sender.tab?.title ?? '');
          const existing = store.get(tabId, incoming.id);
          if (!existing) addCandidate(tabId, incoming);
          else if (store.update(tabId, incoming.id, mergeSiteCandidate(existing, incoming))) changed(tabId);
        }
        return;
      }
      case 'site/report': {
        const tab = await browser.tabs.get(message.tabId).catch(() => undefined);
        return buildReport({
          version: browser.runtime.getManifest().version,
          browser: /Chrome\/[\d.]+/.exec(navigator.userAgent)?.[0] ?? navigator.userAgent,
          pageUrl: tab?.url,
          stats: siteStats.get(message.tabId),
          network: networkCounts.get(message.tabId),
          candidates: store.list(message.tabId),
          jobs: jobs.list(),
        });
      }
      case 'jobs/list':
        return jobs.list();
      case 'jobs/cancel':
        return jobs.cancel(message.id);
      case 'jobs/retry':
        return jobs.retry(message.id);
      case 'jobs/show':
        return jobs.show(message.id);
      case 'jobs/clear':
        return jobs.clearFinished();
    }
  }

  const extensionOrigin = browser.runtime.getURL('/');
  const engineUrl = browser.runtime.getURL('/offscreen.html');

  browser.runtime.onMessage.addListener((message: Request | EngineEvent, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id) return false;
    const type = (message as { type?: string })?.type ?? '';
    if (ENGINE_EVENT_TYPES.has(type)) {
      if (sender.url !== engineUrl) return false;
      void ready.then(() => jobs.onEngineEvent(message as EngineEvent)).then(sendResponse);
      return true;
    }
    if (!REQUEST_TYPES.has(type)) return false;
    // Content scripts run inside web pages: they may only report what they found.
    const fromExtensionPage = sender.url?.startsWith(extensionOrigin) ?? false;
    if (CONTENT_SCRIPT_REQUESTS.has(type) ? fromExtensionPage : !fromExtensionPage) return false;
    void handle(message as Request, sender).then(sendResponse);
    return true;
  });
});
