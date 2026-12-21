// Signs in to your YouTube channel and uploads to it directly. Free.
import { createHash, randomBytes } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { ApiError, requestJson } from './http.js';
import { trim } from './text.js';

const SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails';

export class Google {
  constructor(store) {
    this.store = store;
    this.pending = null;
  }

  get saved() {
    return this.store.db.secrets;
  }

  connected() {
    return Boolean(this.saved.google?.refresh);
  }

  signInUrl(redirect) {
    if (!this.saved.googleId || !this.saved.googleSecret) throw new Error('Save the Google client ID and secret first.');
    const verifier = randomBytes(48).toString('base64url');
    this.pending = { state: randomBytes(24).toString('hex'), verifier, redirect };
    return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: this.saved.googleId, redirect_uri: redirect, response_type: 'code', scope: SCOPES, state: this.pending.state,
      access_type: 'offline', prompt: 'consent', code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    })}`;
  }

  tokenCall(params) {
    return requestJson('Google sign-in', 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id: this.saved.googleId, client_secret: this.saved.googleSecret, ...params }),
    });
  }

  async finishSignIn({ code, state }) {
    const p = this.pending;
    this.pending = null;
    if (!p || state !== p.state || !code) throw new Error('That sign-in expired. Go back to the app and try again.');
    const t = await this.tokenCall({ code, code_verifier: p.verifier, redirect_uri: p.redirect, grant_type: 'authorization_code' });
    if (!t.refresh_token) throw new Error('Google didn’t finish the sign-in. Please try again.');
    this.saved.google = { access: t.access_token, expires: Date.now() + t.expires_in * 1000, refresh: t.refresh_token, channel: '' };
    const me = await requestJson('YouTube', 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: { Authorization: `Bearer ${t.access_token}` },
    });
    this.saved.google.channel = me.items?.[0]?.snippet?.title || '';
    this.store.save();
    if (!this.saved.google.channel) throw new Error('That Google account has no YouTube channel yet. Make one at youtube.com, then sign in again.');
  }

  async token() {
    const g = this.saved.google;
    if (!g?.refresh) throw new Error('Sign in to YouTube on the Setup page first.');
    if (g.expires > Date.now() + 60_000) return g.access;
    try {
      const t = await this.tokenCall({ refresh_token: g.refresh, grant_type: 'refresh_token' });
      Object.assign(g, { access: t.access_token, expires: Date.now() + t.expires_in * 1000 });
      this.store.save();
      return g.access;
    } catch (err) {
      if (err.code === 'network') throw err;
      g.refresh = '';
      this.store.save();
      throw new Error('YouTube needs you to sign in again. Open the Setup page. (If this happens every week, press “Publish app” in Google’s settings.)');
    }
  }

  // `target` keeps the upload address, so a retry continues the same upload instead of making a second video.
  async publish({ file, clip, at, paid, target, save }) {
    const blob = await openAsBlob(file, { type: 'video/mp4' });
    const auth = { Authorization: `Bearer ${await this.token()}` };
    let from = 0;
    if (target.upload) {
      const check = await this.put(target.upload, null, { 'Content-Range': `bytes */${blob.size}` });
      if (check.id) return this.done(check);
      from = check.next;
      if (from === null) target.upload = '';
    }
    if (!target.upload) {
      from = 0;
      const body = [clip.caption, clip.tail].filter(Boolean).join('\n\n').replace(/[<>]/g, '');
      const later = Date.parse(at) > Date.now() + 60_000;
      const res = await fetch(UPLOAD, {
        method: 'POST',
        signal: AbortSignal.timeout(60_000),
        headers: { ...auth, 'Content-Type': 'application/json', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(blob.size) },
        body: JSON.stringify({
          snippet: { title: trim(clip.title.replace(/[<>]/g, ''), 100), description: body, tags: tagsFrom(body), categoryId: '22' },
          status: { privacyStatus: later ? 'private' : 'public', ...(later && { publishAt: at }), selfDeclaredMadeForKids: false },
          paidProductPlacementDetails: { hasPaidProductPlacement: Boolean(paid) },
        }),
      }).catch(() => { throw new ApiError('YouTube could not be reached.', { code: 'network' }); });
      if (!res.ok) {
        const e = await res.json().catch(() => null);
        throw new ApiError(`YouTube: ${e?.error?.message || `refused the upload (${res.status})`}`.replace(/<[^>]+>/g, ''), { status: res.status });
      }
      target.upload = res.headers.get('location');
      save();
    }
    const range = from ? { 'Content-Range': `bytes ${from}-${blob.size - 1}/${blob.size}` } : {};
    const result = await this.put(target.upload, from ? blob.slice(from) : blob, range);
    if (!result.id) throw new ApiError('The YouTube upload was cut off. Try again and it will carry on.', { code: 'network' });
    return this.done(result);
  }

  done({ id }) {
    return { status: 'scheduled', url: `https://www.youtube.com/shorts/${id}` };
  }

  // { id } when finished, { next: byte } when part-way, { next: null } when the upload address expired.
  async put(url, body, headers) {
    let res;
    try {
      res = await fetch(url, { method: 'PUT', body, headers, redirect: 'manual', signal: AbortSignal.timeout(15 * 60_000) });
    } catch {
      throw new ApiError('The YouTube upload was interrupted.', { code: 'network' });
    }
    if (res.status === 308) return { next: Number(res.headers.get('range')?.split('-')[1] ?? -1) + 1 };
    if (res.status === 404 || res.status === 410) return { next: null };
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(`YouTube: ${json.error?.message || `upload failed (${res.status})`}`, { status: res.status });
    return { id: json.id };
  }
}

export function tagsFrom(body) {
  return [...new Set((body.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.slice(1)))].slice(0, 15);
}
