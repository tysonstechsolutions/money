// The real app and the real Google and Meta clients, against answers shaped like the ones in the official docs.
// Claude and the clip maker are stand-ins here; test/clipper.test.js covers the real clip maker.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { createApp } from '../server.js';
import { realServices } from '../src/pipeline.js';
import { Meta } from '../src/meta.js';
import { demoServices } from '../src/demo.js';

const realFetch = globalThis.fetch;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const CC = 'ccccccccccc';
const LOCKED = 'lllllllllll';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'money-'));

function fakeInternet(calls, hooks = {}) {
  return async (input, init = {}) => {
    const url = new URL(input);
    const p = url.pathname;
    const name = `${init.method || 'GET'} ${url.hostname}${p}`;
    calls.push({ name, url, init, json: typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : null });
    const special = hooks.on?.(name, calls);
    if (special) return special;
    if (p === '/youtube/v3/search') {
      const id = url.searchParams.get('videoLicense') ? CC : LOCKED;
      return json({ items: url.searchParams.get('videoDuration') === 'short' ? [] : [{ id: { videoId: id }, snippet: { title: 't' } }] });
    }
    if (p === '/youtube/v3/videos') {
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
    if (p === '/youtube/v3/channels') return json({ items: [{ id: 'ch', snippet: { title: 'My Channel' }, statistics: { subscriberCount: '10000' } }] });
    if (url.hostname === 'oauth2.googleapis.com') return json({ access_token: 'fresh', refresh_token: 'r', expires_in: 3600 });
    if (name === 'POST www.googleapis.com/upload/youtube/v3/videos') return json({}, 200, { location: `https://up.example/session${calls.length}` });
    if (url.hostname === 'up.example') return json({ id: 'newVideo123' });
    if (p.endsWith('/oauth/access_token')) return json({ access_token: 'long' });
    if (p.endsWith('/me/accounts')) return json({ data: [{ id: 'pg', name: 'My Page', access_token: 'ptok', instagram_business_account: { id: 'ig', username: 'me' } }] });
    if (url.hostname === 'rupload.facebook.com') return json({ success: true });
    if (p.endsWith('/pg/video_reels')) return json(JSON.parse(init.body).upload_phase === 'start' ? { video_id: 'fbv' } : { success: true });
    if (p.endsWith('/ig/media')) return json({ id: 'box' });
    if (p.endsWith('/box')) return json({ status_code: 'FINISHED' });
    if (p.endsWith('/ig/media_publish')) return json({ id: 'media1' });
    if (p.endsWith('/media1')) return json({ permalink: 'https://www.instagram.com/reel/abc/' });
    throw new Error(`Unexpected call: ${name}`);
  };
}

const lines = Array.from({ length: 12 }, (_, i) => ({ start: i * 20, end: i * 20 + 19, text: `Line ${i}` }));
const fakeClaude = {
  status: async () => ({ installed: true, loggedIn: true }),
  ask: async ({ input }) => (input.startsWith('[')
    ? { id: JSON.parse(input).at(-1).id, why: 'Because.' }
    : { clips: [90, 75, 20].map((score, i) => ({ first: i * 3, last: i * 3 + 1, title: `Clip ${i}`, hook: 'Hook', caption: 'Wow', hashtags: ['#tips'], score, reason: 'r' })) }),
};
const fakeClipper = {
  check: async () => true,
  download: async () => ({}),
  transcribe: async () => ({ lines, words: lines.map((l) => [l.text, l.start, l.end]) }),
  render: async (_f, _n, { out }) => fs.writeFileSync(out, 'fake video bytes'),
};

async function start(t, { hooks, password, services } = {}) {
  const calls = [];
  globalThis.fetch = fakeInternet(calls, hooks);
  const store = new Store(tmp());
  store.db.settings.niches = ['history'];
  store.db.settings.autoPrepare = false;
  Object.assign(store.db.secrets, {
    googleId: 'x.apps.googleusercontent.com', googleSecret: 's', google: { refresh: 'r', access: 'tok', expires: Date.now() + 9e6, channel: 'Me' },
    metaId: '1', metaSecret: '2', meta: { chosen: 'pg', pages: [{ id: 'pg', name: 'My Page', token: 'ptok', ig: 'ig', igName: 'me' }] },
  });
  const app = createApp({ store, password, services: services || { ...realServices(store), meta: new Meta(store, 1), claude: fakeClaude, clipper: fakeClipper } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => { globalThis.fetch = realFetch; app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (p, body, headers = {}) => {
    const r = await realFetch(base + p, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, headers: r.headers, body: await r.json() };
  };
  const clip = async () => {
    const r = await call('/api/today', {});
    assert.equal(r.status, 200, r.body.error);
    await app.pipeline.work(store.db.jobs[0]);
    return store.db.jobs[0];
  };
  return { ...app, store, base, call, calls, clip };
}

test('one button finds a cleared video, clips it, and posts it', async (t) => {
  const app = await start(t);
  const job = await app.clip();
  assert.equal(job.video.id, CC, 'picks the cleared video even though the locked one has 30x the views');
  assert.equal(job.status, 'ready', job.error);
  assert.deepEqual(job.clips.map((c) => c.selected), [true, true, false]);

  const r = await app.call('/api/post', { jobId: job.id });
  assert.deepEqual(r.body.result, { clips: 2, failed: 0, tiktok: true });
  const starts = app.calls.filter((c) => c.name.startsWith('POST www.googleapis.com/upload'));
  assert.equal(starts.length, 2);
  const yt = starts[0].json;
  assert.equal(starts[0].init.headers.Authorization, 'Bearer tok');
  assert.equal(yt.status.privacyStatus, 'private');
  assert.equal(yt.status.publishAt, job.clips[0].post.at);
  assert.match(yt.snippet.description, /by Sam \(CC BY\)/);
  assert.deepEqual(yt.snippet.tags, ['tips']);
  const fb = app.calls.find((c) => c.name.endsWith('/pg/video_reels') && c.json.upload_phase === 'finish').json;
  assert.equal(fb.video_state, 'SCHEDULED');
  assert.equal(fb.scheduled_publish_time * 1000, Date.parse(job.clips[0].post.at));
  assert.ok(!app.calls.some((c) => c.name.endsWith('/ig/media')), 'Instagram waits until the post is due');
  assert.equal(job.clips[0].post.targets.tiktok.status, 'todo');

  assert.equal((await app.call('/api/post', { jobId: job.id })).status, 400, 'pressing the button again does not post twice');

  for (const c of job.clips.slice(0, 2)) c.post.at = new Date(Date.now() - 1000).toISOString();
  await app.pipeline.tick();
  await app.pipeline.tick();
  assert.equal(job.clips[0].post.targets.instagram.url, 'https://www.instagram.com/reel/abc/');
  assert.equal(app.calls.filter((c) => c.name.endsWith('/media_publish')).length, 1, 'late posts go out one at a time, not all at once');
  assert.ok(!JSON.stringify((await app.call('/api/state')).body).includes('ptok'), 'secrets are never sent to the browser');
});

test('an interrupted YouTube upload carries on instead of posting twice', async (t) => {
  let drop = true;
  const app = await start(t, {
    hooks: {
      on: (name, calls) => {
        if (!name.startsWith('PUT up.example')) return null;
        const check = calls.at(-1).init.headers['Content-Range']?.startsWith('bytes */');
        if (check) return new Response(null, { status: 308, headers: { range: 'bytes=0-3' } });
        if (drop) throw new Error('connection lost');
        return null;
      },
    },
  });
  app.store.db.settings.platforms = ['youtube'];
  app.store.db.settings.clipsPerDay = 1;
  const job = await app.clip();
  await app.call('/api/post', { jobId: job.id });
  const target = job.clips[0].post.targets.youtube;
  assert.equal(target.status, 'waiting');
  drop = false;
  await app.pipeline.tick();
  assert.equal(target.status, 'scheduled', target.error);
  assert.equal(app.calls.filter((c) => c.name.startsWith('POST www.googleapis.com/upload')).length, 1);
  assert.equal(app.calls.at(-1).init.headers['Content-Range'], 'bytes 4-15/16');
});

test('Instagram never publishes the same clip twice', async (t) => {
  let published = false;
  const app = await start(t, {
    hooks: {
      on: (name) => {
        if (name.endsWith('/media_publish')) { published = true; throw new Error('answer got lost'); }
        if (name.endsWith('/box') && published) return json({ status_code: 'PUBLISHED' });
        return null;
      },
    },
  });
  app.store.db.settings.platforms = ['instagram'];
  app.store.db.settings.clipsPerDay = 1;
  const job = await app.clip();
  await app.call('/api/post', { jobId: job.id });
  const target = job.clips[0].post.targets.instagram;
  job.clips[0].post.at = new Date(Date.now() - 1000).toISOString();
  await app.pipeline.tick();
  assert.equal(target.status, 'waiting');
  await app.pipeline.tick();
  assert.equal(target.status, 'live');
  assert.equal(app.calls.filter((c) => c.name.endsWith('/media_publish')).length, 1);
});

test('a refused post shows why and can be retried', async (t) => {
  let refuse = true;
  const app = await start(t, { hooks: { on: (name) => (refuse && name.endsWith('/pg/video_reels') ? json({ error: { message: 'Page is restricted' } }, 400) : null) } });
  app.store.db.settings.platforms = ['facebook'];
  const job = await app.clip();
  const r = await app.call('/api/post', { jobId: job.id });
  assert.equal(r.body.result.failed, 2);
  const target = job.clips[0].post.targets.facebook;
  assert.match(target.error, /Page is restricted/);
  refuse = false;
  await app.call('/api/retry', { clipId: job.clips[0].id, platform: 'facebook' });
  assert.equal(target.status, 'scheduled');
});

test('videos without permission cannot be clipped until you record it', async (t) => {
  const app = await start(t);
  await app.call('/api/scan', {});
  let r = await app.call('/api/clip', { id: LOCKED });
  assert.match(r.body.error, /permission/);
  await app.call('/api/permission', { id: LOCKED, note: 'Sam, email' });
  r = await app.call('/api/clip', { id: LOCKED });
  assert.equal(r.status, 200, r.body.error);
});

test('campaign clips use the campaign text, platforms and disclosure', async (t) => {
  const app = await start(t);
  const r = await app.call('/api/campaign', { name: 'Pod', rate: 2, sources: [`https://youtu.be/${LOCKED}`], platforms: ['youtube'], required: '@pod' });
  assert.equal(r.status, 200, r.body.error);
  assert.ok(r.body.candidates[0].estimate > 0);
  const job = await app.clip();
  await app.call('/api/post', { jobId: job.id });
  assert.deepEqual(Object.keys(job.clips[0].post.targets), ['youtube']);
  const yt = app.calls.find((c) => c.name.startsWith('POST www.googleapis.com/upload')).json;
  assert.match(yt.snippet.description, /@pod #ad$/);
  assert.equal(yt.paidProductPlacementDetails.hasPaidProductPlacement, true);
});

test('clipping picks up where it left off after a restart', async (t) => {
  const app = await start(t);
  await app.call('/api/today', {});
  const saved = new Store(app.store.dir);
  assert.equal(saved.db.jobs[0].status, 'clipping');
  const again = createApp({ store: saved, services: { ...realServices(saved), claude: fakeClaude, clipper: fakeClipper } });
  saved.db.jobs[0].stage = 'pick';
  await again.pipeline.work(saved.db.jobs[0]);
  assert.equal(saved.db.jobs[0].status, 'ready', saved.db.jobs[0].error);
});

test('signing in to YouTube, and refusing a forged sign-in', async (t) => {
  const app = await start(t);
  app.store.db.secrets.google = null;
  const url = new URL((await app.call('/api/google-start', {})).body.result.url);
  assert.equal(url.searchParams.get('redirect_uri'), `${app.base}/oauth/google`);
  let r = await realFetch(`${app.base}/oauth/google?code=c&state=forged`, { redirect: 'manual' });
  assert.match(r.headers.get('location'), /expired/);
  assert.equal(app.store.db.secrets.google, null);
  const state = new URL((await app.call('/api/google-start', {})).body.result.url).searchParams.get('state');
  r = await realFetch(`${app.base}/oauth/google?code=c&state=${state}`, { redirect: 'manual' });
  assert.equal(r.headers.get('location'), '/#setup=youtube-ok');
  assert.equal(app.store.db.secrets.google.channel, 'My Channel');
});

test('linking Facebook and Instagram, and adding your own file', async (t) => {
  const app = await start(t);
  app.store.db.secrets.meta = null;
  const r = await app.call('/api/meta-connect', { token: 'short' });
  assert.deepEqual(r.body.accounts.pages, [{ id: 'pg', name: 'My Page', ig: 'me' }]);
  const f = await realFetch(`${app.base}/api/file?title=Mine`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: 'video' });
  assert.equal(f.status, 200);
  const job = app.store.db.jobs[0];
  assert.equal(fs.readFileSync(path.join(app.store.workDir, job.id, 'source.mp4'), 'utf8'), 'video');
  await app.pipeline.work(job);
  assert.equal(job.status, 'ready', job.error);
});

test('other websites and strangers are kept out', async (t) => {
  const open = await start(t, { services: demoServices() });
  const locked = await start(t, { services: demoServices(), password: 'hunter22' });
  assert.equal((await open.call('/api/scan', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await locked.call('/api/state')).status, 401);
  assert.equal((await locked.call('/api/login', { password: 'nope' })).status, 401);
  const ok = await locked.call('/api/login', { password: 'hunter22' });
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await locked.call('/api/state', undefined, { Cookie: cookie })).status, 200);
});
