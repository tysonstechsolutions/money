// The daily routine: find a video -> make clips -> you press Post -> everything is scheduled.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline as pipe } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { YouTube, videoIdFrom } from './youtube.js';
import { Ssemble, planWindows } from './ssemble.js';
import { UploadPost } from './uploadpost.js';
import { estimateCampaign, rank, scoreVideo } from './score.js';
import { localParts, nextSlots } from './schedule.js';

export class UserError extends Error {}

export const REAL_SERVICES = {
  youtube: (key) => new YouTube(key),
  ssemble: (key) => new Ssemble(key),
  uploadpost: (key) => new UploadPost(key),
  download: async (url, file) => {
    if (new URL(url).protocol !== 'https:') throw new Error('Refusing a clip link that is not https.');
    const res = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`The clip could not be downloaded (${res.status}).`);
    await pipe(Readable.fromWeb(res.body), fs.createWriteStream(file));
  },
};

const LABEL = { youtube: 'YouTube', ssemble: 'Ssemble', uploadpost: 'Upload-Post' };

export class Pipeline {
  constructor(store, services = REAL_SERVICES) {
    this.store = store;
    this.services = services;
    this.busy = null; // what is happening right now, for the progress line
    this.ticking = false;
  }

  service(name) {
    const key = this.store.key(name);
    if (!key) throw new UserError(`Add your ${LABEL[name]} key on the Setup page first.`);
    return this.services[name](key);
  }

  async exclusive(label, fn) {
    if (this.busy) throw new UserError(`Still working: ${this.busy}`);
    this.busy = label;
    try {
      return await fn();
    } finally {
      this.busy = null;
      this.store.save();
    }
  }

  // --- 1. Find -------------------------------------------------------------

  liveCampaigns() {
    const today = localParts(new Date(), this.store.db.settings.timezone).day;
    return this.store.db.campaigns.filter((c) => !c.ends || c.ends >= today);
  }

  scan() {
    return this.exclusive('Looking for the best videos…', () => this.scanNow());
  }

  async scanNow() {
    const { db } = this.store;
    const { candidates, warnings } = await this.service('youtube').discover({
      settings: db.settings,
      campaigns: this.liveCampaigns(),
      permissions: db.permissions,
      used: db.used,
      skipped: db.skipped,
    });
    db.scan = { at: new Date().toISOString(), candidates, warnings };
  }

  // Looks up specific videos (a pasted link, a campaign's sources) and puts them on the list.
  async addVideos(ids, rights) {
    const { db } = this.store;
    db.scan ||= { at: new Date(0).toISOString(), candidates: [], warnings: [] };
    const missing = ids.filter((id) => !db.scan.candidates.some((v) => v.id === id));
    if (!missing.length) return;
    const found = await this.service('youtube').details(missing);
    if (!found.length) throw new UserError('YouTube has no public video at that link.');
    db.scan.candidates.push(...found.map((v) => ({ niche: '', campaignId: null, ...v, rights })));
  }

  async addLink(link, note) {
    const id = videoIdFrom(link);
    if (!id) throw new UserError('That isn’t a full YouTube video link. (Shorts links don’t work.)');
    await this.addVideos([id], 'none');
    this.approve(id, note);
    delete this.store.db.used[id];
    delete this.store.db.skipped[id];
    this.store.save();
  }

  approve(id, note) {
    this.store.db.permissions[id] = { note, at: new Date().toISOString() };
    this.store.save();
  }

  // Scored on read, so edits to campaigns and permissions show up right away.
  candidates() {
    const { db } = this.store;
    const live = this.liveCampaigns();
    const list = (db.scan?.candidates || [])
      .filter((v) => !db.used[v.id] && !db.skipped[v.id])
      .map((v) => {
        const campaign = live.find((c) => c.sources.some((s) => videoIdFrom(s) === v.id)) || null;
        let { rights } = v;
        if (campaign) rights = 'campaign';
        else if (db.permissions[v.id]) rights = 'permission';
        else if (rights === 'campaign') rights = v.creativeCommons ? 'cc' : 'none';
        const accounts = campaign?.platforms.length || 0;
        return {
          ...v,
          ...scoreVideo(v),
          rights,
          campaign: campaign && { id: campaign.id, name: campaign.name, rate: campaign.rate },
          estimate: estimateCampaign(campaign, db.settings.clipsPerDay * accounts),
        };
      });
    return rank(list);
  }

  // --- 2. Clip -------------------------------------------------------------

  creditsLeftToday() {
    const { db } = this.store;
    const day = localParts(new Date(), db.settings.timezone).day;
    const today = db.settings.creditsPerDay - this.store.creditsUsed(day);
    const month = db.settings.creditsPerMonth - this.store.creditsUsed(day.slice(0, 7));
    return Math.max(0, Math.min(today, month));
  }

