let S = null; // latest state from the server
let tools = null; // { claude, clipper } once checked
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

// Runs an action, shows any error, then redraws. Only the slow ones block each other.
const SLOW = ['today', 'scan', 'post', 'retry'];
async function act(path, body, done) {
  const slow = SLOW.includes(path);
  if (slow && working) {
    toast('Still finishing the last thing. One moment.');
    return null;
  }
  if (slow) {
    working = true;
    for (const b of main.querySelectorAll('button.go')) b.disabled = true;
    setTimeout(poll, 400);
  }
  let out = null;
  try {
    await saving;
    out = await api(path, body);
    if (done) toast(typeof done === 'function' ? done(out) : done);
  } catch (err) {
    toast(err.message);
    await api('state').catch(() => {});
  }
  if (slow) working = false;
  render();
  return out;
}

const openLink = (url, text) => h('a', { href: /^https:\/\//.test(url) ? url : '#', target: '_blank', rel: 'noopener noreferrer' }, text);
const when = (iso) => new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: S.settings.timezone }).format(new Date(iso));
const money = (n) => `$${n.toFixed(2)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const go = (name) => { tab = name; campaignForm = null; render(); scrollTo(0, 0); if (name === 'setup') checkTools(); };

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
    v.why && h('p', null, `Claude’s pick: ${v.why}`),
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
    h('p', { class: 'muted small' }, c.reason));
  return card;
}

const toPost = (job) => job.clips.filter((c) => c.selected);

function updateBar(job) {
  const b = document.getElementById('postall');
  const n = toPost(job).length;
  b.textContent = n ? `Post ${plural(n, 'clip')} everywhere` : 'Tick a clip to post';
  b.disabled = !n;
}

const allPosts = () => S.jobs.flatMap((j) => j.clips).filter((c) => c.post);
const targets = (status) => allPosts().flatMap((c) => Object.entries(c.post.targets).filter(([, t]) => t.status === status).map(([p, t]) => ({ c, p, t })));

function hero() {
  if (!S.accounts.youtube) {
    return h('div', { class: 'card hero' },
      h('h1', null, 'Let’s get you set up'),
      h('p', null, 'Three steps, and you only do them once.'),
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
      h('p', { class: 'muted small' }, 'An hour-long video can take 15 to 45 minutes, depending on your computer. You can close this tab, but leave the app running.'),
      h('button', { onclick: () => confirm('Stop making these clips?') && act('job-dismiss', { jobId: clipping.id }) }, 'Stop'));
  }
  const best = S.candidates.find((v) => v.rights !== 'none');
  const upcoming = allPosts().filter((c) => Date.parse(c.post.at) > Date.now()).map((c) => c.post.at).sort();
  const needsApp = targets('waiting').length > 0;
  const button = h('button', { class: 'go big', onclick: () => act('today', {}, 'Your clips are being made.') }, upcoming.length ? 'Make more clips' : 'Get today’s clips');
  const done = upcoming.length > 0;
  return h('div', { class: 'card hero' },
    h('h1', null, done ? `Done. ${plural(upcoming.length, 'clip')} scheduled.` : 'Ready when you are'),
    done
      ? h('p', null, `Next one goes out ${when(upcoming[0])}. The last goes out ${when(upcoming.at(-1))}. ${needsApp ? 'Leave the app running so Instagram can post on time.' : 'You can close the app.'}`)
      : h('p', null, best ? `Today’s pick: “${best.title}”` : 'The app will find a video and make the clips.'),
    button);
}

function today() {
  const out = [];
  const ready = S.jobs.find((j) => j.status === 'ready');
  if (ready && !S.busy) {
    out.push(
      h('h1', null, `${plural(ready.clips.length, 'clip')} ready`),
      h('p', null, `From “${ready.video.title}”. The best ones are ticked. Watch them, then press the button.`),
      ready.campaign && h('p', { class: 'notice' }, `Paid campaign: “${ready.campaign.name}”. Check the clips follow its rules. After they go live, send in the links from the Posted page.`),
      h('button', { onclick: () => confirm('Throw these clips away?') && act('job-dismiss', { jobId: ready.id }) }, 'Throw these away'),
      h('div', { class: 'clips' }, ready.clips.map((c) => clipCard(ready, c))),
      h('div', { class: 'bar' },
        h('button', {
          id: 'postall', class: 'go big',
          onclick: () => act('post', { jobId: ready.id }, (r) =>
            r.result.failed ? 'Some uploads failed. The Posted page shows why.' : `${plural(r.result.clips, 'clip')} on the way.`),
        }, '')));
    return out;
  }

  const broken = targets('failed').length;
  if (broken) out.push(h('p', { class: 'notice' }, `${plural(broken, 'post')} didn’t go through. `, h('button', { onclick: () => go('posted') }, 'See why')));
  out.push(hero(), tiktokCard());
  const failed = S.jobs[0]?.status === 'failed' && S.jobs[0];
  if (failed) out.push(h('p', { class: 'notice' }, `The last video didn’t work: ${failed.error} `, h('button', { onclick: () => act('job-dismiss', { jobId: failed.id }) }, 'OK')));
  for (const w of S.scan?.warnings || []) out.push(h('p', { class: 'notice' }, w));
  if (!S.accounts.youtube) return [...out, ownVideo()];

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
  return [...out, ownVideo()];
}

// TikTok only lets personal apps post privately, so this makes doing it by hand as quick as possible.
function tiktokCard() {
  const list = targets('todo');
  if (!list.length) return null;
  const { c } = list[0];
  return h('div', { class: 'card' },
    h('h2', { class: 'flush' }, `TikTok: ${list.length} left`),
    h('p', { class: 'small' }, 'TikTok doesn’t let personal apps post publicly, so this part is by hand. Do one at a time.'),
    h('h3', null, c.title),
    h('ol', null,
      h('li', null, h('a', { class: 'button', href: `/clips/${c.file}`, download: `${c.title.replace(/[^\p{L}\p{N} ]/gu, '')}.mp4` }, 'Save the video')),
      h('li', null, h('button', { onclick: () => copy(c.tiktokText, 'Caption copied.') }, 'Copy the caption')),
      h('li', null, h('a', { class: 'button', href: 'https://www.tiktok.com/tiktokstudio/upload', target: '_blank', rel: 'noopener noreferrer' }, 'Open TikTok upload'), h('span', { class: 'muted small' }, ` Schedule it for ${when(c.post.at)}`)),
      h('li', null, h('button', { onclick: () => act('tiktok-done', { clipId: c.id }, list.length > 1 ? 'Nice. Here’s the next one.' : 'TikTok is done!') }, 'Done, next one'))));
}

function ownVideo() {
  const link = h('input', { type: 'url', placeholder: 'https://www.youtube.com/watch?v=…' });
  const note = h('input', { type: 'text', placeholder: 'My own video, or who said yes and where' });
  const file = h('input', { type: 'file', accept: 'video/*' });
  const title = h('input', { type: 'text' });
  const campaign = h('select', null, h('option', { value: '' }, 'None. It’s mine or I have permission.'), S.campaigns.map((c) => h('option', { value: c.id }, c.name)));
  return h('details', null,
    h('summary', null, 'Use my own video'),
    h('div', { class: 'card' },
      h('h3', null, 'From a file'),
      field('Video file', 'Best for campaigns that give you a download.', file),
      field('What is it called?', null, title),
      field('Paid campaign', null, campaign),
      h('button', {
        onclick: async () => {
          const f = file.files[0];
          if (!f) return toast('Choose a file first.');
          toast('Copying the video in…');
          try {
            const q = new URLSearchParams({ title: title.value.trim() || f.name.replace(/\.\w+$/, ''), campaign: campaign.value });
            const res = await fetch(`/api/file?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error);
            S = data;
            toast('Your clips are being made.');
            render();
            scrollTo(0, 0);
          } catch (err) { toast(err.message); }
        },
      }, 'Make clips from this file')),
    h('div', { class: 'card' },
      h('h3', null, 'From a YouTube link'),
      field('YouTube link', null, link),
      field('Why is it OK to clip?', null, note),
      h('button', { onclick: () => act('link', { link: link.value, note: note.value }, 'Added to your list.') }, 'Add it to my list')));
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
        field('Videos you’re allowed to clip', 'YouTube links, one per line. If they give you a file instead, leave this empty.', sources),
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
      h('p', null, openLink('https://www.ssemble.com/blog/best-clipping-platforms-2026', 'Compare clipping sites'), ' such as Content Rewards and Vyro. Joining is usually free. Join a campaign there, then copy its details here.'),
      h('p', null, 'Skip Ssemble’s own campaigns. Those clips have to be made in Ssemble’s editor.')),
  ];
}

