// Runs the real API clients against answers shaped like the ones in the official docs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createApp } from '../server.js';
import { DEMO_SERVICES } from '../src/demo.js';

const realFetch = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const CC = 'ccccccccccc';
const LOCKED = 'lllllllllll';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'money-'));

function fakeInternet(calls, opts = {}) {
  let creates = 0;
  return async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    calls.push({ url, init });
    const p = url.pathname;
    if (url.hostname === 'www.googleapis.com') {
      if (p.endsWith('/search')) {
        const id = url.searchParams.get('videoLicense') ? CC : LOCKED;
        return json({ items: url.searchParams.get('videoDuration') === 'short' ? [] : [{ id: { videoId: id }, snippet: { title: 't' } }] });
      }
      if (p.endsWith('/videos')) {
        return json({
          items: url.searchParams.get('id').split(',').map((id) => ({
            id,
            snippet: { title: `Great talk ${id}`, channelId: 'ch', channelTitle: 'Sam', publishedAt: new Date(Date.now() - 3 * 86400e3).toISOString(), liveBroadcastContent: 'none' },
            statistics: { viewCount: id === LOCKED ? '9000000' : '300000', likeCount: '9000', commentCount: '900' },
            contentDetails: { duration: 'PT30M' },
            status: { license: id === CC ? 'creativeCommon' : 'youtube' },
          })),
        });
      }
      return json({ items: [{ id: 'ch', statistics: { subscriberCount: '10000' } }] });
    }
    if (url.hostname === 'aiclipping.ssemble.com') {
      if (p.endsWith('/shorts/create')) return json({ data: { requestId: `665a1b2c3d4e5f6a7b8c9d0${creates++}`, status: 'processing', creditsUsed: 1 } });
      if (p.endsWith('/status')) return json({ data: { status: 'completed', progress: 100, stepMessage: 'Task complete!' } });
      return json({
        data: {
          shorts: [90, 75, 40].map((viral_score, i) => ({
            id: `clip-${i}`, title: `Clip ${i}`, description: 'Wow #tips', viral_score, duration: 40, video_url: `https://cf.ssemble.com/${i}.mp4`, error: false,
          })),
        },
      });
    }
    if (url.hostname === 'cf.ssemble.com') return new Response('fake video bytes');
    if (url.hostname === 'api.upload-post.com') {
      if (p.endsWith('/users')) return json({ success: true, profiles: [{ username: 'money', social_accounts: { tiktok: { handle: '@me' }, youtube: { handle: 'me' }, instagram: '', facebook: { handle: 'p', reauth_required: true } } }] });
      if (p.endsWith('/upload')) return opts.upload?.() || json({ success: true, job_id: 'job1', scheduled_date: 'x' }, 202);
    }
    throw new Error(`Unexpected call: ${url}`);
  };
}

async function start(options = {}) {
  const store = new Store(tmp());
  store.db.keys = { youtube: 'y', ssemble: 's', uploadpost: 'u' };
  store.db.settings.niches = ['history'];
  const app = createApp({ store, ...options });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (p, body, headers = {}) => {
    const r = await realFetch(base + p, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, headers: r.headers, body: await r.json() };
  };
  return { ...app, store, base, call };
}

test('one button finds a cleared video, clips it, and posts it', async (t) => {
  const calls = [];
  globalThis.fetch = fakeInternet(calls);
  const app = await start();
  t.after(() => { globalThis.fetch = realFetch; app.server.close(); });

  let r = await app.call('/api/today', {});
  assert.equal(r.status, 200, r.body.error);
  const create = calls.find((c) => c.url.pathname.endsWith('/shorts/create'));
  const sent = JSON.parse(create.init.body);
  assert.match(sent.url, new RegExp(CC), 'picks the cleared video even though the locked one has 30x the views');
  assert.deepEqual([sent.start, sent.end], [0, 1200]);
  assert.equal(create.init.headers['X-API-Key'], 's');
  assert.ok(calls.every((c) => !/youtube\.com/.test(c.url.hostname)), 'never fetches video from YouTube itself');

  await app.pipeline.tick();
  const [job] = app.store.db.jobs;
  assert.equal(job.status, 'ready');
  assert.deepEqual(job.clips.map((c) => c.selected), [true, true, false]);

  r = await app.call('/api/post', { jobId: job.id });
  assert.deepEqual(r.body.result, { scheduled: 2, failed: 0 });
  const uploads = calls.filter((c) => c.url.pathname.endsWith('/upload'));
  assert.equal(uploads.length, 2);
  const form = uploads[0].init.body;
  assert.deepEqual(form.getAll('platform[]'), ['tiktok', 'youtube'], 'skips accounts that are not linked or need a new login');
  assert.equal(uploads[0].init.headers.Authorization, 'Apikey u');
  assert.match(form.get('tiktok_title'), /by Sam \(CC BY\)/);
  assert.ok(Date.parse(form.get('scheduled_date')) > Date.now());
  assert.equal(await form.get('video').text(), 'fake video bytes');
  assert.notEqual(form.get('scheduled_date'), uploads[1].init.body.get('scheduled_date'));

  r = await app.call('/api/post', { jobId: job.id });
  assert.equal(r.status, 400, 'pressing the button again does not post twice');
  assert.equal(calls.filter((c) => c.url.pathname.endsWith('/upload')).length, 2);

  r = await app.call('/api/today', {});
  assert.match(r.body.error, /No video is cleared|credits/);
  assert.ok(!JSON.stringify(r.body).includes('"youtube":"y"'), 'keys are never sent to the browser');
});

