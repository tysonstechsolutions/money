// Turns a video link into finished vertical shorts. Docs: https://www.ssemble.com/docs
import { requestJson } from './http.js';

const BASE = 'https://aiclipping.ssemble.com/api/v1';
const MAX_WINDOW = 1200; // one credit covers up to 20 minutes of video

export function planWindows(seconds, credits) {
  const windows = [];
  for (let start = 0; windows.length < credits && seconds - start >= 60; start += MAX_WINDOW) {
    windows.push({ start, end: Math.min(seconds, start + MAX_WINDOW) });
  }
  return windows;
}

export class Ssemble {
  constructor(key) {
    this.key = key;
  }

  call(path, options = {}) {
    return requestJson('Ssemble', `${BASE}${path}`, {
      ...options,
      headers: { 'X-API-Key': this.key, 'Content-Type': 'application/json' },
    }).then((r) => r.data);
  }

  async create({ url, start, end, settings, maxShorts }) {
    const data = await this.call('/shorts/create', {
      method: 'POST',
      body: JSON.stringify({
        url,
        start,
        end,
        maxShorts,
        preferredLength: settings.clipLength,
        language: settings.language,
        hookTitle: settings.hookTitle,
      }),
    });
    return data.requestId;
  }

  async status(id) {
    const d = await this.call(`/shorts/${id}/status`);
    return { status: d.status, progress: d.progress || 0, message: d.stepMessage || '', reason: d.failureReason || '' };
  }

  async clips(id) {
    const d = await this.call(`/shorts/${id}`);
    return (d.shorts || [])
      .filter((s) => !s.error && s.video_url)
      .map((s) => ({
        id: s.id,
        title: s.title || 'Untitled clip',
        caption: s.description || '',
        reason: s.reason || '',
        score: Math.round(s.viral_score || 0),
        seconds: Math.round(s.duration || 0),
        url: s.video_url,
      }));
  }
}
