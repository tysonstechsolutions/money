# Money

Finds a video worth clipping, makes the shorts, writes the titles and tags, and schedules them to all your accounts. You press one button to make clips and one button to post them.

## Try it first (no accounts, nothing gets posted)

1. Install [Node.js](https://nodejs.org) (the button marked LTS).
2. Double-click `demo-windows.bat` or `demo-mac.command`.
3. Your browser opens. Press the green button.

## Use it for real

1. Double-click `start-windows.bat` or `start-mac.command`.
2. Open **Setup** and do the four steps in order. You only do them once.

| Step | What it does | Cost (checked December 21, 2026) |
|---|---|---|
| YouTube key | Finds videos | Free |
| Ssemble key | Cuts the clips | From $15 a month, or $72 a year |
| Upload-Post key | Posts everywhere | From $24 a month, or $192 a year. The free plan has 10 posts a month and no TikTok |
| Link accounts | You log in on each app's own page | Free |

Facebook needs a Page. Instagram needs a professional (creator or business) account.

## Every day

1. Open the app. If you left it running, your clips are already waiting.
2. Watch the clips. Untick any you don't like.
3. Press **Post clips everywhere**.
4. Close it. The posts are held online, so your computer can be off.

## How it picks videos

It only clips videos you're allowed to use, in this order:

1. **Paid campaigns** you add. These pay per 1,000 views.
2. **Your channels**, and channels or videos you have permission for.
3. **Creative Commons** videos. Credit is added to the caption for you.

Other viral videos are listed under "Popular, but ask first" with a message you can send to the creator.

The score (0 to 100) mixes views per day, views compared to the channel's size, likes and comments, and how few Shorts cover the same topic. "Market gap" means plenty of views and five or fewer matching Shorts. Scores and dollar amounts are this app's own estimates. They don't come from YouTube.

Dollar estimates use [Ssemble's published numbers](https://www.ssemble.com/llms.txt): about 13% of clips pass 1,000 views, and those average 2,538 views. A new account may do worse.

## Good to know

- **YouTube's scoring rule:** YouTube lets apps calculate their own scores only after you accept [an extra set of terms](https://developers.google.com/youtube/terms/derived-metrics-policy). Do that when you make your key.
- **Limits:** YouTube allows 100 searches a day, and one search in this app uses up to about 45. TikTok takes 15 posts a day per account through Upload-Post.
- **Your keys** are saved in `data/db.json` on your computer. Don't share that folder. Git ignores it.
- **Open it from your phone:** run the app on a server with `APP_PASSWORD` set to a long password, behind HTTPS. Without a password it only opens on the computer it runs on.

## For developers

No packages to install. `npm start`, `npm run demo`, `npm test`. Settings by environment variable: `PORT`, `DATA_DIR`, `APP_PASSWORD`, `YOUTUBE_API_KEY`, `SSEMBLE_API_KEY`, `UPLOAD_POST_API_KEY`.

| File | Job |
|---|---|
| `server.js` | Web server and routes |
| `src/pipeline.js` | The daily routine: find, clip, post |
| `src/youtube.js` | Finds videos |
| `src/score.js` | Scores and dollar estimates |
| `src/ssemble.js` | Makes clips |
| `src/uploadpost.js` | Links accounts and schedules posts |
| `src/schedule.js` | Posting times |
| `public/` | The screens |
