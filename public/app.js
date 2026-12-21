let S = null; // latest state from the server
let accounts = null; // linked social accounts, or null if not loaded yet
let tab = 'today';
let working = false;
let saving = null; // clip edits still on their way to the server
let campaignForm = null; // null = closed, {} = new, {...} = editing

const main = document.getElementById('main');
const toastBox = document.getElementById('toast');

// h('p', { class: 'x', onclick }, 'text', child...). Text is always inserted as text, never as HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

let toastTimer;
function toast(text) {
  toastBox.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastBox.textContent = ''; }, 6000);
}

async function api(path, body) {
  const res = await fetch(`/api/${path}`, body === undefined
    ? {}
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (data.login) { showLogin(); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error);
  if (data.settings) S = data;
  return data;
}

// Runs an action, shows any error, then redraws.
async function act(path, body, done) {
  if (working) return null;
  working = true;
  for (const b of main.querySelectorAll('button.go')) b.disabled = true;
  setTimeout(poll, 400);
  let out = null;
  try {
    await saving;
    out = await api(path, body);
    if (done) toast(typeof done === 'function' ? done(out) : done);
  } catch (err) {
    toast(err.message);
    await api('state').catch(() => {});
  }
  working = false;
  render();
  return out;
}

const openLink = (url, text) => h('a', { href: /^https:\/\//.test(url) ? url : '#', target: '_blank', rel: 'noopener noreferrer' }, text);
const when = (iso) => new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: S.settings.timezone }).format(new Date(iso));
const money = (n) => `$${n.toFixed(2)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const go = (name) => { tab = name; campaignForm = null; render(); scrollTo(0, 0); if (name === 'setup') loadAccounts(); };

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    prompt('Copy this:', text);
  }
}

// ---------- Today ----------

function rightsLabel(v) {
  if (v.campaign) return `Paid campaign: ${money(v.campaign.rate)} per 1,000 views`;
  if (v.rights === 'cc') return 'Free to reuse with credit (added for you)';
  if (v.rights === 'permission') return 'You have permission';
  return 'Needs permission';
}

function pickCard(v, buttons) {
  return h('div', { class: 'card' },
    h('div', { class: 'pick' },
      h('h3', null, openLink(v.url, v.title)),
      h('div', { class: 'score' }, String(v.score), h('small', null, 'app score')),
      h('p', { class: 'muted small' }, `${v.channel} · ${Math.round(v.seconds / 60)} min`)),
    h('p', { class: 'small' }, v.reasons.join(' · ')),
    h('div', { class: 'row' },
      h('span', { class: 'tag' }, rightsLabel(v)),
      v.isGap && h('span', { class: 'tag' }, 'Market gap'),
      v.isViral && h('span', { class: 'tag' }, 'Viral'),
      v.estimate > 0 && h('span', { class: 'tag' }, `About ${money(v.estimate)} at average results`)),
    h('div', { class: 'row top' }, buttons));
}

const askMessage = (v) =>
  `Hi ${v.channel}! I make short vertical clips. I'd love to clip your video "${v.title}" (${v.url}) and post it on my accounts, with full credit and a link back to you. Is that OK with you? Happy to follow any rules you have.`;

function clipCard(job, c) {
  const save = (body) => {
    saving = Promise.all([saving, api('clip-edit', { jobId: job.id, clipId: c.id, ...body }).catch((err) => toast(err.message))]);
  };
  const failed = c.post && c.post.status !== 'scheduled';
  const card = h('div', { class: `card clip ${c.selected ? '' : 'off'}` },
    c.file && h('video', { src: `/clips/${c.file}`, controls: true, preload: 'metadata', playsinline: true }),
    h('label', { class: 'check' },
      h('input', {
        type: 'checkbox', checked: c.selected,
        onchange: (e) => {
          c.selected = e.target.checked;
          card.classList.toggle('off', !c.selected);
          updateBar(job);
          save({ selected: c.selected });
        },
      }),
      `Post this one (score ${c.score})`),
    h('textarea', { 'aria-label': 'Title', rows: 2, value: c.title, onchange: (e) => { c.title = e.target.value; save({ title: c.title }); } }),
    h('textarea', { 'aria-label': 'Description and tags', rows: 3, value: c.caption, onchange: (e) => { c.caption = e.target.value; save({ caption: c.caption }); } }),
    failed && h('p', { class: 'bad small' }, c.post.error || 'This one didn’t finish. Press Post to try it again.'));
  return card;
}

const toPost = (job) => job.clips.filter((c) => c.selected && c.post?.status !== 'scheduled');

function updateBar(job) {
  const b = document.getElementById('postall');
  const n = toPost(job).length;
  b.textContent = n ? `Post ${plural(n, 'clip')} everywhere` : 'Tick a clip to post';
  b.disabled = !n;
}

function hero() {
  const steps = [
    ['youtube', 'Add your free YouTube key', 'This lets the app find videos.'],
    ['ssemble', 'Add your Ssemble key', 'This is the tool from your video. It cuts the clips.'],
    ['uploadpost', 'Add your Upload-Post key', 'This posts to all your accounts.'],
  ];
  const step = steps.findIndex(([k]) => !S.keys[k]);
  if (step >= 0) {
    return h('div', { class: 'card hero' },
      h('p', { class: 'muted' }, `Setup: ${step} of 3 done`),
      h('h1', null, steps[step][1]),
      h('p', null, steps[step][2]),
      h('button', { class: 'go big', onclick: () => go('setup') }, 'Open Setup'));
  }
  const clipping = S.jobs.find((j) => j.status === 'clipping');
  if (S.busy) {
    return h('div', { class: 'card hero' }, h('h1', null, S.busy), h('progress', { 'aria-label': 'Working' }));
  }
  if (clipping) {
    return h('div', { class: 'card hero' },
      h('h1', null, 'Making your clips'),
      h('p', null, `From “${clipping.video.title}”. ${clipping.message}`),
      h('progress', { max: 100, value: clipping.progress, 'aria-label': 'Clip progress' }),
      h('p', { class: 'muted small' }, 'This usually takes 5 to 30 minutes. You can close this tab, but leave the app running.'));
  }
  const best = S.candidates.find((v) => v.rights !== 'none');
  const upcoming = S.jobs.flatMap((j) => j.clips).filter((c) => c.post?.status === 'scheduled' && Date.parse(c.post.at) > Date.now())
    .map((c) => c.post.at).sort();
  const button = S.creditsLeft
    ? h('button', { class: 'go big', onclick: () => act('today', {}, 'Your clips are being made.') }, upcoming.length ? 'Make more clips' : 'Get today’s clips')
    : h('p', { class: 'muted' }, 'You’ve used today’s clip credits. Come back tomorrow, or raise the limit in Setup.');
  const done = upcoming.length > 0;
  return h('div', { class: 'card hero' },
    h('h1', null, done ? `Done. ${plural(upcoming.length, 'clip')} scheduled.` : 'Ready when you are'),
    done
      ? h('p', null, `Next one goes out ${when(upcoming[0])}. The last goes out ${when(upcoming.at(-1))}. You can turn your computer off.`)
      : h('p', null, best ? `Today’s pick: “${best.title}”` : 'The app will find a video and make the clips.'),
    button);
}

function today() {
  const out = [];
  const ready = S.jobs.find((j) => j.status === 'ready');
  if (ready && !S.busy) {
    const failed = ready.clips.some((c) => c.post && c.post.status !== 'scheduled');
    out.push(
      h('h1', null, failed ? 'Some clips still need posting' : `${plural(ready.clips.length, 'clip')} ready`),
      h('p', null, `From “${ready.video.title}”. The best ones are ticked. Watch them, then press the button.`),
      ready.campaign && h('p', { class: 'notice' }, `Paid campaign: “${ready.campaign.name}”. Check the clips follow its rules. After they go live, send in the links from the Posted page.`),
      h('button', { onclick: () => confirm('Throw these clips away?') && act('job-dismiss', { jobId: ready.id }) }, 'Throw these away'),
      h('div', { class: 'clips' }, ready.clips.filter((c) => c.post?.status !== 'scheduled').map((c) => clipCard(ready, c))),
      h('div', { class: 'bar' },
        h('button', {
          id: 'postall', class: 'go big',
          onclick: () => act('post', { jobId: ready.id }, (r) =>
            r.result.failed ? `${r.result.scheduled} scheduled, ${r.result.failed} failed. The reasons are under each clip.` : `${plural(r.result.scheduled, 'clip')} scheduled.`),
        }, '')));
    return out;
  }

  out.push(hero());
  const failed = S.jobs[0]?.status === 'failed' && S.jobs[0];
  if (failed) out.push(h('p', { class: 'notice' }, `The last video didn’t work: ${failed.error} `, h('button', { onclick: () => act('job-dismiss', { jobId: failed.id }) }, 'OK')));
  for (const w of S.scan?.warnings || []) out.push(h('p', { class: 'notice' }, w));
  if (!S.keys.youtube) return out;

  const cleared = S.candidates.filter((v) => v.rights !== 'none').slice(0, 8);
  const locked = S.candidates.filter((v) => v.rights === 'none').slice(0, 8);
  out.push(
    h('h2', null, 'OK to clip'),
    h('p', { class: 'muted small' }, 'Best first. Scores and dollar amounts are this app’s own estimates. They don’t come from YouTube.'),
    cleared.length ? null : h('p', null, 'Nothing here yet. Search now, or add a paid campaign.'),
    h('div', { class: 'row' },
      h('button', { onclick: () => act('scan', {}, 'List updated.') }, 'Search again'),
      h('button', { onclick: () => go('campaigns') }, 'Add a paid campaign')),
    cleared.map((v) => pickCard(v, [
      h('button', { onclick: () => act('clip', { id: v.id }, 'Your clips are being made.') }, 'Clip this one'),
      h('button', { onclick: () => act('skip', { id: v.id }) }, 'Skip'),
    ])));
  if (locked.length) {
    out.push(
      h('h2', null, 'Popular, but ask first'),
      h('p', { class: 'muted small' }, 'The app won’t clip these until you have a yes. Reposting without one can get your accounts removed.'),
      locked.map((v) => pickCard(v, [
        h('button', { onclick: () => copy(askMessage(v), 'Message copied. Send it to the creator.') }, 'Copy message to creator'),
        h('button', {
          onclick: () => {
            const note = prompt('Who gave you permission, and where? (example: “Sam, by email, Dec 21”)');
            if (note?.trim()) act('permission', { id: v.id, note: note.trim() }, 'Saved. It’s now OK to clip.');
          },
        }, 'I have permission'),
        h('button', { onclick: () => act('skip', { id: v.id }) }, 'Skip'),
      ])));
  }
  const link = h('input', { type: 'url', placeholder: 'https://www.youtube.com/watch?v=…' });
  const note = h('input', { type: 'text', placeholder: 'My own video, or who said yes and where' });
  out.push(h('details', null,
    h('summary', null, 'Use my own link'),
    h('label', { class: 'field' }, h('span', null, 'YouTube link'), link),
    h('label', { class: 'field' }, h('span', null, 'Why is it OK to clip?'), note),
    h('button', {
      onclick: () => (note.value.trim() ? act('link', { link: link.value, note: note.value }, 'Added to your list.') : toast('Fill in why it’s OK to clip.')),
    }, 'Add it')));
  return out;
}

// ---------- Campaigns ----------

function platformChecks(chosen) {
  const boxes = Object.entries(S.platforms).map(([id, name]) => [id, h('input', { type: 'checkbox', checked: chosen.includes(id) }), name]);
  return {
    el: h('div', { class: 'checks' }, boxes.map(([, box, name]) => h('label', { class: 'check' }, box, name))),
    get: () => boxes.filter(([, b]) => b.checked).map(([id]) => id),
  };
}
const field = (label, help, input) => h('label', { class: 'field' }, h('span', null, label), help && h('small', null, help), input);
const lines = (el) => el.value.split('\n').map((x) => x.trim()).filter(Boolean);

function campaigns() {
  if (campaignForm) {
    const c = campaignForm;
    const name = h('input', { value: c.name || '' });
    const rate = h('input', { type: 'number', step: '0.01', min: '0', value: c.rate ?? '' });
    const minViews = h('input', { type: 'number', min: '0', value: c.minViews ?? 1000 });
    const ends = h('input', { type: 'date', value: c.ends || '' });
    const sources = h('textarea', { value: (c.sources || []).join('\n') });
    const required = h('input', { value: c.required || '' });
    const disclose = h('input', { type: 'checkbox', checked: c.disclose !== false });
    const plats = platformChecks(c.platforms || ['tiktok', 'instagram', 'youtube']);
    return [
      h('h1', null, c.id ? 'Edit campaign' : 'Add a paid campaign'),
      h('div', { class: 'card' },
        field('Name', null, name),
        field('Pay per 1,000 views ($)', null, rate),
        field('Videos you’re allowed to clip', 'Full YouTube links from the campaign page, one per line.', sources),
        field('Views a clip needs before it pays', null, minViews),
        field('Text or tags the campaign requires', 'Added to every caption. Example: @brand #ad', required),
        field('Last day', 'Leave empty if there isn’t one.', ends),
        h('p', null, h('strong', null, 'Where the campaign lets you post')), plats.el,
        h('label', { class: 'check' }, disclose, 'Mark posts as paid promotion'),
        h('div', { class: 'row top' },
          h('button', {
            class: 'go',
            onclick: async () => {
              const ok = await act('campaign', {
                id: c.id, name: name.value, rate: rate.value, minViews: Number(minViews.value), ends: ends.value,
                sources: lines(sources), required: required.value, disclose: disclose.checked, platforms: plats.get(),
              }, 'Campaign saved.');
              if (ok) { campaignForm = null; render(); }
            },
          }, 'Save campaign'),
          h('button', { onclick: () => { campaignForm = null; render(); } }, 'Cancel'))),
    ];
  }
  return [
    h('h1', null, 'Paid campaigns'),
    h('p', null, 'Creators and brands pay you per 1,000 views to clip their videos. You have permission and you get paid, so the app always picks these first.'),
    h('button', { class: 'go', onclick: () => { campaignForm = {}; render(); } }, 'Add a campaign'),
    S.campaigns.map((c) => h('div', { class: 'card' },
      h('h3', null, c.name),
      h('p', { class: 'small' }, `${money(c.rate)} per 1,000 views, after ${c.minViews.toLocaleString()} views · ${plural(c.sources.length, 'video')}${c.ends ? ` · ends ${c.ends}` : ''}`),
      h('div', { class: 'row' },
        h('button', { onclick: () => { campaignForm = c; render(); } }, 'Edit'),
        h('button', { onclick: () => confirm(`Delete “${c.name}”?`) && act('campaign-delete', { id: c.id }) }, 'Delete')))),
    h('h2', null, 'Where to find them'),
    h('div', { class: 'card' },
      h('p', null, openLink('https://www.ssemble.com/blog/best-clipping-platforms-2026', 'Compare clipping sites'), ' such as Content Rewards and Vyro. Join a campaign there, then copy its details here.'),
      h('p', null, 'Ssemble’s own ', openLink('https://www.ssemble.com/clip-rewards', 'Clip Rewards'), ' campaigns must be made inside Ssemble’s editor, so do those on their site.')),
  ];
}

// ---------- Posted ----------

function posted() {
  const jobs = S.jobs.filter((j) => j.clips.some((c) => c.post?.status === 'scheduled'));
  return [
    h('h1', null, 'Posted and scheduled'),
    h('button', { onclick: () => act('refresh', {}, 'Links updated.') }, 'Update links'),
    !jobs.length && h('p', { class: 'muted' }, 'Nothing yet. Clips show up here after you press Post.'),
    jobs.map((j) => {
      const clips = j.clips.filter((c) => c.post?.status === 'scheduled');
      const links = clips.flatMap((c) => c.post.results || []).filter((r) => r.url).map((r) => r.url);
      return h('div', { class: 'card' },
        h('h3', null, j.video.title),
        j.campaign && h('p', { class: 'small' }, `Campaign: ${j.campaign.name}. Send these links in on the campaign’s site to get paid.`),
        links.length > 0 && h('button', { onclick: () => copy(links.join('\n'), `${plural(links.length, 'link')} copied.`) }, 'Copy all links'),
        h('ul', { class: 'posts' }, clips.map((c) => h('li', null,
          h('strong', null, c.title), h('br'),
          h('span', { class: 'muted small' }, `${when(c.post.at)} · ${c.post.platforms.map((p) => S.platforms[p]).join(', ')}`),
          (c.post.results || []).map((r) => h('div', { class: 'small' },
            `${S.platforms[r.platform] || r.platform}: `,
            r.url ? openLink(r.url, 'open post') : r.ok ? 'live, link not ready yet' : h('span', { class: 'bad' }, r.message)))))));
    }),
  ];
}

// ---------- Setup ----------

async function loadAccounts() {
  if (!S.keys.uploadpost) return;
  try {
    accounts = (await api('accounts')).result.accounts;
  } catch (err) {
    accounts = null;
    toast(err.message);
  }
  if (tab === 'setup' && !typing()) render();
}

function keyRow(name, n, title, help, link, linkText) {
  const input = h('input', { type: 'password', autocomplete: 'off', placeholder: S.keys[name] ? 'Saved. Paste a new one to replace it.' : 'Paste the key here' });
  return h('div', { class: 'card' },
    h('h3', null, `${n}. ${title}${S.keys[name] ? ' ✓' : ''}`),
    h('p', { class: 'small' }, help, ' ', openLink(link, linkText)),
    h('div', { class: 'row' }, input,
      h('button', {
        class: S.keys[name] ? '' : 'go',
        onclick: async () => {
          if (!input.value.trim()) return toast('Paste the key first.');
          await act('keys', { [name]: input.value }, 'Key saved.');
          if (name === 'uploadpost') loadAccounts();
        },
      }, 'Save key')));
}

function setup() {
  const s = S.settings;
  const niches = h('textarea', { value: s.niches.join('\n') });
  const channels = h('textarea', { value: s.approvedChannels.join('\n') });
  const slots = h('textarea', { value: s.slots.join('\n') });
  const tz = h('input', { value: s.timezone });
  const clips = h('input', { type: 'number', min: 1, max: 12, value: s.clipsPerDay });
  const minScore = h('input', { type: 'number', min: 0, max: 100, value: s.minClipScore });
  const perDay = h('input', { type: 'number', min: 1, max: 20, value: s.creditsPerDay });
  const perMonth = h('input', { type: 'number', min: 1, value: s.creditsPerMonth });
  const auto = h('input', { type: 'checkbox', checked: s.autoPrepare });
  const autoAt = h('input', { type: 'time', value: s.autoPrepareAt });
  const hook = h('input', { type: 'checkbox', checked: s.hookTitle });
  const plats = platformChecks(s.platforms);
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [
    h('h1', null, 'Setup'),
    h('p', null, 'Do these four in order. You only do them once.'),
    keyRow('youtube', 1, 'YouTube key', 'Free. Turn on “YouTube Data API v3”, then make an API key.', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'Get it from Google'),
    keyRow('ssemble', 2, 'Ssemble key', 'Needs a paid plan. Click your profile picture, then API Keys.', 'https://app.ssemble.com', 'Open Ssemble'),
    keyRow('uploadpost', 3, 'Upload-Post key', 'The free plan covers 10 posts a month without TikTok. Paid plans add TikTok.', 'https://app.upload-post.com', 'Open Upload-Post'),
    h('div', { class: 'card' },
      h('h3', null, `4. Link your accounts${accounts?.length ? ' ✓' : ''}`),
      accounts?.length
        ? h('ul', { class: 'posts' }, accounts.map((a) => h('li', null, `${S.platforms[a.platform]} ${a.handle}`, a.needsLogin && h('span', { class: 'bad' }, ': log in again'))))
        : h('p', { class: 'small' }, 'You log in on each app’s own page. This app never sees your passwords.'),
      h('div', { class: 'row' },
        h('button', {
          class: accounts?.length ? '' : 'go', disabled: !S.keys.uploadpost,
          onclick: async () => {
            const page = window.open('', '_blank'); // opened now so pop-up blockers allow it
            const r = await act('connect', {});
            const url = r?.result?.url;
            if (url && /^https:\/\//.test(url) && page) { page.opener = null; page.location = url; } else {
              page?.close();
              if (S.demo) toast('In the real app this opens the page where you link accounts.');
            }
          },
        }, 'Link accounts'),
        h('button', { onclick: loadAccounts }, 'Check again'))),
    h('h2', null, 'Your preferences'),
    h('p', { class: 'muted' }, 'These already have good starting values. Change them any time.'),
    h('div', { class: 'card' },
      field('Topics to search', 'One per line, up to 5.', niches),
      field('Channels you can clip', 'Your own, or ones that said yes. One per line, like @channelname.', channels),
      h('p', null, h('strong', null, 'Post to')), plats.el,
      field('Posting times', 'One per line, 24-hour time. Up to 15.', slots),
      field('Time zone', here !== s.timezone ? `This device is in ${here}.` : null, tz),
      field('Clips per day', '1 to 12.', clips),
      field('Only tick clips that score at least', '0 to 100.', minScore),
      h('label', { class: 'check' }, hook, 'Put a hook title on each clip'),
      h('label', { class: 'check' }, auto, 'Make my clips every morning, so they’re waiting for me'),
      field('Start making them at', null, autoAt),
      field('Clip credits per day', 'One credit covers up to 20 minutes of video.', perDay),
      field('Clip credits per month', 'Ssemble’s Pro plan has 30.', perMonth),
      h('button', {
        class: 'go',
        onclick: () => act('settings', {
          niches: lines(niches), approvedChannels: lines(channels), slots: lines(slots), timezone: tz.value.trim(), platforms: plats.get(),
          clipsPerDay: Number(clips.value), minClipScore: Number(minScore.value), creditsPerDay: Number(perDay.value),
          creditsPerMonth: Number(perMonth.value), autoPrepare: auto.checked, autoPrepareAt: autoAt.value, hookTitle: hook.checked,
        }, 'Saved.'),
      }, 'Save preferences')),
  ];
}

// ---------- Shell ----------

const PAGES = { today: ['Today', today], campaigns: ['Campaigns', campaigns], posted: ['Posted', posted], setup: ['Setup', setup] };

function render() {
  if (!S) return;
  document.getElementById('tabs').replaceChildren(...Object.entries(PAGES).map(([id, [name]]) =>
    h('button', { onclick: () => go(id), 'aria-current': tab === id ? 'page' : null }, name)));
  main.replaceChildren(...[S.demo && h('p', { class: 'notice' }, 'Demo mode: everything here is pretend and nothing gets posted.'), PAGES[tab][1]()].flat(3).filter(Boolean));
  const ready = S.jobs.find((j) => j.status === 'ready');
  if (ready && document.getElementById('postall')) updateBar(ready);
}

function showLogin() {
  S = null;
  document.getElementById('tabs').replaceChildren();
  const pw = h('input', { type: 'password', autocomplete: 'current-password' });
  main.replaceChildren(h('form', {
    class: 'card hero',
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        await api('login', { password: pw.value });
        await api('state');
        render();
      } catch (err) {
        toast(err.message);
      }
    },
  }, h('h1', null, 'Log in'), field('Password', null, pw), h('button', { class: 'go big' }, 'Log in')));
  pw.focus();
}

const typing = () => main.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
const watching = () => [...main.querySelectorAll('video')].some((v) => !v.paused);
// Only the things that change on their own; used to avoid redrawing for no reason.
const pulse = () => JSON.stringify([S?.busy, S?.scan, S?.candidates.length, S?.jobs.map((j) => [j.id, j.status, j.progress, j.message])]);

let polling = false;
async function poll() {
  if (!S || polling) return;
  polling = true;
  const before = pulse();
  try {
    await api('state');
    if (pulse() !== before && tab === 'today' && !typing() && !watching()) render();
  } catch { /* the next poll tries again */ }
  polling = false;
}

api('state').then(render).catch((err) => {
  if (S === null && !main.querySelector('form')) main.replaceChildren(h('p', { class: 'bad' }, err.message));
});
setInterval(poll, 3000);
