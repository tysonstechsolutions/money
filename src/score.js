// Turns public video stats into one 0-100 "opportunity" number, plus plain-English reasons.
// These are this app's own estimates. They do not come from YouTube.

// Published by Ssemble from 404,136 clips posted in September 2026: about 13% passed 1,000 views.
// Clips that passed averaged 2,538 views. Most clips earn nothing, so estimates must include that.
export const BASELINE = { passRate: 0.13, avgViewsWhenPassed: 2538 };

const clamp = (n) => Math.max(0, Math.min(1, n));

const STOP = new Set(
  ('the a an and or of to in on for with is are was were be this that it its i you my your we our he she they ' +
    'how why what when who from at by as not do does did can will just new video official full episode ep vs').split(' '),
);

export function keywords(title, max = 4) {
  const words = title
    .toLowerCase()
    .replace(/#\S+/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2 && !STOP.has(w));
  return [...new Set(words)].slice(0, max);
}

export function countCompetitors(title, shortTitles) {
  const keys = keywords(title);
  if (!keys.length) return shortTitles.length;
  const need = Math.min(2, keys.length);
  return shortTitles.filter((t) => {
    const have = new Set(keywords(t, 30));
    return keys.filter((k) => have.has(k)).length >= need;
  }).length;
}

export function compact(n) {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function scoreVideo(video, now = Date.now()) {
  const ageDays = Math.max(1, (now - Date.parse(video.publishedAt)) / 86400e3);
  const perDay = video.views / ageDays;
  const outlier = video.views / Math.max(1000, video.subs || 0);
  const engagement = (video.likes + video.comments) / Math.max(1, video.views);

  const demand = clamp(Math.log10(perDay + 1) / 6);
  const parts = [
    [0.4, demand],
    [0.2, clamp(Math.log10(outlier + 1) / 1.3)],
    [0.1, clamp(engagement / 0.08)],
  ];
  const checked = Number.isInteger(video.competitors);
  const gap = checked ? demand * (1 - clamp(video.competitors / 20)) : null;
  if (checked) parts.push([0.3, clamp(gap * 1.4)]);

  const weight = parts.reduce((s, [w]) => s + w, 0);
  const score = Math.round((100 * parts.reduce((s, [w, v]) => s + w * v, 0)) / weight);

  const isGap = checked && video.competitors <= 5 && perDay >= 1000;
  const isViral = perDay >= 50_000 || (outlier >= 3 && perDay >= 5000);
  const reasons = [`${compact(perDay)} views a day`];
  if (outlier >= 1.5 && video.subs) reasons.push(`${compact(outlier)}× more views than the channel has subscribers`);
  if (checked) {
    reasons.push(
      video.competitors === 0
        ? 'no matching Shorts found from the last 30 days'
        : `${video.competitors}${video.competitors >= 20 ? '+' : ''} matching Shorts from the last 30 days`,
    );
  }
  return { score, isGap, isViral, reasons };
}

// Dollars from a paid campaign, for all clips on all accounts, at average luck.
export function estimateCampaign(campaign, posts) {
  if (!campaign) return 0;
  const reach = campaign.minViews > BASELINE.avgViewsWhenPassed ? 0 : BASELINE.passRate * BASELINE.avgViewsWhenPassed;
  return Math.round(posts * (reach / 1000) * campaign.rate * 100) / 100;
}

export function rank(candidates) {
  const value = (c) => (c.estimate > 0 ? 1000 + c.estimate * (0.5 + c.score / 100) : c.score);
  return [...candidates].sort((a, b) => value(b) - value(a));
}
