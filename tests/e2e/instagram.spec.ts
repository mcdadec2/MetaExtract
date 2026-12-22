import { readFileSync } from 'node:fs';
import { readBoxes } from '../../src/lib/mp4/box';
import { hasFfprobe, probe } from '../unit/media-check';
import { expect, test } from './fixtures';
import { openPopup, openSidePanel, tabIdFor, waitForSaved } from './helpers';

// These pages are the local fake in fake-sites.ts: Chrome resolves
// www.instagram.com and *.cdninstagram.com to it.

test('saves an Instagram post from the page data, with post details', async ({
  page,
  serviceWorker,
  extensionId,
  downloadsDir,
}) => {
  test.skip(!hasFfprobe, 'needs ffmpeg to check the output');
  await page.goto('https://www.instagram.com/p/DAbCdEfGhIj/');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  const row = popup.locator('.row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Morning run along the river');
  await expect(row).toContainText('Instagram video');
  await expect(row).toContainText('ada.codes');
  await expect(row.getByLabel('Quality').locator('option')).toHaveText([
    '180p · 348 kbps · H.264',
    '180p · 448 kbps · AV1',
    '180p · single MP4 file · H.264',
    '108p · single MP4 file · H.264',
  ]);

  await row.getByRole('button', { name: 'Download' }).click();
  const panel = await openSidePanel(page, extensionId);
  await expect(panel.locator('.job').first()).toHaveAttribute('data-state', 'done', { timeout: 20_000 });
  const [json, mp4] = await waitForSaved(downloadsDir, 2);
  expect(mp4).toMatch(/instagram\.com_\d{4}-\d{2}-\d{2}_Morning run along the river\.mp4$/);
  const media = probe(mp4!);
  expect(media.streams.map((s) => s.codec_tag_string)).toEqual(['avc1', 'mp4a']);
  expect(media.decodeErrors).toBe('');
  expect(JSON.parse(readFileSync(json!, 'utf8'))).toMatchObject({
    site: 'instagram.com',
    kind: 'video',
    author: 'ada.codes',
    caption: 'Morning run along the river',
    publishedAt: '2024-10-27T04:40:00.000Z',
    postUrl: 'https://www.instagram.com/p/DAbCdEfGhIj/',
    videoCodec: 'H.264',
  });
});

test('picks up a reel from a GraphQL fetch and saves its fragmented file as a standard MP4', async ({
  page,
  serviceWorker,
  extensionId,
  downloadsDir,
}) => {
  test.skip(!hasFfprobe, 'needs ffmpeg to check the output');
  await page.goto('https://www.instagram.com/reels/');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  const row = popup.locator('.row');
  await expect(row).toContainText('Reel caption');
  await expect(row).toContainText('Instagram reel');
  await expect(row.getByLabel('Quality').locator('option')).toHaveText([
    '180p · single MP4 file · H.264',
    '108p · single MP4 file · H.264',
  ]);
  await row.getByRole('button', { name: 'Download' }).click();
  const [json, mp4] = await waitForSaved(downloadsDir, 2);
  expect(readBoxes(new Uint8Array(readFileSync(mp4!))).map((b) => b.type)).toEqual(['ftyp', 'moov', 'mdat']);
  expect(probe(mp4!).decodeErrors).toBe('');
  expect(JSON.parse(readFileSync(json!, 'utf8'))).toMatchObject({
    kind: 'reel',
    author: 'grace.h',
    postUrl: 'https://www.instagram.com/reel/C0dEReEl/',
  });
});

test('picks up a story from an /api/v1/ XHR, with its place in the tray', async ({
  page,
  serviceWorker,
  extensionId,
  downloadsDir,
}) => {
  await page.goto('https://www.instagram.com/stories/alan.t/');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  const row = popup.locator('.row');
  await expect(row).toContainText('alan.t story (2/2)');
  await expect(row).toContainText('Instagram story');
  await row.getByRole('button', { name: 'Download' }).click();
  const [json] = await waitForSaved(downloadsDir, 2);
  expect(JSON.parse(readFileSync(json!, 'utf8'))).toMatchObject({
    kind: 'story',
    author: 'alan.t',
    postUrl: 'https://www.instagram.com/stories/alan.t/3500000000000000004/',
  });
});

test('lists each video of a carousel post, numbered', async ({ page, serviceWorker, extensionId }) => {
  await page.goto('https://www.instagram.com/p/CaRoUsEl/');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  // Newest first in the popup: item 3 was found last.
  await expect(popup.locator('.row .name')).toHaveText(['Two clips and a photo (3/3)', 'Two clips and a photo (1/3)']);
});

test('copies a diagnostic report on Instagram too, without URLs or names', async ({ page, serviceWorker, extensionId }) => {
  await page.goto('https://www.instagram.com/p/DAbCdEfGhIj/');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  await expect(popup.locator('.row')).toHaveCount(1);
  await popup.getByRole('link', { name: 'Copy diagnostic report' }).click();
  const text = await popup.getByLabel('Diagnostic report').inputValue();
  expect(JSON.parse(text)).toMatchObject({
    page: { host: 'www.instagram.com', path: '/p/DAbCdEfGhIj/' },
    adapter: { videoNodes: 1, withDash: 1, documents: { page: 1 } },
    found: [{ source: 'site', kind: 'dash', siteKind: 'video', inlineManifest: true }],
  });
  expect(text).not.toMatch(/https?:|ada\.codes|Morning/);
});
