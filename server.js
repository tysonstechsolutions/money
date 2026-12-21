// Web server for the app. No packages to install: it only uses what ships with Node.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline as pipe } from 'node:stream/promises';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, Store } from './src/store.js';
import { Pipeline, UserError } from './src/pipeline.js';
import { DEMO_CAMPAIGN, demoServices } from './src/demo.js';
import { cleanCampaign, cleanClip, cleanSettings } from './src/validate.js';
import { videoIdFrom } from './src/youtube.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mp4': 'video/mp4' };
const sha = (s) => createHash('sha256').update(s).digest();

export function createApp({ store, services, demo = false, password = '' }) {
  const pipeline = new Pipeline(store, services);
  const sessions = new Set();
  let failedLogins = 0;
  const { db } = store;

  const state = () => ({
    demo,
    busy: pipeline.busy,
    settings: db.settings,
    platforms: PLATFORMS,
    accounts: {
      googleKeys: Boolean(db.secrets.googleId && db.secrets.googleSecret),
      youtube: demo ? 'Demo channel' : db.secrets.google?.refresh ? db.secrets.google.channel : '',
      metaKeys: Boolean(db.secrets.metaId && db.secrets.metaSecret),
      pages: (demo ? [pipeline.services.meta.page()] : db.secrets.meta?.pages || []).map((p) => ({ id: p.id, name: p.name, ig: p.igName })),
      page: pipeline.services.meta.page()?.id || '',
    },
    campaigns: db.campaigns,
    scan: db.scan && { at: db.scan.at, warnings: db.scan.warnings },
    candidates: pipeline.candidates(),
    jobs: db.jobs.slice(0, 40).map((j) => pipeline.view(j)),
  });

  const findJob = (id) => {
    const job = db.jobs.find((j) => j.id === id);
    if (!job) throw new UserError('Those clips are gone.');
    return job;
  };

  // "METHOD /path" -> handler(body). Every handler answers with fresh state unless it returns something.
  const routes = {
    'GET /api/state': () => {},
    'POST /api/today': () => pipeline.getTodaysClips(),
    'POST /api/scan': () => pipeline.scan(),
    'POST /api/clip': (b) => pipeline.makeClips(String(b.id)),
    'POST /api/post': (b) => pipeline.postAll(String(b.jobId)),
    'POST /api/retry': (b) => pipeline.retry(b.clipId, b.platform),
    'POST /api/tiktok-done': (b) => pipeline.tiktokDone(b.clipId),
    'GET /api/tools': async () => {
      const [claude, clipper] = await Promise.all([pipeline.services.claude.status(), pipeline.services.clipper.check()]);
      return { claude, clipper };
    },
    'POST /api/google-keys': (b) => {
      const id = String(b.id || '').trim();
      if (!/\.apps\.googleusercontent\.com$/.test(id)) throw new UserError('The client ID should end in .apps.googleusercontent.com');
      Object.assign(db.secrets, { googleId: id, googleSecret: String(b.secret || '').trim(), google: null });
    },
    'POST /api/google-start': (_b, req) => ({ url: pipeline.services.google.signInUrl(`http://${req.headers.host}/oauth/google`) }),
    'POST /api/meta-connect': async (b) => {
      if (b.id?.trim()) db.secrets.metaId = b.id.trim();
      if (b.secret?.trim()) db.secrets.metaSecret = b.secret.trim();
      await pipeline.services.meta.connect(String(b.token || ''));
    },
    'POST /api/meta-page': (b) => {
      if (db.secrets.meta?.pages.some((p) => p.id === b.id)) db.secrets.meta.chosen = b.id;
    },
    'POST /api/link': (b) => pipeline.addLink(String(b.link || ''), String(b.note || '').slice(0, 300)),
    'POST /api/permission': (b) => pipeline.approve(String(b.id), String(b.note || '').slice(0, 300)),
    'POST /api/skip': (b) => {
      db.skipped[String(b.id)] = new Date().toISOString();
    },
    'POST /api/clip-edit': (b) => {
      const clip = findJob(b.jobId).clips.find((c) => c.id === b.clipId);
      if (!clip) throw new UserError('That clip is gone.');
      if (clip.post) throw new UserError('That clip has already been sent.');
      Object.assign(clip, cleanClip(b));
    },
    'POST /api/job-dismiss': (b) => {
      pipeline.dismiss(findJob(b.jobId));
    },
    'POST /api/settings': (b) => {
      db.settings = cleanSettings(b, db.settings);
    },
    'POST /api/campaign': async (b) => {
      const clean = cleanCampaign(b);
      const existing = db.campaigns.find((c) => c.id === b.id);
      if (existing) Object.assign(existing, clean);
      else db.campaigns.push({ id: randomUUID(), ...clean });
      store.save();
      if (pipeline.services.google.connected() && clean.sources.length) await pipeline.addVideos(clean.sources.map(videoIdFrom), 'campaign');
    },
    'POST /api/campaign-delete': (b) => {
      db.campaigns = db.campaigns.filter((c) => c.id !== b.id);
    },
  };

  const send = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  const readBody = async (req) => {
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 200_000) throw new UserError('That is too much text.');
    }
    return text ? JSON.parse(text) : {};
  };

  const sendFile = (req, res, file) => {
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      return send(res, 404, { error: 'Not found' });
    }
    const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (m && Number(m[1]) < size) {
      const start = Number(m[1]);
      const end = Math.max(start, m[2] ? Math.min(Number(m[2]), size - 1) : size - 1);
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': size });
    return fs.createReadStream(file).pipe(res);
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://app');
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' https://i.ytimg.com; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      // Without a password the app only answers to this computer, by name, so other sites can't reach it.
      if (!password && !['localhost', '127.0.0.1', '[::1]'].includes(host)) return send(res, 403, { error: 'Open the app at http://localhost' });
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Blocked.' });
        const wanted = url.pathname === '/api/file' ? /^application\/octet-stream/ : /^application\/json/;
        if (!wanted.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'Wrong kind of request.' });
      }
      if (password) {
        if (req.method === 'POST' && url.pathname === '/api/login') {
          const { password: tried } = await readBody(req);
          await new Promise((r) => setTimeout(r, Math.min(5000, failedLogins * 250)));
          if (!timingSafeEqual(sha(String(tried)), sha(password))) {
            failedLogins++;
            return send(res, 401, { error: 'Wrong password.', login: true });
          }
          failedLogins = 0;
          const token = randomBytes(32).toString('hex');
          sessions.add(token);
          const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
          return send(res, 200, { ok: true }, { 'Set-Cookie': `money=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}` });
        }
        const token = /(?:^|;\s*)money=([0-9a-f]{64})/.exec(req.headers.cookie || '')?.[1];
        const open = ['/', '/app.js', '/style.css', '/oauth/google'].includes(url.pathname);
        if (!open && !sessions.has(token)) return send(res, 401, { error: 'Please log in.', login: true });
      }

      // Google sends you back here after you sign in. The secret `state` value proves it's the sign-in we started.
      if (req.method === 'GET' && url.pathname === '/oauth/google') {
        let note = 'youtube-ok';
        try {
          if (url.searchParams.get('error')) throw new Error('The YouTube sign-in was cancelled.');
          await pipeline.services.google.finishSignIn(Object.fromEntries(url.searchParams));
        } catch (err) {
          note = err.message;
        }
        res.writeHead(303, { Location: `/#setup=${encodeURIComponent(note)}` });
        return res.end();
      }
      if (req.method === 'POST' && url.pathname === '/api/file') {
        const tmp = path.join(store.workDir, `upload-${randomUUID()}`);
        try {
          await pipe(req, fs.createWriteStream(tmp));
          pipeline.addFile(tmp, { title: (url.searchParams.get('title') || '').slice(0, 150), campaignId: url.searchParams.get('campaign') });
        } finally {
          fs.rmSync(tmp, { force: true });
        }
        return send(res, 200, { ...state(), result: null });
      }

      const handler = routes[`${req.method} ${url.pathname}`];
      if (handler) {
        const result = await handler(req.method === 'POST' ? await readBody(req) : {}, req);
        if (req.method === 'POST') store.save();
        return send(res, 200, { ...state(), result: result ?? null });
      }
      if (req.method !== 'GET') return send(res, 404, { error: 'Not found' });
      const clip = /^\/clips\/([\w-]+\.mp4)$/.exec(url.pathname);
      if (clip) return sendFile(req, res, path.join(store.clipDir, clip[1]));
      const page = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' }[url.pathname];
      return page ? sendFile(req, res, path.join(ROOT, 'public', page)) : send(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!(err instanceof UserError)) console.error(err);
      return send(res, err instanceof UserError ? 400 : 502, { error: err.message || 'Something went wrong.' });
    }
  });
  return { server, pipeline };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes('--demo');
  const store = new Store(process.env.DATA_DIR || path.join(ROOT, demo ? 'data-demo' : 'data'));
  if (demo) {
    store.db.settings.autoPrepare = false;
    if (!store.db.campaigns.length) store.db.campaigns = [DEMO_CAMPAIGN];
  }
  const password = process.env.APP_PASSWORD || '';
  const { server, pipeline } = createApp({ store, services: demo ? demoServices() : undefined, demo, password });
  const port = Number(process.env.PORT || 4321);
  server.listen(port, password ? '0.0.0.0' : '127.0.0.1', () => {
    console.log(`\n  Ready. Open this in your browser:  http://localhost:${port}\n`);
    if (demo) console.log('  Demo mode: everything is pretend and nothing gets posted.\n');
  });
  const tick = async () => {
    store.purge();
    await pipeline.tick().catch((err) => console.error(err));
    setTimeout(tick, demo ? 1000 : 5000);
  };
  tick();
}
