// Pretend services, so you can try every button without any keys. Nothing is sent anywhere.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SAMPLE = fileURLToPath(new URL('../public/demo-clip.mp4', import.meta.url));
const days = (n) => new Date(Date.now() - n * 86400e3).toISOString();
const video = (id, title, channel, views, subs, age, seconds, extra) => ({
  id, url: `https://www.youtube.com/watch?v=${id}`, title, channel, thumb: '', publishedAt: days(age), seconds,
  views, subs, likes: Math.round(views * 0.04), comments: Math.round(views * 0.004),
  creativeCommons: false, niche: '', campaignId: null, rights: 'none', ...extra,
});

const VIDEOS = [
  video('demoAAAAAA1', 'I Asked 100 Landlords Their Worst Mistake', 'Example Money Podcast', 640_000, 210_000, 6, 1150, { competitors: 2, rights: 'campaign' }),
  video('demoAAAAAA2', 'Free Lecture: Why Your Brain Avoids Easy Tasks', 'Example University', 380_000, 45_000, 20, 1150, { competitors: 1, creativeCommons: true, rights: 'cc' }),
  video('demoAAAAAA3', 'Open Source AI Tools Tested for 30 Days', 'Example Tech Talks', 95_000, 30_000, 9, 1150, { competitors: 14, creativeCommons: true, rights: 'cc' }),
  video('demoAAAAAA4', 'The Biggest Challenge Video of the Year', 'Example Mega Channel', 41_000_000, 90_000_000, 4, 1150, { competitors: 20 }),
  video('demoAAAAAA5', 'Restoring a 1920s Watch Found in a River', 'Example Repairs', 2_300_000, 120_000, 5, 1150, { competitors: 0 }),
];

const LINES = [
  ['The mistake that cost him $40,000', 91], ['Never skip this one inspection', 88], ['She said yes to the wrong tenant', 84],
  ['What nobody tells first-time buyers', 79], ['The 5-minute check that saves thousands', 73], ['His advice after 30 years', 55],
];

const started = new Map();

export const DEMO_CAMPAIGN = {
  id: 'demo-campaign', name: 'Example podcast campaign', rate: 1.5, minViews: 1000, ends: '',
  platforms: ['tiktok', 'instagram', 'youtube'], required: '@examplepodcast #ad', disclose: true,
  sources: ['https://www.youtube.com/watch?v=demoAAAAAA1'],
};

export const DEMO_SERVICES = {
  youtube: () => ({
    discover: async ({ used, skipped }) => {
      await new Promise((r) => setTimeout(r, 1200));
      return { candidates: VIDEOS.filter((v) => !used[v.id] && !skipped[v.id]).map((v) => ({ ...v })), warnings: [] };
    },
    details: async (ids) => ids.map((id) => video(id, 'Your pasted video', 'Example channel', 50_000, 10_000, 3, 1800, {})),
  }),
  ssemble: () => ({
    create: async () => {
      const id = `demo${Date.now()}`;
      started.set(id, Date.now());
      return id;
    },
    status: async (id) => {
      const progress = Math.min(100, Math.round((Date.now() - (started.get(id) || 0)) / 100));
      return progress < 100
        ? { status: 'processing', progress, message: 'Finding the best moments…', reason: '' }
        : { status: 'completed', progress: 100, message: 'Done', reason: '' };
    },
    clips: async () =>
      LINES.map(([title, score], i) => ({
        id: `clip${i}`, title, score, seconds: 24 + i * 5, url: 'demo:', reason: 'Strong opening line and a clear payoff.',
        caption: 'Would you have caught this? #realestate #money #landlord',
      })),
  }),
  uploadpost: () => ({
    accounts: async () => ['tiktok', 'instagram', 'youtube', 'facebook'].map((platform) => ({ platform, handle: '@demo', needsLogin: false })),
    connectLink: async () => null,
    schedule: async () => {
      await new Promise((r) => setTimeout(r, 300));
      return { jobId: `demo-job-${Date.now()}`, requestId: null };
    },
    results: async () => ({ done: true, results: [] }),
  }),
  download: async (_url, file) => fs.promises.copyFile(SAMPLE, file),
};
