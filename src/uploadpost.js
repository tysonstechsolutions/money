// Links your accounts and schedules posts. Docs: https://docs.upload-post.com
// Schedules are held on Upload-Post's side, so your computer can be off when posts go out.
import { openAsBlob } from 'node:fs';
import { requestJson } from './http.js';

const BASE = 'https://api.upload-post.com/api';

export const PLATFORMS = {
  tiktok: { name: 'TikTok', max: 2200 },
  instagram: { name: 'Instagram', max: 2200 },
  youtube: { name: 'YouTube', max: 100 },
  facebook: { name: 'Facebook', max: 2200 },
  threads: { name: 'Threads', max: 500 },
  x: { name: 'X', max: 280 },
  bluesky: { name: 'Bluesky', max: 300 },
  linkedin: { name: 'LinkedIn', max: 3000 },
};

export function trim(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// `credit` and `required` (campaign text) must survive trimming, so the caption is what gets shortened.
export function buildText({ title, caption, required = '', credit = '' }, platform) {
  const { max } = PLATFORMS[platform];
  if (platform === 'youtube') return trim(title, max);
  const tail = [required, credit].filter(Boolean).join('\n');
  const room = max - (tail ? tail.length + 2 : 0);
  const full = caption ? `${title}\n\n${caption}` : title;
  const head = room > 20 ? trim(full, room) : '';
  return [head, tail].filter(Boolean).join('\n\n').slice(0, max);
}

export function buildFields({ clip, platforms, profile, at, paid }) {
  const fields = [['user', profile], ['title', trim(clip.title, 100)]];
  for (const p of platforms) {
    fields.push(['platform[]', p], [`${p}_title`, buildText(clip, p)]);
  }
  if (platforms.includes('youtube')) {
    const body = [clip.caption, clip.required, clip.credit].filter(Boolean).join('\n\n');
    fields.push(['youtube_description', body || clip.title], ['privacyStatus', 'public']);
    for (const tag of [...new Set((body.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.slice(1)))].slice(0, 15)) {
      fields.push(['tags[]', tag]);
    }
  }
  if (platforms.includes('facebook')) {
    fields.push(['facebook_description', buildText(clip, 'facebook')], ['facebook_media_type', 'REELS']);
  }
  if (platforms.includes('instagram')) fields.push(['media_type', 'REELS']);
  if (paid) {
    fields.push(['paid_partnership', 'true']);
    if (platforms.includes('tiktok')) fields.push(['disclose_commercial', 'true'], ['branded_content', 'true']);
  }
  fields.push(['scheduled_date', at], ['external_id', clip.id]);
  return fields;
}

export class UploadPost {
  constructor(key) {
    this.key = key;
  }

  call(path, options = {}, timeout) {
    return requestJson(
      'Upload-Post',
      `${BASE}${path}`,
      { ...options, headers: { Authorization: `Apikey ${this.key}`, ...options.headers } },
      timeout,
    );
  }

  json(path, body) {
    return this.call(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // [{ platform, handle, needsLogin }]
  async accounts(profile) {
    const r = await this.call('/uploadposts/users');
    const p = (r.profiles || []).find((x) => x.username === profile);
    if (!p) return null;
    return Object.entries(p.social_accounts || {})
      .filter(([platform, a]) => PLATFORMS[platform] && a)
      .map(([platform, a]) => ({
        platform,
        handle: typeof a === 'string' ? a : a.handle || a.display_name || a.username || '',
        needsLogin: Boolean(a.reauth_required),
      }));
  }

  async connectLink(profile) {
    if ((await this.accounts(profile)) === null) await this.json('/uploadposts/users', { username: profile });
    const r = await this.json('/uploadposts/users/generate-jwt', {
      username: profile,
      platforms: Object.keys(PLATFORMS),
      connect_title: 'Link your accounts',
      connect_description: 'Connect each account once, then go back to the app.',
    });
    return r.access_url;
  }

  async schedule({ file, idempotencyKey, ...post }) {
    const form = new FormData();
    for (const [k, v] of buildFields(post)) form.append(k, v);
    form.append('video', await openAsBlob(file, { type: 'video/mp4' }), 'clip.mp4');
    const r = await this.call(
      '/upload',
      { method: 'POST', body: form, headers: { 'Idempotency-Key': idempotencyKey } },
      10 * 60_000,
    );
    if (r.success === false) throw new Error(`Upload-Post: ${r.message || 'the post was refused'}`);
    return { jobId: r.job_id || null, requestId: r.request_id || null };
  }

  async results({ jobId, requestId }) {
    const q = new URLSearchParams(jobId ? { job_id: jobId } : { request_id: requestId });
    const r = await this.call(`/uploadposts/status?${q}`);
    return {
      done: r.status === 'completed',
      results: (r.results || []).map((x) => ({
        platform: x.platform,
        ok: Boolean(x.success),
        url: x.post_url || '',
        message: x.success ? '' : x.error_message || x.message || 'Failed',
      })),
    };
  }
}
