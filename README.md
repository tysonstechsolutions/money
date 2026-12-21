# Money

Your own clipping app. It finds a video, Claude picks the best moments, your computer makes the shorts, and it posts them. No monthly fees: it uses the Claude plan you already have.

## Try it first (pretend mode, nothing gets posted)

1. Install [Node.js](https://nodejs.org) (the button marked LTS).
2. Double-click `demo-windows.bat` or `demo-mac.command`.
3. Your browser opens. Press the green button.

## Use it for real

1. Install [Python](https://www.python.org/downloads/) too. On Windows, tick "Add python.exe to PATH".
2. Double-click `start-windows.bat` or `start-mac.command`. The first start installs the free clip tools (about 700 MB). The first video also downloads a speech model (about 500 MB).
3. Open **Setup** and follow the steps. You only do them once:

| Step | What it does | Cost |
|---|---|---|
| Claude | Picks videos and moments, writes titles, captions and tags | Your Claude plan |
| YouTube | Finds videos, uploads and schedules Shorts | Free |
| Instagram and Facebook | Posts Reels. Needs a Facebook Page and a linked Instagram creator or business account | Free |
| TikTok | Nothing to set up. You post these by hand, with help | Free |

## Every day

1. Open the app. If you left it running, clips are already waiting.
2. Watch them. Untick any you don't like.
3. Press **Post clips everywhere**.
4. Do the TikTok cards, one at a time.

YouTube and Facebook hold the schedule themselves. Instagram can't, so **leave the app running** until those have gone out. If the computer was off, they go out slowly once it's back.

## Which videos it uses

It only clips videos you're allowed to use, in this order:

1. **Paid campaigns** you add. These pay per 1,000 views.
2. **Your channels**, and channels or videos you have permission for.
3. **Creative Commons** videos. Credit is added for you.

Other viral videos are listed under "Popular, but ask first" with a message you can send to the creator. You can also drop in a video file under "Use my own video".

The score (0 to 100) mixes views per day, views compared to the channel's size, likes and comments, and how few Shorts cover the same topic. Scores and dollar amounts are this app's own estimates. They don't come from YouTube. Dollar estimates use [Ssemble's published numbers](https://www.ssemble.com/llms.txt): about 13% of clips pass 1,000 views, and those average 2,538 views. A new account may do worse.

## Good to know

- **Downloading from YouTube:** YouTube's rules don't allow apps to download videos without its approval, even when the creator says yes. The app does it for links you clear. The risk is losing your Google keys or account access. The safest way is to use the file a campaign or creator gives you.
- **YouTube's scoring rule:** apps may calculate their own scores only after you accept [an extra set of terms](https://developers.google.com/youtube/terms/derived-metrics-policy).
- **Claude:** the app runs Claude Code signed in as you, and counts toward your normal plan limits. It ignores API keys, so it can't run up an API bill. This is fine for your own use. If you ever sell this app, other people's use would need API keys.
- **YouTube searches:** 100 a day are free, and one search in this app uses up to about 45.
- **Your sign-ins** are saved in `data/db.json` on your computer. Don't share that folder. Git ignores it.
- **If downloads stop working,** close the app and open it again. It updates its downloader about once a week.

## For developers

`npm start`, `npm run demo`, `npm test`. Environment variables: `PORT`, `DATA_DIR`, `APP_PASSWORD` (also lets other devices connect; put it behind HTTPS), `CLAUDE_PATH`, `CLIPPER_PYTHON`.

| File | Job |
|---|---|
| `server.js` | Web server and routes |
| `setup.js`, `requirements.txt` | Installs the clip tools |
| `src/pipeline.js` | The daily routine: find, clip, post |
| `src/claude.js` | Everything Claude decides |
| `clipper/clipper.py` | Downloads, transcribes, follows faces, adds captions |
| `src/youtube.js`, `src/score.js` | Finds and scores videos |
| `src/google.js`, `src/meta.js` | Sign-in and posting |
| `public/` | The screens |

Included in `clipper/`: the Anton font (SIL Open Font License) and the YuNet face detector (MIT).
