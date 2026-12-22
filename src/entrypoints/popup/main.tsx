import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import '../../assets/base.css';
import { estimateSize, formatBytes, formatDuration } from '../../lib/format';
import { sendRequest, type BackgroundEvent } from '../../lib/messages';
import { openDownloadsPanel } from '../../lib/side-panel';
import { displayTitle } from '../../lib/sites/candidate';
import { adapterForHost } from '../../lib/sites/registry';
import { SITE_LABEL } from '../../lib/sites/types';
import { BLOCK_MESSAGES } from '../../lib/streams/types';
import type { MediaCandidate } from '../../lib/types';
import './style.css';

type RowStatus = { state: 'adding' } | { state: 'added' } | { state: 'error'; message: string };

const KIND_LABEL: Record<MediaCandidate['kind'], string> = {
  progressive: 'MP4/WebM',
  hls: 'HLS',
  dash: 'DASH',
};

function displayName(url: string): string {
  try {
    const { pathname, hostname } = new URL(url);
    const last = decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1));
    return last || hostname;
  } catch {
    return url;
  }
}

const SOURCE_LABEL: Record<MediaCandidate['source'], string> = {
  site: 'page data',
  network: 'network',
  dom: 'page',
};

interface Target {
  tabId?: number;
  windowId?: number;
  url?: string;
}

/** The popup lists the active tab; `?tabId=` lets tests open it as a page. */
async function targetTab(): Promise<Target> {
  const param = new URLSearchParams(location.search).get('tabId');
  const tab = param
    ? await browser.tabs.get(Number(param)).catch(() => undefined)
    : (await browser.tabs.query({ active: true, currentWindow: true }))[0];
  return { tabId: param ? Number(param) : tab?.id, windowId: tab?.windowId, url: tab?.url };
}

/** Facebook and Instagram pages get the diagnostic report. */
function hasSiteAdapter(url: string | undefined): boolean {
  try {
    return adapterForHost(new URL(url ?? '').hostname) !== undefined;
  } catch {
    return false;
  }
}

/** What a stream row can offer: a quality picker, or why not. */
function streamState(item: MediaCandidate): { note?: string; error?: string; ready: boolean } {
  if (item.streamError) return { error: item.streamError, ready: false };
  if (!item.stream) return { note: 'Reading the stream…', ready: false };
  if (item.stream.blocked) return { error: BLOCK_MESSAGES[item.stream.blocked], ready: false };
  return { ready: true };
}

