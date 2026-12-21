// Cleans anything typed into the app before it is saved.
import { UserError } from './pipeline.js';
import { PLATFORMS } from './store.js';
import { videoIdFrom } from './youtube.js';

const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const list = (v, max, len) => [...new Set((Array.isArray(v) ? v : []).map((x) => str(x, len)).filter(Boolean))].slice(0, max);
const int = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`${name} must be a whole number from ${min} to ${max}.`);
  return n;
};
const oneOf = (v, options) => {
  if (!options.includes(v)) throw new UserError('Pick one of the choices in the list.');
  return v;
};
const time = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

export function cleanSettings(input, current) {
  const s = { ...current };
  if ('niches' in input) s.niches = list(input.niches, 5, 80);
  if ('approvedChannels' in input) s.approvedChannels = list(input.approvedChannels, 20, 80);
  if ('platforms' in input) s.platforms = list(input.platforms, 20, 20).filter((p) => PLATFORMS[p]);
  if ('slots' in input) {
    s.slots = list(input.slots, 15, 5).sort();
    if (!s.slots.length || !s.slots.every(time)) throw new UserError('Posting times should look like 08:00 or 19:30.');
  }
  if ('timezone' in input) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: input.timezone });
    } catch {
      throw new UserError('That time zone isn’t recognised.');
    }
    s.timezone = input.timezone;
  }
  if ('clipsPerDay' in input) s.clipsPerDay = int(input.clipsPerDay, 1, 12, 'Clips per day');
  if ('minClipScore' in input) s.minClipScore = int(input.minClipScore, 0, 100, 'Minimum score');
  if ('maxSeconds' in input) s.maxSeconds = int(input.maxSeconds, 20, 90, 'Longest clip');
  if ('maxVideoMinutes' in input) s.maxVideoMinutes = int(input.maxVideoMinutes, 5, 240, 'Longest video');
  if ('speechModel' in input) s.speechModel = oneOf(input.speechModel, ['base', 'small', 'medium']);
  if ('claudeModel' in input) s.claudeModel = oneOf(input.claudeModel, ['haiku', 'sonnet', 'opus']);
  if ('hookTitle' in input) s.hookTitle = Boolean(input.hookTitle);
  if ('autoPrepare' in input) s.autoPrepare = Boolean(input.autoPrepare);
  if ('autoPrepareAt' in input) {
    if (!time(input.autoPrepareAt)) throw new UserError('The morning start time should look like 06:00.');
    s.autoPrepareAt = input.autoPrepareAt;
  }
  return s;
}

export function cleanCampaign(input) {
  const rate = Number(input.rate);
  if (!str(input.name)) throw new UserError('Give the campaign a name.');
  if (!(rate > 0 && rate <= 100)) throw new UserError('Pay per 1,000 views should be a number like 1.50.');
  const sources = list(input.sources, 30, 300);
  if (!sources.every(videoIdFrom)) throw new UserError('Only full YouTube links work here, one per line. For other files, leave this empty and use “Use my own video”.');
  const platforms = list(input.platforms, 20, 20).filter((p) => PLATFORMS[p]);
  if (!platforms.length) throw new UserError('Tick at least one place the campaign allows.');
  const ends = str(input.ends, 10);
  if (ends && !/^\d{4}-\d{2}-\d{2}$/.test(ends)) throw new UserError('The end date isn’t valid.');
  return {
    name: str(input.name, 100),
    rate,
    minViews: int(input.minViews ?? 1000, 0, 1_000_000, 'Minimum views'),
    ends,
    platforms,
    sources,
    required: str(input.required, 250),
    disclose: input.disclose !== false,
  };
}

export function cleanClip(input) {
  const out = {};
  if ('title' in input) {
    out.title = str(input.title, 150);
    if (!out.title) throw new UserError('A clip needs a title.');
  }
  if ('caption' in input) out.caption = str(input.caption, 2000);
  if ('selected' in input) out.selected = Boolean(input.selected);
  return out;
}
