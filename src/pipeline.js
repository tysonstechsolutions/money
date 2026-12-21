// The daily routine: find a video -> make clips -> you press Post -> everything goes out.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { YouTube, videoIdFrom } from './youtube.js';
import { Claude, chooseClips, chooseVideo } from './claude.js';
import { Clipper } from './clipper.js';
import { Google } from './google.js';
import { Meta } from './meta.js';
import { estimateCampaign, rank, scoreVideo } from './score.js';
import { localParts, nextSlots } from './schedule.js';
import { fullCaption, makeTail } from './text.js';

export class UserError extends Error {}

export function realServices(store) {
  const google = new Google(store);
  return { google, meta: new Meta(store), youtube: new YouTube(() => google.token()), claude: new Claude(), clipper: new Clipper(store.modelDir) };
}

const MINUTE = 60_000;

export class Pipeline {
  constructor(store, services = realServices(store)) {
    this.store = store;
    this.services = services;
    this.busy = null; // what is happening right now, for the progress line
    this.ticking = false;
    this.cancel = null; // stops the clip maker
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
    if (!this.services.google.connected()) throw new UserError('Sign in to YouTube on the Setup page first.');
    const { candidates, warnings } = await this.services.youtube.discover({
      settings: db.settings, campaigns: this.liveCampaigns(), permissions: db.permissions, used: db.used, skipped: db.skipped,
    });
    db.scan = { at: new Date().toISOString(), candidates, warnings, pick: null };
    const cleared = this.candidates().filter((v) => v.rights !== 'none');
    const paid = cleared.filter((v) => v.estimate > 0);
    const options = (paid.length ? paid : cleared).slice(0, 15);
    if (!options.length) return;
    this.busy = 'Claude is choosing today’s video…';
    try {
      db.scan.pick = await chooseVideo(this.services.claude, options, db.settings);
    } catch (err) {
      warnings.push(`${err.message} Using the top score instead.`);
    }
  }

  // Looks up specific videos (a pasted link, a campaign's sources) and puts them on the list.
  async addVideos(ids, rights) {
    const { db } = this.store;
    db.scan ||= { at: new Date(0).toISOString(), candidates: [], warnings: [], pick: null };
    const missing = ids.filter((id) => !db.scan.candidates.some((v) => v.id === id));
    if (!missing.length) return;
    const found = await this.services.youtube.details(missing);
    if (!found.length) throw new UserError('YouTube has no public video at that link.');
    db.scan.candidates.push(...found.map((v) => ({ niche: '', campaignId: null, ...v, rights })));
  }

  async addLink(link, note) {
    const id = videoIdFrom(link);
    if (!id) throw new UserError('That isn’t a full YouTube video link. (Shorts links don’t work.)');
    if (!note.trim()) throw new UserError('Fill in why it’s OK to clip.');
    await this.addVideos([id], 'none');
    this.approve(id, note);
    delete this.store.db.used[id];
    delete this.store.db.skipped[id];
  }

