import { readFileSync } from 'node:fs';
import { hasFfprobe, probe } from '../unit/media-check';
import { expect, test } from './fixtures';
import { openPopup, openSidePanel, tabIdFor, waitForSaved } from './helpers';

// These pages are the local fake in fake-facebook.ts: Chrome resolves
// www.facebook.com and *.fbcdn.net to it.

test('saves a feed video from the page data, as one MP4 with post details', async ({
  page,
  serviceWorker,
  extensionId,
  downloadsDir,
  facebook,
}) => {
  test.skip(!hasFfprobe, 'needs ffmpeg to check the output');
  await page.goto('https://www.facebook.com/');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  const row = popup.locator('.row');
  // One entry for the video; the player's byte-range pieces aren't listed.
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Our launch video');
  await expect(row).toContainText('Facebook video');
  await expect(row).toContainText('Ada Lovelace');
  await expect(row).toContainText('found in page data');
  await expect(row.getByLabel('Quality').locator('option')).toHaveText([
    '180p · 348 kbps · H.264',
    '180p · 448 kbps · AV1',
    'HD · single MP4 file',
  ]);
  expect(facebook.cdnRequests.some((path) => path.includes('bytestart=0'))).toBe(true);

  await row.getByRole('button', { name: 'Download' }).click();
  const panel = await openSidePanel(page, extensionId);
  await expect(panel.locator('.job').first()).toHaveAttribute('data-state', 'done', { timeout: 20_000 });
  await expect(panel.locator('.job .title').first()).toHaveText('Our launch video');

  const [json, mp4] = await waitForSaved(downloadsDir, 2);
  expect(mp4).toMatch(/facebook\.com_\d{4}-\d{2}-\d{2}_Our launch video\.mp4$/);
  const media = probe(mp4!);
  expect(media.streams.map((s) => s.codec_tag_string)).toEqual(['avc1', 'mp4a']);
  expect(media.decodeErrors).toBe('');
  expect(JSON.parse(readFileSync(json!, 'utf8'))).toMatchObject({
    site: 'facebook.com',
    kind: 'video',
    author: 'Ada Lovelace',
    caption: 'Our launch video',
    publishedAt: '2024-10-27T03:33:20.000Z',
    postUrl: 'https://www.facebook.com/ada/posts/pfbid0123',
    videoCodec: 'H.264',
    duration: 4,
  });
});

test('picks up a reel from a GraphQL response and saves its single file', async ({
  page,
  serviceWorker,
  extensionId,
  downloadsDir,
}) => {
  await page.goto('https://www.facebook.com/reel/9002');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  const row = popup.locator('.row');
  await expect(row).toContainText('Reel caption');
  await expect(row).toContainText('Facebook reel');
  await expect(row).toContainText('Grace Hopper');
  await row.getByLabel('Quality').selectOption({ label: 'SD · single MP4 file' });
  await row.getByRole('button', { name: 'Download' }).click();
  const [json, mp4] = await waitForSaved(downloadsDir, 2);
  expect(readFileSync(mp4!)).toEqual(readFileSync('tests/e2e/site/media/sample.mp4'));
  expect(JSON.parse(readFileSync(json!, 'utf8'))).toMatchObject({
    kind: 'reel',
    author: 'Grace Hopper',
    postUrl: 'https://www.facebook.com/reel/9002',
  });
});

test('picks up a story from a fetch() response', async ({ page, serviceWorker, extensionId, downloadsDir }) => {
  await page.goto('https://www.facebook.com/stories/100');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  const row = popup.locator('.row');
  await expect(row).toContainText('Alan Turing story');
  await expect(row).toContainText('Facebook story');
  await row.getByRole('button', { name: 'Download' }).click();
  const [json] = await waitForSaved(downloadsDir, 2);
  expect(JSON.parse(readFileSync(json!, 'utf8'))).toMatchObject({ kind: 'story', author: 'Alan Turing' });
});

test('says a live broadcast can’t be saved', async ({ page, serviceWorker, extensionId }) => {
  await page.goto('https://www.facebook.com/live');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  await expect(popup.locator('.row')).toContainText('Live streams can’t be saved yet');
  await expect(popup.locator('.row').getByRole('button')).toHaveCount(0);
});

test('copies a diagnostic report without URLs or names', async ({ page, serviceWorker, extensionId }) => {
  await page.goto('https://www.facebook.com/');
  const popup = await openPopup(page, extensionId, await tabIdFor(serviceWorker, page));
  await expect(popup.locator('.row')).toHaveCount(1);
  await popup.getByRole('link', { name: 'Copy diagnostic report' }).click();
  const text = await popup.getByLabel('Diagnostic report').inputValue();
  const report = JSON.parse(text);
  expect(report).toMatchObject({
    page: { host: 'www.facebook.com', path: '/' },
    adapter: { videoNodes: 1, withDash: 1, withFiles: 1, documents: { page: 1 } },
    facebookCdnRequests: { rangePieces: 1 },
    found: [{ source: 'site', kind: 'dash', inlineManifest: true, singleFiles: 1 }],
  });
  expect(text).not.toMatch(/https?:|Ada|launch/);
});
