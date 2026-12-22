import { defineContentScript } from 'wxt/utils/define-content-script';
import { sendRequest } from '../lib/messages';
import { SITE_CHANNEL, type SiteMessage } from '../lib/sites/channel';

/** Passes what the page-world script found to the background, which validates it. */
export default defineContentScript({
  matches: ['*://*.facebook.com/*', '*://*.instagram.com/*'],
  runAt: 'document_start',
  allFrames: true,
  main(ctx) {
    const onMessage = (event: MessageEvent<SiteMessage>) => {
      if (event.source !== window || event.data?.channel !== SITE_CHANNEL) return;
      sendRequest({ type: 'site/videos', videos: event.data.videos, stats: event.data.stats }).catch(() => {
        // extension reloaded
      });
    };
    window.addEventListener('message', onMessage);
    ctx.onInvalidated(() => window.removeEventListener('message', onMessage));
  },
});
