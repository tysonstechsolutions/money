import test from 'node:test';
import assert from 'node:assert/strict';
import { countCompetitors, estimateCampaign, rank, scoreVideo } from '../src/score.js';
import { nextSlots, zonedToUtc } from '../src/schedule.js';
import { fullCaption, makeTail, trim } from '../src/text.js';
import { tagsFrom } from '../src/google.js';
import { tidyClips } from '../src/claude.js';
import { parseDuration, videoIdFrom } from '../src/youtube.js';
import { cleanCampaign, cleanSettings } from '../src/validate.js';
import { DEFAULT_SETTINGS } from '../src/store.js';

const video = (x) => ({
  title: 'Restoring old watches', publishedAt: new Date(Date.now() - 5 * 86400e3).toISOString(),
  views: 500_000, likes: 20_000, comments: 2000, subs: 50_000, ...x,
});

test('less competition means a higher score, and is labelled a gap', () => {
  const open = scoreVideo(video({ competitors: 0 }));
  const crowded = scoreVideo(video({ competitors: 20 }));
  assert.ok(open.score > crowded.score);
  assert.equal(open.isGap, true);
  assert.equal(crowded.isGap, false);
  assert.equal(scoreVideo(video({})).isGap, false, 'an unchecked video is never called a gap');
});

test('competitors must share the topic, not just one word', () => {
  assert.equal(countCompetitors('Restoring antique watches', ['Restoring antique cars', 'Restoring my faith', 'cat']), 1);
});

test('campaign estimate includes the clips that earn nothing', () => {
  assert.equal(estimateCampaign({ rate: 1, minViews: 1000 }, 100), 32.99);
  assert.equal(estimateCampaign({ rate: 1, minViews: 100_000 }, 100), 0);
  assert.equal(estimateCampaign(null, 100), 0);
});

test('paid videos rank above unpaid ones', () => {
  assert.deepEqual(rank([{ id: 'a', score: 99, estimate: 0 }, { id: 'b', score: 10, estimate: 2 }]).map((x) => x.id), ['b', 'a']);
});

test('time zones, including the hour after clocks change', () => {
  assert.equal(zonedToUtc('2026-12-22', '08:00', 'America/New_York').toISOString(), '2026-12-22T13:00:00.000Z');
  assert.equal(zonedToUtc('2026-07-01', '08:00', 'America/New_York').toISOString(), '2026-07-01T12:00:00.000Z');
  assert.equal(zonedToUtc('2026-03-08', '08:00', 'America/New_York').toISOString(), '2026-03-08T12:00:00.000Z');
});

test('slots skip the past and times already taken, and roll to the next day', () => {
  const got = nextSlots({
    count: 3, slots: ['08:00', '19:00'], timezone: 'America/New_York',
    taken: ['2026-12-22T13:00:00.000Z'], now: new Date('2026-12-21T22:00:00Z'),
  });
  assert.deepEqual(got, ['2026-12-22T00:00:00.000Z', '2026-12-23T00:00:00.000Z', '2026-12-23T13:00:00.000Z']);
});

test('shortening a caption never drops the credit or campaign text', () => {
  const tail = makeTail({ required: '@brand', disclose: true, credit: 'Clip by Sam (CC BY). https://youtu.be/x' });
  assert.equal(tail, '@brand #ad\nClip by Sam (CC BY). https://youtu.be/x');
  const out = fullCaption({ title: 'T'.repeat(90), caption: 'word '.repeat(900), tail });
  assert.ok(out.endsWith(tail));
  assert.ok(out.length <= 2200);
  assert.equal(makeTail({ required: 'Go #Sponsored', disclose: true }), 'Go #Sponsored', 'no second label');
  assert.equal(trim('one two three', 9), 'one two…');
  assert.deepEqual(tagsFrom('a #money #tips #money'), ['money', 'tips']);
});

test('Claude’s picks are checked: lengths, overlaps and nonsense', () => {
  const lines = Array.from({ length: 20 }, (_, i) => ({ start: i * 10, end: i * 10 + 9, text: 'x' }));
  const c = (first, last, score) => ({ first, last, score, title: ' T ', hook: 'h', caption: 'c', hashtags: ['#a b', 'c!', '#'], reason: 'r' });
  const got = tidyClips([c(0, 19, 90), c(3, 5, 80), c(10, 12, 999), c(99, 100, 70), c(8, 7, 60), c(16, 16, 50)], lines, { clipsPerDay: 6, maxSeconds: 60 });
  assert.deepEqual(got.map((g) => g.start), [99.85, 0]);
  assert.ok(got.every((g) => g.end - g.start <= 60 && g.score <= 100));
  assert.equal(got[0].caption, 'c\n\n#ab #c');
  assert.equal(tidyClips([c(0, 2, 9), c(4, 6, 8), c(8, 10, 7)], lines, { clipsPerDay: 2, maxSeconds: 60 }).length, 2);
});

test('links and durations', () => {
  assert.equal(videoIdFrom('https://youtu.be/dQw4w9WgXcQ?t=1'), 'dQw4w9WgXcQ');
  assert.equal(videoIdFrom('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5'), 'dQw4w9WgXcQ');
  assert.equal(videoIdFrom('https://evil.example/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(videoIdFrom('https://www.youtube.com/shorts/dQw4w9WgXcQ'), null);
  assert.equal(parseDuration('PT1H2M3S'), 3723);
});

test('bad input is refused', () => {
  assert.throws(() => cleanSettings({ slots: ['8am'] }, DEFAULT_SETTINGS));
  assert.throws(() => cleanSettings({ timezone: 'Mars/Base' }, DEFAULT_SETTINGS));
  assert.throws(() => cleanSettings({ clipsPerDay: 500 }, DEFAULT_SETTINGS));
  assert.throws(() => cleanSettings({ claudeModel: '--evil' }, DEFAULT_SETTINGS));
  assert.throws(() => cleanCampaign({ name: 'x', rate: 1, sources: ['nope'], platforms: ['tiktok'] }));
});
