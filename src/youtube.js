// Finds videos with the official YouTube Data API.
// Free daily limit: 100 searches, plus 10,000 units for everything else.
import { requestJson } from './http.js';
import { countCompetitors, keywords, scoreVideo } from './score.js';

const BASE = 'https://www.googleapis.com/youtube/v3';

export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso || '');
  if (!m) return 0;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

export function videoIdFrom(link) {
  try {
    const u = new URL(link.trim());
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    let id = '';
    if (host === 'youtu.be') id = u.pathname.slice(1);
    else if (host === 'youtube.com') id = u.searchParams.get('v') || u.pathname.match(/^\/(?:live|embed)\/([^/]+)/)?.[1] || '';
    return /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

const daysAgo = (n) => new Date(Date.now() - n * 86400e3).toISOString();

export class YouTube {
  constructor(getToken) {
    this.getToken = getToken;
  }

  async get(path, params) {
    const q = new URLSearchParams(params);
    return requestJson('YouTube', `${BASE}/${path}?${q}`, { headers: { Authorization: `Bearer ${await this.getToken()}` } });
  }

  async search(params) {
    const r = await this.get('search', { part: 'snippet', type: 'video', maxResults: 50, ...params });
    return (r.items || []).filter((i) => i.id?.videoId);
  }

  async channelUploads(handle) {
    const isId = /^UC[\w-]{22}$/.test(handle);
    const r = await this.get('channels', {
      part: 'contentDetails',
      ...(isId ? { id: handle } : { forHandle: handle.startsWith('@') ? handle : `@${handle}` }),
    });
    const list = r.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!list) throw new Error(`Couldn't find the channel "${handle}".`);
    const p = await this.get('playlistItems', { part: 'contentDetails', playlistId: list, maxResults: 25 });
    return (p.items || []).map((i) => i.contentDetails.videoId);
  }

  async details(ids) {
    const videos = [];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await this.get('videos', {
        part: 'snippet,statistics,contentDetails,status',
        id: ids.slice(i, i + 50).join(','),
      });
      videos.push(...(r.items || []));
    }
    const channelIds = [...new Set(videos.map((v) => v.snippet.channelId))];
    const subs = {};
    for (let i = 0; i < channelIds.length; i += 50) {
      const r = await this.get('channels', { part: 'statistics', id: channelIds.slice(i, i + 50).join(',') });
      for (const c of r.items || []) subs[c.id] = Number(c.statistics.subscriberCount || 0);
    }
    return videos.map((v) => ({
      id: v.id,
      url: `https://www.youtube.com/watch?v=${v.id}`,
      title: v.snippet.title,
      channel: v.snippet.channelTitle,
      thumb: v.snippet.thumbnails?.medium?.url || '',
      publishedAt: v.snippet.publishedAt,
      live: v.snippet.liveBroadcastContent !== 'none',
      ageRestricted: v.contentDetails.contentRating?.ytRating === 'ytAgeRestricted',
      seconds: parseDuration(v.contentDetails.duration),
      views: Number(v.statistics?.viewCount || 0),
      likes: Number(v.statistics?.likeCount || 0),
      comments: Number(v.statistics?.commentCount || 0),
      subs: subs[v.snippet.channelId] || 0,
      creativeCommons: v.status?.license === 'creativeCommon',
    }));
  }

  // Returns { candidates, warnings }. `campaigns` and `permissions` decide what is OK to repost.
  async discover({ settings, campaigns, permissions, used, skipped }) {
    const warnings = [];
    const origin = new Map(); // videoId -> { niche, campaignId, approved }
    const add = (id, info) => origin.set(id, { ...info, ...origin.get(id) });
    const attempt = async (label, fn) => {
      try {
        await fn();
      } catch (err) {
        // A bad key or empty quota will fail every call, so stop at once and say so.
        if (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 429) throw err;
        warnings.push(`${label}: ${err.message}`);
      }
    };

    for (const c of campaigns) {
      for (const link of c.sources) {
        const id = videoIdFrom(link);
        if (id) add(id, { campaignId: c.id });
      }
    }
    for (const id of Object.keys(permissions)) add(id, { approved: true });
    for (const ch of settings.approvedChannels) {
      await attempt(ch, async () => {
        for (const id of await this.channelUploads(ch)) add(id, { approved: true });
      });
    }
    const common = { relevanceLanguage: settings.language, regionCode: settings.regionCode, order: 'viewCount' };
    for (const niche of settings.niches) {
      for (const videoDuration of ['medium', 'long']) {
        await attempt(niche, async () => {
          const free = await this.search({
            ...common, q: niche, videoDuration, videoLicense: 'creativeCommon', publishedAfter: daysAgo(90),
          });
          const viral = await this.search({ ...common, q: niche, videoDuration, publishedAfter: daysAgo(14) });
          for (const i of [...free, ...viral]) add(i.id.videoId, { niche });
        });
      }
    }

    const ids = [...origin.keys()].filter((id) => !used[id] && !skipped[id]);
    let videos = (await this.details(ids))
      .filter((v) => !v.live && !v.ageRestricted && v.seconds >= 120 && v.seconds <= settings.maxVideoMinutes * 60)
      .map((v) => {
        const o = origin.get(v.id);
        const rights = o.campaignId ? 'campaign' : o.approved ? 'permission' : v.creativeCommons ? 'cc' : 'none';
        return { ...v, niche: o.niche || '', campaignId: o.campaignId || null, rights };
      });

    // First pass picks the finalists; only those get the (limited) competition search.
    const byScore = (a, b) => scoreVideo(b).score - scoreVideo(a).score;
    const cleared = videos.filter((v) => v.rights !== 'none').sort(byScore).slice(0, 12);
    const paid = videos.filter((v) => v.rights === 'campaign' && !cleared.includes(v));
    const viral = videos.filter((v) => v.rights === 'none').sort(byScore).slice(0, 8);
    videos = [...cleared, ...paid, ...viral];
    for (const v of videos.slice(0, 24)) {
      await attempt('Competition check', async () => {
        const q = keywords(v.title).join(' ');
        if (!q) return;
        const shorts = await this.search({ q, videoDuration: 'short', publishedAfter: daysAgo(30) });
        v.competitors = countCompetitors(v.title, shorts.map((s) => s.snippet.title));
      });
    }
    return { candidates: videos, warnings };
  }
}
