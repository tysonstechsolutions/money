// Everything the app remembers lives in one JSON file, so it survives restarts.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_SETTINGS = {
  niches: ['personal finance', 'ai tools', 'true crime', 'fitness'],
  approvedChannels: [], // channels you own or have permission to clip, e.g. "@name"
  language: 'en',
  regionCode: 'US',
  timezone: 'America/New_York',
  slots: ['08:00', '11:00', '13:00', '16:00', '19:00', '21:00'],
  platforms: ['tiktok', 'instagram', 'youtube', 'facebook', 'threads', 'x', 'bluesky', 'linkedin'],
  clipsPerDay: 6,
  minClipScore: 60,
  clipLength: 'under60sec',
  hookTitle: true,
  creditsPerDay: 1,
  creditsPerMonth: 30,
  autoPrepare: true,
  autoPrepareAt: '06:00',
  profile: 'money',
};

const EMPTY = {
  settings: DEFAULT_SETTINGS,
  keys: { youtube: '', ssemble: '', uploadpost: '' },
  campaigns: [],
  permissions: {}, // videoId -> { note, at }
  used: {}, // videoId -> ISO date it was clipped
  skipped: {}, // videoId -> ISO date
  scan: null, // { at, candidates, warnings }
  jobs: [],
  credits: [], // ISO dates, one per credit spent
  lastAutoDay: '',
};

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'db.json');
    this.clipDir = path.join(dir, 'clips');
    fs.mkdirSync(this.clipDir, { recursive: true });
    let saved = {};
    if (fs.existsSync(this.file)) saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    this.db = { ...structuredClone(EMPTY), ...saved };
    this.db.settings = { ...DEFAULT_SETTINGS, ...saved.settings };
    this.db.keys = { ...EMPTY.keys, ...saved.keys };
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  // Environment variables win over keys typed into the Setup page.
  key(name) {
    const env = {
      youtube: 'YOUTUBE_API_KEY',
      ssemble: 'SSEMBLE_API_KEY',
      uploadpost: 'UPLOAD_POST_API_KEY',
    }[name];
    return process.env[env] || this.db.keys[name] || '';
  }

  creditsUsed(prefix) {
    return this.db.credits.filter((d) => d.startsWith(prefix)).length;
  }

  // YouTube's rules: public stats may only be stored for 30 days.
  purge(now = Date.now()) {
    const old = now - 29 * 86400e3;
    if (this.db.scan && Date.parse(this.db.scan.at) < old) this.db.scan = null;
    for (const job of this.db.jobs) {
      if (Date.parse(job.createdAt) >= old) continue;
      job.video = { id: job.video.id, url: job.video.url, title: 'Older video', channel: '' };
      for (const clip of job.clips) {
        if (clip.file) fs.rmSync(path.join(this.clipDir, clip.file), { force: true });
        clip.file = null;
      }
    }
  }
}
