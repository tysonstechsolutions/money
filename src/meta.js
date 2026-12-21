// Posts Reels to your Facebook Page and Instagram account directly. Free.
import { openAsBlob } from 'node:fs';
import { ApiError, requestJson } from './http.js';
import { fullCaption, trim } from './text.js';

const V = 'v27.0';
const GRAPH = `https://graph.facebook.com/${V}`;
const UPLOAD = 'https://rupload.facebook.com';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export class Meta {
  constructor(store, waitMs = 5000) {
    this.store = store;
    this.waitMs = waitMs;
  }

  page() {
    const m = this.store.db.secrets.meta;
    return m?.pages.find((p) => p.id === m.chosen) || m?.pages[0] || null;
  }

  call(path, token, body) {
    return requestJson('Meta', `${GRAPH}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  // Swaps the short token you paste for page tokens that don't run out.
  async connect(shortToken) {
    const { metaId, metaSecret } = this.store.db.secrets;
    if (!metaId || !metaSecret) throw new Error('Save the Meta app ID and secret first.');
    const q = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: metaId, client_secret: metaSecret, fb_exchange_token: shortToken.trim() });
    const long = await requestJson('Meta', `${GRAPH}/oauth/access_token?${q}`);
    const r = await this.call('me/accounts?limit=100&fields=id,name,access_token,instagram_business_account{id,username}', long.access_token);
    const pages = (r.data || []).map((p) => ({
      id: p.id, name: p.name, token: p.access_token, ig: p.instagram_business_account?.id || '', igName: p.instagram_business_account?.username || '',
    }));
    if (!pages.length) throw new Error('That account manages no Facebook Pages. Make a Page first, then try again.');
    this.store.db.secrets.meta = { pages, chosen: (pages.find((p) => p.ig) || pages[0]).id };
    this.store.save();
  }

  async sendFile(url, token, file) {
    const blob = await openAsBlob(file);
    const r = await requestJson('Meta', url, {
      method: 'POST', body: blob, headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(blob.size), 'Content-Type': 'application/octet-stream' },
    }, 10 * 60_000);
    if (!r.success) throw new ApiError(`Meta: ${r.debug_info?.message || 'the video was refused'}`, { status: 400 });
  }

  // Facebook keeps the schedule itself, so this can be sent ahead of time.
  async facebook({ file, clip, at, target, save }) {
    const page = this.page();
    if (!page) throw new Error('Link Facebook on the Setup page first.');
    if (!target.video) {
      target.video = (await this.call(`${page.id}/video_reels`, page.token, { upload_phase: 'start' })).video_id;
      save();
    }
    if (!target.sent) {
      await this.sendFile(`${UPLOAD}/video-upload/${V}/${target.video}`, page.token, file);
      target.sent = true;
      save();
    }
    const later = Date.parse(at) > Date.now() + 11 * 60_000;
    await this.call(`${page.id}/video_reels`, page.token, {
      upload_phase: 'finish', video_id: target.video, title: trim(clip.title, 100), description: fullCaption(clip),
      video_state: later ? 'SCHEDULED' : 'PUBLISHED',
      ...(later && { scheduled_publish_time: Math.floor(Date.parse(at) / 1000) }),
    });
    return { status: 'scheduled', url: `https://www.facebook.com/reel/${target.video}` };
  }

  // Instagram has no scheduling for apps, so this runs at the moment the post is due.
  async instagram({ file, clip, target, save }) {
    const page = this.page();
    if (!page?.ig) throw new Error('No Instagram professional account is linked to your Facebook Page.');
    const status = async () => (await this.call(`${target.container}?fields=status_code`, page.token)).status_code;
    let now = '';
    if (target.container) {
      now = await status();
      if (now === 'ERROR' || now === 'EXPIRED') target.container = '';
    }
    if (now === 'PUBLISHED') return { status: 'live', url: target.url || `https://www.instagram.com/${page.igName}/reels/` };
    if (!target.container) {
      target.sent = false;
      target.container = (await this.call(`${page.ig}/media`, page.token, {
        media_type: 'REELS', upload_type: 'resumable', caption: fullCaption(clip), share_to_feed: true,
      })).id;
      save();
    }
    if (!target.sent) {
      await this.sendFile(`${UPLOAD}/ig-api-upload/${V}/${target.container}`, page.token, file);
      target.sent = true;
      save();
    }
    for (let i = 0; (now = await status()) === 'IN_PROGRESS'; i++) {
      if (i >= 60) throw new ApiError('Instagram is still processing the video.', { code: 'network' });
      await pause(this.waitMs);
    }
    if (now !== 'FINISHED') throw new ApiError(`Instagram couldn’t process this video (${now}).`, { status: 400 });
    const media = await this.call(`${page.ig}/media_publish`, page.token, { creation_id: target.container });
    const link = await this.call(`${media.id}?fields=permalink`, page.token).catch(() => null);
    return { status: 'live', url: link?.permalink || `https://www.instagram.com/${page.igName}/reels/` };
  }
}