function MediaRow({ item, tabId, windowId }: { item: MediaCandidate; tabId: number; windowId?: number }) {
  const [status, setStatus] = useState<RowStatus>();
  const isStream = item.kind !== 'progressive';
  const stream: { note?: string; error?: string; ready: boolean } = item.blocked
    ? { error: BLOCK_MESSAGES[item.blocked], ready: false }
    : isStream
      ? streamState(item)
      : { ready: true };
  const renditions = item.stream?.renditions ?? [];
  const [renditionId, setRenditionId] = useState<string>();
  const chosen = renditions.find((r) => r.id === renditionId) ?? renditions[0];
  const isFile = chosen?.id.startsWith('file:') ?? false;
  const size = isStream && !isFile ? estimateSize(chosen?.bandwidth, item.stream?.duration) : isFile ? undefined : item.size;
  const duration = formatDuration(item.stream?.duration ?? item.site?.duration);

  const save = async () => {
    // Streams take a while: show their progress. Must run before any await.
    if (isStream && !isFile) openDownloadsPanel(windowId);
    setStatus({ state: 'adding' });
    const result = await sendRequest({ type: 'media/download', tabId, id: item.id, renditionId: chosen?.id });
    setStatus(result.ok ? { state: 'added' } : { state: 'error', message: result.error });
  };

  return (
    <li class="row" data-kind={item.kind}>
      <div class="info">
        <div class="name" title={item.site?.caption ?? item.url}>
          {displayTitle(item) ?? displayName(item.url)}
        </div>
        <div class="meta">
          <span class="chip">{item.site ? `${SITE_LABEL[item.site.name]} ${item.site.kind}` : KIND_LABEL[item.kind]}</span>
          {item.site?.author && <span>{item.site.author}</span>}
          <span>{size === undefined ? 'size unknown' : `${isStream && !isFile ? '~' : ''}${formatBytes(size)}`}</span>
          {duration && <span>{duration}</span>}
          <span>found in {SOURCE_LABEL[item.source]}</span>
        </div>
        {stream.ready && renditions.length > 1 && (
          <select
            class="quality"
            aria-label="Quality"
            value={chosen?.id}
            onChange={(e) => setRenditionId(e.currentTarget.value)}
          >
            {renditions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        )}
        {stream.ready && renditions.length === 1 && <div class="note">{renditions[0]!.label}</div>}
        {stream.ready && chosen?.warning && <div class="warning">{chosen.warning}</div>}
        {stream.note && <div class="note">{stream.note}</div>}
        {stream.error && <div class="error">{stream.error}</div>}
        {status?.state === 'error' && <div class="error">{status.message}</div>}
        {status?.state === 'added' && (
          <div class="note">
            Added.{' '}
            <a href="#" onClick={(e) => (e.preventDefault(), openDownloadsPanel(windowId))}>
              View downloads
            </a>
          </div>
        )}
      </div>
      {!stream.error && (
        <button disabled={!stream.ready || status?.state === 'adding' || status?.state === 'added'} onClick={save}>
          {status?.state === 'adding' ? 'Adding…' : status?.state === 'added' ? 'Added' : 'Download'}
        </button>
      )}
    </li>
  );
}

/**
 * On Facebook and Instagram, a report of what the extension found, to paste into a bug
 * report. It holds no URLs, names or captions (see lib/sites/report.ts).
 */
function DiagnosticReport({ tabId }: { tabId: number }) {
  const [report, setReport] = useState<string>();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const text = await sendRequest({ type: 'site/report', tabId });
    setReport(text);
    setCopied(await navigator.clipboard.writeText(text).then(() => true, () => false));
  };
  return (
    <footer>
      <a href="#" onClick={(e) => (e.preventDefault(), void copy())}>
        Copy diagnostic report
      </a>
      {report && (
        <>
          <span class="note">{copied ? ' Copied. Paste it into your message.' : ' Copy the text below.'}</span>
          <textarea class="report" readOnly value={report} aria-label="Diagnostic report" />
        </>
      )}
    </footer>
  );
}

function App() {
  const [target, setTarget] = useState<Target>();
  const [items, setItems] = useState<MediaCandidate[]>();
  const tabId = target?.tabId;

  useEffect(() => {
    void targetTab().then(setTarget);
  }, []);

  useEffect(() => {
    if (tabId === undefined) return;
    const refresh = () => void sendRequest({ type: 'media/list', tabId }).then(setItems);
    refresh();
    const onMessage = (message: BackgroundEvent) => {
      if (message?.type === 'media/changed' && message.tabId === tabId) refresh();
    };
    browser.runtime.onMessage.addListener(onMessage);
    return () => browser.runtime.onMessage.removeListener(onMessage);
  }, [tabId]);

  // A master playlist lists its media playlists; show only the master.
  const children = new Set((items ?? []).flatMap((item) => item.stream?.childUrls ?? []));
  const visible = (items ?? []).filter((item) => !children.has(item.url));

  return (
    <main>
      <header>
        <h1>MetaExtract</h1>
        <nav>
          <a href="#" onClick={(e) => (e.preventDefault(), openDownloadsPanel(target?.windowId))}>
            Downloads
          </a>
          <a href={browser.runtime.getURL('/options.html')} target="_blank">
            Options
          </a>
        </nav>
      </header>
      {items === undefined || tabId === undefined ? (
        <p class="empty">Loading…</p>
      ) : visible.length === 0 ? (
        <p class="empty">No video found on this page yet. Start playing it, then reopen this popup.</p>
      ) : (
        <ul class="list">
          {/* Newest first: the video the user just started is usually the one they want. */}
          {[...visible].reverse().map((item) => (
            <MediaRow key={item.id} item={item} tabId={tabId} windowId={target?.windowId} />
          ))}
        </ul>
      )}
      {tabId !== undefined && hasSiteAdapter(target?.url) && <DiagnosticReport tabId={tabId} />}
    </main>
  );
}

render(<App />, document.getElementById('app')!);