// ---------- Posted ----------

const STATUS = { queued: 'uploading soon', sending: 'uploading', waiting: 'waiting for its time', failed: 'failed', todo: 'post it from the Today page' };

function posted() {
  const jobs = S.jobs.filter((j) => j.clips.some((c) => c.post));
  return [
    h('h1', null, 'Posted and scheduled'),
    !jobs.length && h('p', { class: 'muted' }, 'Nothing yet. Clips show up here after you press Post.'),
    jobs.map((j) => {
      const clips = j.clips.filter((c) => c.post);
      const links = clips.filter((c) => Date.parse(c.post.at) < Date.now()).flatMap((c) => Object.values(c.post.targets)).map((t) => t.url).filter(Boolean);
      return h('div', { class: 'card' },
        h('h3', null, j.video.title),
        j.campaign && h('p', { class: 'small' }, `Campaign: ${j.campaign.name}. Send these links in on the campaign’s site to get paid.`),
        links.length > 0 && h('button', { onclick: () => copy(links.join('\n'), `${plural(links.length, 'link')} copied.`) }, 'Copy live links'),
        h('ul', { class: 'posts' }, clips.map((c) => h('li', null,
          h('strong', null, c.title), h('br'),
          h('span', { class: 'muted small' }, when(c.post.at)),
          Object.entries(c.post.targets).map(([p, t]) => {
            const live = t.status === 'live' || Date.parse(c.post.at) < Date.now();
            return h('div', { class: 'small' }, `${S.platforms[p]}: `,
              STATUS[t.status] || (live ? 'live' : 'scheduled'),
              t.url && [' · ', openLink(t.url, 'open')],
              t.error && t.status !== 'scheduled' && t.status !== 'live' && h('span', { class: 'bad' }, ` ${t.error} `),
              t.status === 'failed' && h('button', { onclick: () => act('retry', { clipId: c.id, platform: p }, 'Tried again.') }, 'Try again'));
          })))));
    }),
  ];
}