  makeClips(videoId) {
    return this.exclusive('Sending the video to the clip maker…', () => this.makeClipsNow(videoId));
  }

  async makeClipsNow(videoId) {
    const { db } = this.store;
    const list = this.candidates();
    const video = videoId ? list.find((v) => v.id === videoId) : list.find((v) => v.rights !== 'none');
    if (!video) {
      throw new UserError(
        videoId
          ? 'That video is no longer on the list. Search again.'
          : 'No video is cleared for reposting yet. Add a paid campaign, or approve one from the list below.',
      );
    }
    if (video.rights === 'none') throw new UserError('You need permission from the creator before clipping this one.');
    const ssemble = this.service('ssemble');
    const credits = this.creditsLeftToday();
    if (!credits) throw new UserError('You have used today’s clip credits. You can raise the limit on the Setup page.');

    const campaign = db.campaigns.find((c) => c.id === video.campaign?.id) || null;
    const job = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      status: 'clipping',
      progress: 0,
      message: 'Waiting in line…',
      error: '',
      video: { id: video.id, url: video.url, title: video.title, channel: video.channel, thumb: video.thumb },
      rights: video.rights,
      campaign: campaign && {
        id: campaign.id, name: campaign.name, required: campaign.required, platforms: campaign.platforms, paid: campaign.disclose,
      },
      requests: [],
      clips: [],
    };
    const windows = planWindows(video.seconds, credits);
    const perWindow = Math.min(12, Math.ceil(db.settings.clipsPerDay / windows.length));
    for (const w of windows) {
      try {
        const id = await ssemble.create({ url: video.url, ...w, settings: db.settings, maxShorts: perWindow });
        job.requests.push({ id, ...w, status: 'processing', progress: 0 });
        db.credits.push(localParts(new Date(), db.settings.timezone).day);
        if (job.requests.length === 1) {
          db.jobs.unshift(job);
          db.used[video.id] = job.createdAt;
        }
        this.store.save(); // a credit was spent: never lose track of it
      } catch (err) {
        if (!job.requests.length) throw err;
        job.error = err.message;
        break;
      }
    }
    return job;
  }

  // The one button: search if the list is stale, then clip the best cleared video.
  getTodaysClips() {
    return this.exclusive('Finding today’s best video…', async () => {
      this.service('ssemble'); // fail before spending searches
      const { db } = this.store;
      const fresh = db.scan && Date.now() - Date.parse(db.scan.at) < 12 * 3600e3;
      if (!fresh || !this.candidates().some((v) => v.rights !== 'none')) await this.scanNow();
      await this.makeClipsNow();
    });
  }

  // Runs every few seconds. Everything it needs is saved, so restarts are harmless.
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const job of this.store.db.jobs.filter((j) => j.status === 'clipping')) {
        try {
          await this.advance(job);
        } catch (err) {
          if (err.status === 401 || err.status === 403 || err.status === 404) {
            job.status = 'failed';
            job.error = err.message;
          } else job.message = `Will retry: ${err.message}`;
        }
        this.store.save();
      }
      await this.autoPrepare();
    } finally {
      this.ticking = false;
    }
  }

  async advance(job) {
    const ssemble = this.service('ssemble');
    for (const r of job.requests.filter((x) => !['done', 'failed'].includes(x.status))) {
      if (r.status !== 'fetching') {
        const s = await ssemble.status(r.id);
        r.progress = s.progress;
        job.message = s.message;
        if (s.status === 'failed' || s.status === 'cancelled') {
          r.status = 'failed';
          job.error = s.reason || 'The clip maker could not process this video.';
        } else if (s.status === 'completed') r.status = 'fetching';
      }
      if (r.status === 'fetching') {
        job.message = 'Saving your clips…';
        for (const c of await ssemble.clips(r.id)) {
          const id = `${job.id}-${job.requests.indexOf(r)}-${c.id.replace(/[^\w-]/g, '')}`;
          if (job.clips.some((x) => x.id === id)) continue;
          const file = `${id}.mp4`;
          await this.services.download(c.url, path.join(this.store.clipDir, file));
          const { url, ...rest } = c;
          job.clips.push({ ...rest, id, file, selected: c.score >= this.store.db.settings.minClipScore, post: null });
        }
        r.status = 'done';
      }
    }
    job.progress = Math.round(job.requests.reduce((s, r) => s + (r.status === 'done' ? 100 : r.progress), 0) / job.requests.length);
    if (job.requests.every((r) => ['done', 'failed'].includes(r.status))) {
      job.clips.sort((a, b) => b.score - a.score);
      for (const c of job.clips.slice(this.store.db.settings.clipsPerDay)) c.selected = false;
      job.status = job.clips.length ? 'ready' : 'failed';
      if (!job.clips.length && !job.error) job.error = 'No clips came back from this video.';
      if (job.clips.length && !job.clips.some((c) => c.selected)) job.clips[0].selected = true;
    }
  }

  async autoPrepare() {
    const { db } = this.store;
    const now = localParts(new Date(), db.settings.timezone);
    if (!db.settings.autoPrepare || this.busy || db.lastAutoDay === now.day || now.time < db.settings.autoPrepareAt) return;
    if (!this.store.key('youtube') || !this.store.key('ssemble')) return;
    if (db.jobs.some((j) => ['clipping', 'ready'].includes(j.status))) return; // you still have clips waiting
    db.lastAutoDay = now.day;
    this.store.save();
    try {
      await this.getTodaysClips();
    } catch (err) {
      if (db.scan) db.scan.warnings = [...(db.scan.warnings || []), err.message];
      console.error('Daily prepare:', err.message);
    }
  }

  // --- 3. Post -------------------------------------------------------------

  async accounts() {
    return (await this.service('uploadpost').accounts(this.store.db.settings.profile)) || [];
  }

  postAll(jobId) {
    return this.exclusive('Uploading and scheduling your clips…', async () => {
      const { db } = this.store;
      const job = db.jobs.find((j) => j.id === jobId);
      if (!job) throw new UserError('Those clips are gone.');
      const clips = job.clips.filter((c) => c.selected && c.post?.status !== 'scheduled');
      if (!clips.length) throw new UserError('Tick at least one clip first.');
      const poster = this.service('uploadpost');
      const linked = await this.accounts();
      const wanted = db.settings.platforms.filter((p) => !job.campaign || job.campaign.platforms.includes(p));
      const platforms = linked.filter((a) => wanted.includes(a.platform) && !a.needsLogin).map((a) => a.platform);
      if (!platforms.length) throw new UserError('No linked accounts can take these clips. Link one on the Setup page.');

      const taken = db.jobs.flatMap((j) => j.clips.map((c) => c.post?.at).filter(Boolean));
      const fresh = nextSlots({ count: clips.length, slots: db.settings.slots, timezone: db.settings.timezone, taken });
      const credit = job.rights === 'cc' ? `Clip from "${job.video.title}" by ${job.video.channel} (CC BY). ${job.video.url}` : '';
      let failed = 0;
      for (const [i, clip] of clips.entries()) {
        this.busy = `Scheduling clip ${i + 1} of ${clips.length}…`;
        // A retry must repeat the exact same request, or the duplicate guard can't recognise it.
        // A flat refusal posted nothing, so that one starts over with fresh accounts and times.
        const kept = clip.post?.at && !clip.post.refused && Date.parse(clip.post.at) > Date.now() + 5 * 60_000 ? clip.post : null;
        const plan = kept || { at: fresh[i], platforms, key: randomUUID() };
        clip.post = { ...plan, status: 'sending', error: '', refused: false, results: [] };
        this.store.save();
        try {
          const ids = await poster.schedule({
            file: path.join(this.store.clipDir, clip.file),
            idempotencyKey: clip.post.key,
            clip: { ...clip, required: job.campaign?.required || '', credit },
            platforms: clip.post.platforms,
            profile: db.settings.profile,
            at: clip.post.at,
            paid: Boolean(job.campaign?.paid),
          });
          Object.assign(clip.post, ids, { status: 'scheduled' });
        } catch (err) {
          Object.assign(clip.post, {
            status: 'failed',
            error: err.message,
            refused: err.status >= 400 && err.status < 500 && err.status !== 409,
          });
          failed++;
          if (err.status === 401) break;
        }
        this.store.save();
      }
      if (!failed) job.status = 'posted';
      return { scheduled: clips.filter((c) => c.post?.status === 'scheduled').length, failed };
    });
  }

  async refreshPosts() {
    const poster = this.service('uploadpost');
    const due = this.store.db.jobs
      .flatMap((j) => j.clips)
      .filter((c) => {
        if (c.post?.status !== 'scheduled') return false;
        const age = Date.now() - Date.parse(c.post.at);
        // TikTok can take a day to hand over the public link, so keep asking for a while.
        const missing = !c.post.done || c.post.results.some((r) => r.ok && !r.url);
        return age > 0 && age < 3 * 86400e3 && missing;
      })
      .slice(0, 20);
    for (const clip of due) Object.assign(clip.post, await poster.results(clip.post));
    this.store.save();
  }
}
