import { defineContentScript } from 'wxt/utils/define-content-script';
import { SITE_CHANNEL, type SiteMessage } from '../lib/sites/channel';
import { parseResponseText } from '../lib/sites/json';
import { adapterForHost } from '../lib/sites/registry';
import { emptyStats, type SiteVideo } from '../lib/sites/types';

/**
 * Runs in Facebook's and Instagram's own page world (tier 1 of the
 * detection plan). It reads the video data the site already loaded, never
 * making requests itself:
 * - the JSON in the initial HTML (and JSON script tags added later);
 * - the site's data responses (GraphQL, /ajax/, /api/v1/), by watching
 *   fetch and XMLHttpRequest.
 *
 * Hooks call the original first, never throw into the page, and are
 * Proxies so they still look native to the page's own checks.
 */
export default defineContentScript({
  matches: ['*://*.facebook.com/*', '*://*.instagram.com/*'],
  runAt: 'document_start',
  allFrames: true,
  world: 'MAIN',
  main() {
    const adapter = adapterForHost(location.hostname);
    if (!adapter) return;
    const stats = emptyStats();
    const sent = new Set<string>();

    const publish = (videos: SiteVideo[]) => {
      // Send each video again only when it gained formats or details.
      const fresh = videos.filter((video) => {
        const signature = JSON.stringify([
          video.id,
          video.dashManifests.length,
          video.dashUrls.length,
          video.files.length,
          video.author,
          video.caption,
          video.publishedAt,
        ]);
        if (sent.has(signature)) return false;
        sent.add(signature);
        return true;
      });
      const message: SiteMessage = { channel: SITE_CHANNEL, videos: fresh, stats };
      window.postMessage(message, location.origin);
    };

    const scan = (text: string, source: string) => {
      if (!adapter.hint.test(text)) return;
      stats.documents[source] = (stats.documents[source] ?? 0) + 1;
      const videos = parseResponseText(text, stats, adapter.hint).flatMap((document) => adapter.find(document, stats));
      publish(videos);
    };

    // Off the page's own call stack, so a slow scan never delays it.
    const later = (text: string, source: string) =>
      setTimeout(() => {
        try {
          scan(text, source);
        } catch {
          // never break the page
        }
      }, 0);

    const isDataRequest = (url: string) => {
      try {
        const { hostname, pathname } = new URL(url, location.href);
        return adapter.host.test(hostname) && adapter.dataPath.test(pathname);
      } catch {
        return false;
      }
    };

    window.fetch = new Proxy(window.fetch, {
      apply(target, thisArg, args: Parameters<typeof fetch>) {
        const result: Promise<Response> = Reflect.apply(target, thisArg, args);
        try {
          const input = args[0];
          const url = input instanceof Request ? input.url : String(input);
          if (isDataRequest(url)) {
            result
              .then((response) => response.clone().text())
              .then((text) => later(text, 'fetch'))
              .catch(() => {});
          }
        } catch {
          // never break the page
        }
        return result;
      },
    });

    const xhrUrls = new WeakMap<XMLHttpRequest, string>();
    XMLHttpRequest.prototype.open = new Proxy(XMLHttpRequest.prototype.open, {
      apply(target, xhr: XMLHttpRequest, args: unknown[]) {
        try {
          xhrUrls.set(xhr, String(args[1]));
        } catch {
          // never break the page
        }
        return Reflect.apply(target, xhr, args);
      },
    });
    XMLHttpRequest.prototype.send = new Proxy(XMLHttpRequest.prototype.send, {
      apply(target, xhr: XMLHttpRequest, args: unknown[]) {
        try {
          const url = xhrUrls.get(xhr);
          if (url && isDataRequest(url)) {
            xhr.addEventListener('load', () => {
              if (xhr.responseType === '' || xhr.responseType === 'text') later(xhr.responseText, 'xhr');
            });
          }
        } catch {
          // never break the page
        }
        return Reflect.apply(target, xhr, args);
      },
    });

    // JSON in the page: the initial HTML's script tags, then any added later.
    const scanScript = (node: Node) => {
      if (node instanceof HTMLScriptElement && node.type === 'application/json' && node.textContent) {
        later(node.textContent, 'page');
      }
    };
    const scanPage = () => {
      document.querySelectorAll('script[type="application/json"]').forEach(scanScript);
      new MutationObserver((mutations) => {
        for (const mutation of mutations) mutation.addedNodes.forEach(scanScript);
      }).observe(document.documentElement, { childList: true, subtree: true });
      // Report stats even when nothing was found, for the diagnostic report.
      setTimeout(() => publish([]), 0);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanPage, { once: true });
    else scanPage();
  },
});