// ---------- Setup ----------

async function checkTools() {
  try {
    tools = (await api('tools')).result;
  } catch (err) {
    toast(err.message);
  }
  if (tab === 'setup' && !typing()) render();
}

const secretInput = (saved) => h('input', { type: 'password', autocomplete: 'off', placeholder: saved ? 'Saved. Paste a new one to replace it.' : 'Paste it here' });
const code = (text) => h('div', { class: 'row' }, h('code', null, text), h('button', { onclick: () => copy(text, 'Copied.') }, 'Copy'));

function claudeCard() {
  const c = tools?.claude;
  const windows = /Windows/.test(navigator.userAgent);
  return h('div', { class: 'card' },
    h('h3', null, `1. Claude${c?.loggedIn ? ' ✓' : ''}`),
    !tools && h('p', { class: 'small' }, 'Checking…'),
    c?.loggedIn && h('p', { class: 'small' }, 'Connected. It uses your own Claude plan, never paid API credits.'),
    c && !c.installed && [
      h('p', { class: 'small' }, `Open ${windows ? 'PowerShell' : 'Terminal'}, paste this and press Enter:`),
      code(windows ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash')],
    c && !c.loggedIn && [
      h('p', { class: 'small' }, 'Then type this, press Enter, and log in with your Max account:'),
      code('claude')],
    tools && !tools.clipper && h('p', { class: 'bad small' }, 'The clip tools aren’t installed. Close the app and start it again.'),
    h('button', { onclick: () => { tools = null; render(); checkTools(); } }, 'Check again'));
}

function youtubeCard() {
  const a = S.accounts;
  const id = h('input', { type: 'text', autocomplete: 'off', placeholder: a.googleKeys ? 'Saved' : 'Ends in .apps.googleusercontent.com' });
  const secret = secretInput(a.googleKeys);
  return h('div', { class: 'card' },
    h('h3', null, `2. YouTube${a.youtube ? ' ✓' : ''}`),
    a.youtube ? h('p', { class: 'small' }, `Signed in: ${a.youtube}`) : h('p', { class: 'small' }, 'Free. Finds videos and uploads your Shorts.'),
    h('details', a.googleKeys ? null : { open: true },
      h('summary', null, 'Get your Google keys'),
      h('ol', { class: 'small' },
        h('li', null, openLink('https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'Open this Google page'), '. Make a project if it asks, then press Enable.'),
        h('li', null, 'Open ', openLink('https://console.cloud.google.com/auth/overview', 'the sign-in setup page'), '. Press Get started and choose External.'),
        h('li', null, 'Under Audience, press ', h('strong', null, 'Publish app'), '. If you skip this, you’ll have to sign in again every week.'),
        h('li', null, 'Under Clients, press Create client, choose ', h('strong', null, 'Desktop app'), ', then copy the two codes here.')),
      field('Client ID', null, id),
      field('Client secret', null, secret),
      h('button', { class: a.googleKeys ? '' : 'go', onclick: () => act('google-keys', { id: id.value, secret: secret.value }, 'Saved. Now press Sign in to YouTube.') }, 'Save keys')),
    a.googleKeys && h('button', {
      class: a.youtube ? '' : 'go',
      onclick: async () => { const r = await act('google-start', {}); if (r?.result?.url.startsWith('https://accounts.google.com/')) location.href = r.result.url; },
    }, a.youtube ? 'Sign in again' : 'Sign in to YouTube'),
    a.googleKeys && !a.youtube && h('p', { class: 'muted small' }, 'Google will warn that it hasn’t checked the app. That’s normal, because the app is yours. Press Advanced, then continue.'));
}

function metaCard() {
  const a = S.accounts;
  const page = a.pages.find((p) => p.id === a.page);
  const id = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: a.metaKeys ? 'Saved' : 'A long number' });
  const secret = secretInput(a.metaKeys);
  const token = secretInput(false);
  const pick = h('select', { onchange: () => act('meta-page', { id: pick.value }, 'Page changed.') }, a.pages.map((p) => h('option', { value: p.id }, p.name)));
  if (page) pick.value = page.id;
  return h('div', { class: 'card' },
    h('h3', null, `3. Instagram and Facebook${page ? ' ✓' : ''}`),
    page
      ? h('p', { class: 'small' }, `Facebook Page: ${page.name}. Instagram: ${page.ig ? `@${page.ig}` : 'none linked to this Page yet'}.`)
      : h('p', { class: 'small' }, 'Free. You need a Facebook Page, and an Instagram creator or business account linked to it. You can skip this for now.'),
    a.pages.length > 1 && field('Which Page?', null, pick),
    h('details', null,
      h('summary', null, page ? 'Connect again' : 'Show me how'),
      h('ol', { class: 'small' },
        h('li', null, openLink('https://developers.facebook.com/apps/creation/', 'Create a Meta app'), ' for managing your Page and Instagram.'),
        h('li', null, 'In App settings, Basic: copy the App ID and App secret here. Then switch the app to Live, or only you will see the Facebook posts.'),
        h('li', null, 'Open the ', openLink('https://developers.facebook.com/tools/explorer/', 'Graph API Explorer'), ', pick your app, and add these permissions:'),
        code('pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic, instagram_content_publish'),
        h('li', null, 'Press Generate access token, agree, then paste the token here.')),
      field('App ID', null, id), field('App secret', null, secret), field('Access token', null, token),
      h('button', { class: 'go', onclick: () => act('meta-connect', { id: id.value, secret: secret.value, token: token.value }, 'Connected.') }, 'Connect')));
}

function select(options, value) {
  const el = h('select', null, options.map(([v, name]) => h('option', { value: v }, name)));
  el.value = value;
  return el;
}

function setup() {
  const s = S.settings;
  const niches = h('textarea', { value: s.niches.join('\n') });
  const channels = h('textarea', { value: s.approvedChannels.join('\n') });
  const slots = h('textarea', { value: s.slots.join('\n') });
  const tz = h('input', { value: s.timezone });
  const clips = h('input', { type: 'number', min: 1, max: 12, value: s.clipsPerDay });
  const minScore = h('input', { type: 'number', min: 0, max: 100, value: s.minClipScore });
  const maxLen = h('input', { type: 'number', min: 20, max: 90, value: s.maxSeconds });
  const maxVid = h('input', { type: 'number', min: 5, max: 240, value: s.maxVideoMinutes });
  const model = select([['haiku', 'Haiku: uses the least of your plan'], ['sonnet', 'Sonnet: recommended'], ['opus', 'Opus: uses the most']], s.claudeModel);
  const speech = select([['base', 'Fast'], ['small', 'Balanced'], ['medium', 'Most accurate, slow']], s.speechModel);
  const auto = h('input', { type: 'checkbox', checked: s.autoPrepare });
  const autoAt = h('input', { type: 'time', value: s.autoPrepareAt });
  const hook = h('input', { type: 'checkbox', checked: s.hookTitle });
  const plats = platformChecks(s.platforms);
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [
    h('h1', null, 'Setup'),
    h('p', null, 'Do these in order. You only do them once, and all of it is free.'),
    claudeCard(), youtubeCard(), metaCard(),
    h('div', { class: 'card' },
      h('h3', null, '4. TikTok'),
      h('p', { class: 'small' }, 'Nothing to set up. TikTok doesn’t let personal apps post publicly, so the Today page walks you through each one.')),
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
      field('Longest clip, in seconds', '20 to 90.', maxLen),
      field('Longest video to use, in minutes', 'Longer videos take longer to work through.', maxVid),
      field('Claude model', null, model),
      field('Caption accuracy', 'If captions have mistakes, go up one.', speech),
      h('button', {
        class: 'go',
        onclick: () => act('settings', {
          niches: lines(niches), approvedChannels: lines(channels), slots: lines(slots), timezone: tz.value.trim(), platforms: plats.get(),
          clipsPerDay: Number(clips.value), minClipScore: Number(minScore.value), maxSeconds: Number(maxLen.value), maxVideoMinutes: Number(maxVid.value),
          claudeModel: model.value, speechModel: speech.value, autoPrepare: auto.checked, autoPrepareAt: autoAt.value, hookTitle: hook.checked,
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
const pulse = () => JSON.stringify([S?.busy, S?.scan, S?.candidates.length, S?.jobs.map((j) => [j.id, j.status, j.progress, j.message, j.clips.map((c) => c.post && Object.values(c.post.targets).map((t) => t.status))])]);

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

// Google's sign-in comes back to "/#setup=<message>".
const note = decodeURIComponent(location.hash.match(/^#setup=(.*)$/)?.[1] || '');
if (note) {
  history.replaceState(null, '', '/');
  tab = 'setup';
  toast(note === 'youtube-ok' ? 'YouTube is connected.' : note);
}

api('state').then(() => { render(); if (tab === 'setup') checkTools(); }).catch((err) => {
  if (S === null && !main.querySelector('form')) main.replaceChildren(h('p', { class: 'bad' }, err.message));
});
setInterval(poll, 3000);
