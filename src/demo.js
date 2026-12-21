// Pretend services, so you can try every button without any accounts. Nothing is sent anywhere.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SAMPLE = fileURLToPath(new URL('../public/demo-clip.mp4', import.meta.url));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const days = (n) => new Date(Date.now() - n * 86400e3).toISOString();
const video = (id, title, channel, views, subs, age, seconds, extra) => ({
  id, url: `https://www.youtube.com/watch?v=${id}`, title, channel, publishedAt: days(age), seconds,
  views, subs, likes: Math.round(views * 0.04), comments: Math.round(views * 0.004),
  creativeCommons: false, niche: '', campaignId: null, rights: 'none', ...extra,
});

const VIDEOS = [
  video('demoAAAAAA1', 'I Asked 100 Landlords Their Worst Mistake', 'Example Money Podcast', 640_000, 210_000, 6, 4100, { competitors: 2, rights: 'campaign' }),
  video('demoAAAAAA2', 'Free Lecture: Why Your Brain Avoids Easy Tasks', 'Example University', 380_000, 45_000, 20, 3300, { competitors: 1, creativeCommons: true, rights: 'cc' }),
  video('demoAAAAAA3', 'Open Source AI Tools Tested for 30 Days', 'Example Tech Talks', 95_000, 30_000, 9, 1500, { competitors: 14, creativeCommons: true, rights: 'cc' }),
  video('demoAAAAAA4', 'The Biggest Challenge Video of the Year', 'Example Mega Channel', 41_000_000, 90_000_000, 4, 1400, { competitors: 20 }),
  video('demoAAAAAA5', 'Restoring a 1920s Watch Found in a River', 'Example Repairs', 2_300_000, 120_000, 5, 2100, { competitors: 0 }),
];

const LINES = [
  ['The mistake that cost him $40,000', 82], ['Never skip this one inspection', 76], ['She said yes to the wrong tenant', 71],
  ['What nobody tells first-time buyers', 64], ['The 5-minute check that saves thousands', 58], ['His advice after 30 years', 44],
];

export const DEMO_CAMPAIGN = {
  id: 'demo-campaign', name: 'Example podcast campaign', rate: 1.5, minViews: 1000, ends: '',
  platforms: ['tiktok', 'instagram', 'youtube'], required: '@examplepodcast #ad', disclose: true,
  sources: ['https://www.youtube.com/watch?v=demoAAAAAA1'],
};

async function progress(onProgress) {
  for (let p = 0; p <= 100; p += 25) {
    onProgress(p);
    await pause(250);
  }
}

export const demoServices = () => ({
  google: {
    connected: () => true,
    publish: async () => {
      await pause(200);
      return { status: 'scheduled', url: '' };
    },
  },
  meta: {
    page: () => ({ id: '1', name: 'Demo Page', ig: '1', igName: 'demo' }),
    facebook: async () => ({ status: 'scheduled', url: '' }),
    instagram: async () => ({ status: 'live', url: '' }),
  },
  youtube: {
    discover: async ({ used, skipped }) => {
      await pause(900);
      return { candidates: VIDEOS.filter((v) => !used[v.id] && !skipped[v.id]).map((v) => ({ ...v })), warnings: [] };
    },
    details: async (ids) => ids.map((id) => video(id, 'Your pasted video', 'Example channel', 50_000, 10_000, 3, 1800, {})),
  },
  claude: {
    status: async () => ({ installed: true, loggedIn: true }),
    ask: async ({ input }) => {
      await pause(600);
      if (input.startsWith('[')) return { id: JSON.parse(input)[0].id, why: 'It’s paid, it’s full of stories, and almost nobody has made Shorts about it.' };
      return {
        clips: LINES.map(([title, score], i) => ({
          first: i, last: i, title, hook: title, score, caption: 'Would you have caught this?', hashtags: ['#realestate', '#landlord'], reason: 'Strong opening line and a clear payoff.',
        })),
      };
    },
  },
  clipper: {
    check: async () => true,
    download: (_url, _folder, onProgress) => progress(onProgress),
    transcribe: async (_folder, _settings, onProgress) => {
      await progress(onProgress);
      return { words: [], lines: LINES.map(([text], i) => ({ from: 0, to: 0, start: i * 40, end: i * 40 + 30, text })) };
    },
    render: async (_folder, _name, { out }) => {
      await pause(300);
      await fs.promises.copyFile(SAMPLE, out);
    },
  },
});