test('a dropped connection is retried with the same duplicate guard', async (t) => {
  const calls = [];
  let fail = true;
  globalThis.fetch = fakeInternet(calls, { upload: () => { if (fail) throw new Error('socket'); } });
  const app = await start();
  t.after(() => { globalThis.fetch = realFetch; app.server.close(); });
  await app.call('/api/today', {});
  await app.pipeline.tick();
  const [job] = app.store.db.jobs;
  let r = await app.call('/api/post', { jobId: job.id });
  assert.deepEqual(r.body.result, { scheduled: 0, failed: 2 });
  assert.equal(job.status, 'ready');
  fail = false;
  r = await app.call('/api/post', { jobId: job.id });
  assert.deepEqual(r.body.result, { scheduled: 2, failed: 0 });
  const up = calls.filter((c) => c.url.pathname.endsWith('/upload'));
  assert.equal(up[0].init.headers['Idempotency-Key'], up[2].init.headers['Idempotency-Key']);
  assert.equal(up[0].init.body.get('scheduled_date'), up[2].init.body.get('scheduled_date'));
});

test('videos without permission cannot be clipped until you record it', async (t) => {
  globalThis.fetch = fakeInternet([]);
  const app = await start();
  t.after(() => { globalThis.fetch = realFetch; app.server.close(); });
  await app.call('/api/scan', {});
  let r = await app.call('/api/clip', { id: LOCKED });
  assert.match(r.body.error, /permission/);
  await app.call('/api/permission', { id: LOCKED, note: 'Sam, email' });
  r = await app.call('/api/clip', { id: LOCKED });
  assert.equal(r.status, 200, r.body.error);
  r = await app.call('/api/clip', { id: CC });
  assert.match(r.body.error, /credits/, 'the daily credit limit holds');
});

test('campaign clips use the campaign text, platforms and disclosure', async (t) => {
  const calls = [];
  globalThis.fetch = fakeInternet(calls);
  const app = await start();
  t.after(() => { globalThis.fetch = realFetch; app.server.close(); });
  let r = await app.call('/api/campaign', { name: 'Pod', rate: 2, sources: [`https://youtu.be/${LOCKED}`], platforms: ['tiktok'], required: '@pod #ad' });
  assert.equal(r.status, 200, r.body.error);
  assert.equal(r.body.candidates[0].rights, 'campaign');
  assert.ok(r.body.candidates[0].estimate > 0);
  await app.call('/api/today', {});
  await app.pipeline.tick();
  await app.call('/api/post', { jobId: app.store.db.jobs[0].id });
  const form = calls.find((c) => c.url.pathname.endsWith('/upload')).init.body;
  assert.deepEqual(form.getAll('platform[]'), ['tiktok']);
  assert.match(form.get('tiktok_title'), /@pod #ad$/);
  assert.equal(form.get('paid_partnership'), 'true');
});

test('other websites and strangers are kept out', async (t) => {
  const open = await start({ services: DEMO_SERVICES });
  const locked = await start({ services: DEMO_SERVICES, password: 'hunter22' });
  t.after(() => { open.server.close(); locked.server.close(); });
  assert.equal((await open.call('/api/scan', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await locked.call('/api/state')).status, 401);
  assert.equal((await locked.call('/api/login', { password: 'nope' })).status, 401);
  const ok = await locked.call('/api/login', { password: 'hunter22' });
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await locked.call('/api/state', undefined, { Cookie: cookie })).status, 200);
});

test('never ticks more clips than your daily limit', async (t) => {
  globalThis.fetch = fakeInternet([]);
  const app = await start();
  t.after(() => { globalThis.fetch = realFetch; app.server.close(); });
  Object.assign(app.store.db.settings, { creditsPerDay: 2, clipsPerDay: 3 });
  await app.call('/api/today', {});
  await app.pipeline.tick();
  const [job] = app.store.db.jobs;
  assert.equal(job.requests.length, 2);
  assert.equal(job.clips.filter((c) => c.selected).length, 3);
});

test('progress survives a restart', async () => {
  const dir = tmp();
  const a = new Store(dir);
  a.db.jobs.push({ id: 'j', createdAt: new Date().toISOString(), status: 'clipping', clips: [], requests: [], video: {} });
  a.save();
  assert.equal(new Store(dir).db.jobs[0].status, 'clipping');
});