  approve(id, note) {
    this.store.db.permissions[id] = { note, at: new Date().toISOString() };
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
        const places = campaign?.platforms.filter((p) => db.settings.platforms.includes(p)).length || 0;
        return {
          ...v,
          ...scoreVideo(v),
          rights,
          campaign: campaign && { id: campaign.id, name: campaign.name, rate: campaign.rate },
          estimate: estimateCampaign(campaign, db.settings.clipsPerDay * places),
        };
      });
    const ranked = rank(list);
    const pick = ranked.findIndex((v) => v.id === db.scan?.pick?.id && v.rights !== 'none');
    if (pick >= 0) ranked.unshift({ ...ranked.splice(pick, 1)[0], why: db.scan.pick.why });
    return ranked;
  }

  // --- 2. Clip -------------------------------------------------------------

  newJob(video, rights, campaign) {
    const job = {
      id: randomUUID(), createdAt: new Date().toISOString(), status: 'clipping', stage: 'download', progress: 0, message: 'Starting…', error: '',
      video, rights, clips: [], plan: null,
      campaign: campaign && { id: campaign.id, name: campaign.name, required: campaign.required, platforms: campaign.platforms, disclose: campaign.disclose },
    };
    this.store.db.jobs.unshift(job);
    return job;
  }

  makeClips(videoId) {
    const { db } = this.store;
    if (db.jobs.some((j) => j.status === 'clipping')) throw new UserError('Clips are already being made. One video at a time.');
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
    const { id, url, title, channel } = video;
    this.newJob({ id, url, title, channel }, video.rights, db.campaigns.find((c) => c.id === video.campaign?.id));
    db.used[id] = new Date().toISOString();
    this.store.save();
  }

  // A video file from your computer. `file` is moved into place.
  addFile(file, { title, campaignId }) {
    const { db } = this.store;
    const campaign = db.campaigns.find((c) => c.id === campaignId);
    const job = this.newJob({ id: '', url: '', title: title || 'My video', channel: '' }, campaign ? 'campaign' : 'permission', campaign);
    const folder = path.join(this.store.workDir, job.id);
    fs.mkdirSync(folder, { recursive: true });
    fs.renameSync(file, path.join(folder, 'source.mp4'));
    job.stage = 'transcribe';
    this.store.save();
  }

  // The one button: search if the list is stale, then clip the best cleared video.
  getTodaysClips() {
    return this.exclusive('Finding today’s best video…', async () => {
      const { db } = this.store;
      const fresh = db.scan && Date.now() - Date.parse(db.scan.at) < 12 * 60 * MINUTE;
      if (!fresh || !this.candidates().some((v) => v.rights !== 'none')) await this.scanNow();
      this.makeClips();
    });
  }

  // Runs every few seconds. Everything it needs is saved, so restarts are harmless.
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.autoPrepare();
      const job = this.store.db.jobs.find((j) => j.status === 'clipping');
      if (job && !this.cancel) this.work(job); // runs alongside, so posting never waits for clipping
      await this.postDue();
    } finally {
      this.ticking = false;
    }
  }

  async work(job) {
    const stop = new AbortController();
    this.cancel = stop;
    const { settings } = this.store.db;
    const { clipper, claude } = this.services;
    const folder = path.join(this.store.workDir, job.id);
    fs.mkdirSync(folder, { recursive: true });
    const step = (stage, message, from, to) => {
      Object.assign(job, { stage, message, progress: from });
      this.store.save();
      return (p) => { job.progress = Math.round(from + ((to - from) * p) / 100); };
    };
    try {
      if (job.stage === 'download') {
        await clipper.download(job.video.url, folder, step('download', 'Step 1 of 4: getting the video', 0, 20), stop.signal);
      }
      if (!job.plan) {
        const script = await clipper.transcribe(folder, settings, step('transcribe', 'Step 2 of 4: listening to every word', 20, 55), stop.signal);
        step('pick', 'Step 3 of 4: Claude is picking the best moments', 55, 60);
        const picks = await chooseClips(claude, { lines: script.lines, video: job.video, required: job.campaign?.required, settings });
        if (!picks.length) throw new Error('Claude didn’t find any moments worth posting in this video.');
        job.plan = picks.map((c) => ({ ...c, words: script.words.filter((w) => w[1] >= c.start && w[2] <= c.end + 0.1) }));
      }
      stop.signal.throwIfAborted();
      for (const [i, { words, ...c }] of job.plan.entries()) {
        const id = `${job.id}-${i}`;
        if (job.clips.some((x) => x.id === id)) continue;
        const each = 40 / job.plan.length;
        const progress = step('render', `Step 4 of 4: making clip ${i + 1} of ${job.plan.length}`, 60 + i * each, 60 + (i + 1) * each);
        const file = `${id}.mp4`;
        await clipper.render(folder, `clip${i}`, { start: c.start, end: c.end, hook: settings.hookTitle ? c.hook : '', words, out: path.join(this.store.clipDir, file) }, progress, stop.signal);
        job.clips.push({ ...c, id, file, selected: c.score >= settings.minClipScore, post: null });
      }
      job.clips.sort((a, b) => b.score - a.score);
      if (!job.clips.some((c) => c.selected)) job.clips[0].selected = true;
      Object.assign(job, { status: 'ready', plan: null, progress: 100 });
    } catch (err) {
      if (!stop.signal.aborted) Object.assign(job, { status: 'failed', error: err.message, plan: null });
    }
    if (job.status !== 'clipping') fs.rmSync(folder, { recursive: true, force: true });
    this.cancel = null;
    this.store.save();
  }

  dismiss(job) {
    if (job.status === 'clipping') this.cancel?.abort();
    job.status = 'dismissed';
    for (const c of job.clips) {
      if (c.file && !c.post) fs.rmSync(path.join(this.store.clipDir, c.file), { force: true });
    }
  }

  async autoPrepare() {
    const { db } = this.store;
    const now = localParts(new Date(), db.settings.timezone);
    if (!db.settings.autoPrepare || this.busy || db.lastAutoDay === now.day || now.time < db.settings.autoPrepareAt) return;
    if (!this.services.google.connected()) return;
    if (db.jobs.some((j) => ['clipping', 'ready'].includes(j.status))) return; // you still have clips waiting
    db.lastAutoDay = now.day;
    this.store.save();
    try {
      await this.getTodaysClips();
    } catch (err) {
      if (db.scan) (db.scan.warnings ||= []).push(err.message);
      console.error('Daily prepare:', err.message);
    }
  }

  // --- 3. Post -------------------------------------------------------------

  linked() {
    const page = this.services.meta.page();
    return { youtube: this.services.google.connected(), facebook: Boolean(page), instagram: Boolean(page?.ig), tiktok: true };
  }

  postAll(jobId) {
    return this.exclusive('Sending your clips…', async () => {
      const { db } = this.store;
      const job = db.jobs.find((j) => j.id === jobId);
      if (job?.status !== 'ready') throw new UserError('Those clips are gone.');
      const clips = job.clips.filter((c) => c.selected);
      if (!clips.length) throw new UserError('Tick at least one clip first.');
      const linked = this.linked();
      const platforms = db.settings.platforms.filter((p) => linked[p] && (!job.campaign || job.campaign.platforms.includes(p)));
      if (!platforms.length) throw new UserError('No linked accounts can take these clips. Link one on the Setup page.');

      const taken = db.jobs.flatMap((j) => j.clips.map((c) => c.post?.at).filter(Boolean));
      // Leave time for the uploads themselves before the first post is due.
      const now = new Date(Date.now() + 20 * MINUTE);
      const times = nextSlots({ count: clips.length, slots: db.settings.slots, timezone: db.settings.timezone, taken, now });
      const credit = job.rights === 'cc' ? `Clip from "${job.video.title}" by ${job.video.channel} (CC BY). ${job.video.url}` : '';
      const tail = makeTail({ ...job.campaign, credit });
      clips.forEach((clip, i) => {
        clip.tail = tail;
        clip.post = {
          at: times[i],
          paid: Boolean(job.campaign?.disclose),
          targets: Object.fromEntries(platforms.map((p) => [p, { status: { tiktok: 'todo', instagram: 'waiting' }[p] || 'queued', url: '', error: '', tries: 0 }])),
        };
      });
      job.status = 'posted';
      this.store.save(); // from here on, everything left to send is on file

      for (const [i, clip] of clips.entries()) {
        this.busy = `Uploading clip ${i + 1} of ${clips.length}…`;
        for (const p of ['youtube', 'facebook']) if (clip.post.targets[p]) await this.send(clip, p);
      }
      const all = clips.flatMap((c) => Object.values(c.post.targets));
      return { clips: clips.length, failed: all.filter((t) => t.status === 'failed').length, tiktok: platforms.includes('tiktok') };
    });
  }

  async send(clip, platform) {
    const target = clip.post.targets[platform];
    target.status = 'sending';
    target.error = '';
    this.store.save();
    const { google, meta } = this.services;
    const request = {
      file: path.join(this.store.clipDir, clip.file), clip, at: clip.post.at, paid: clip.post.paid, target, save: () => this.store.save(),
    };
    try {
      Object.assign(target, await { youtube: () => google.publish(request), facebook: () => meta.facebook(request), instagram: () => meta.instagram(request) }[platform]());
    } catch (err) {
      target.tries++;
      const again = err.code === 'network' && target.tries < 5;
      Object.assign(target, { status: again ? 'waiting' : 'failed', error: err.message });
    }
    this.store.save();
  }

  // Sends Instagram posts when they're due, and quietly retries anything a dropped connection interrupted.
  async postDue() {
    const { db } = this.store;
    if (this.busy) return;
    for (const clip of db.jobs.flatMap((j) => j.clips)) {
      for (const [p, t] of Object.entries(clip.post?.targets || {})) {
        const interrupted = ['queued', 'sending'].includes(t.status); // the app was closed mid-upload
        if (!interrupted && t.status !== 'waiting') continue;
        if (p === 'instagram') {
          if (Date.parse(clip.post.at) > Date.now()) continue;
          // After the computer was off, catch up slowly instead of posting everything at once.
          if (t.tries === 0 && !interrupted && Date.now() - (db.lastInstagram || 0) < 30 * MINUTE) continue;
          db.lastInstagram = Date.now();
        } else if (t.tries && Date.now() - (t.triedAt || 0) < 5 * MINUTE) continue;
        t.triedAt = Date.now();
        await this.send(clip, p);
        return; // one per tick keeps the app responsive
      }
    }
  }

  retry(clipId, platform) {
    return this.exclusive('Trying again…', async () => {
      const clip = this.store.db.jobs.flatMap((j) => j.clips).find((c) => c.id === clipId);
      const target = clip?.post?.targets[platform];
      if (target?.status !== 'failed') throw new UserError('Nothing to retry there.');
      if (!clip.file) throw new UserError('That clip is over a month old, so its file was cleaned up.');
      target.tries = 0;
      await this.send(clip, platform);
    });
  }

  tiktokDone(clipId) {
    const target = this.store.db.jobs.flatMap((j) => j.clips).find((c) => c.id === clipId)?.post?.targets.tiktok;
    if (target) target.status = 'live';
  }

  // What the browser gets to see for each job.
  view(job) {
    return { ...job, plan: undefined, clips: job.clips.map((c) => ({ ...c, tiktokText: c.post?.targets.tiktok ? fullCaption(c) : undefined })) };
  }
}
