# Lift Log — workout tracker with accounts

A phone web app for logging a trainer's programs week by week. Each person signs in with their
own account; their programs, logs, progress and profile are private to them.

## Folders
- `app/` — the app. **This is what goes online.** No personal data in it.
  - `config.js` — your Supabase URL + anon key (empty = demo mode, accounts only in that browser).
- `supabase/setup.sql` — creates the database table and the security rules (each user can only reach their own row).
- `data/starter-data.json` — your 7 programs + history from the Word notes. **Keep private**; import it once after signing in.
- `tools/build-data.js` — regenerates `starter-data.json` (`node tools/build-data.js`).
- `tools/serve.js` — local test server (`node tools/serve.js` → http://localhost:5173/app/).

## 1. Cloud accounts (Supabase, free)
1. Sign up at https://supabase.com → **New project** (any name, e.g. `liftlog`; pick a region close to you; save the DB password somewhere safe).
2. Left menu **SQL Editor** → New query → paste all of `supabase/setup.sql` → **Run**.
3. **Project Settings → API**: copy the **Project URL** and the **anon public** key into `app/config.js`.
4. **Authentication → URL Configuration**: set **Site URL** to the app's web address (from step 2 below)
   so the email links (confirm account / reset password) open the app.
5. Optional: **Authentication → Providers → Email** — turn off "Confirm email" if you don't want a confirmation email on sign-up.

## 2. Hosting (GitHub Pages, free)
Put the contents of `app/` online (see Git setup, or upload through github.com), then enable
**Settings → Pages** on the repository. The app will be at `https://<username>.github.io/<repo>/`.

## 3. On the iPhone
Open the address in **Safari** → Share → **Add to Home Screen** → sign in.
Import `starter-data.json` once (Account → Programs → Import) — easiest from the PC browser, since the data syncs to the phone.

## Day-to-day
- Tick a day done (circle on the Workout tab, or "Mark day as done" at the bottom of a day). When every
  day of a week is done (abs finishers included), the week is marked complete automatically.
- New program from the trainer: drop the PDF in this folder and ask Claude Code to add it; import the file it makes.

## Live and staging

| | Branch | Address | Database |
|---|---|---|---|
| **Live** | `main` | https://lynnelkhoury-lb.github.io/liftlog/ | live Supabase project |
| **Staging** | `dev` | https://lynnelkhoury-lb.github.io/liftlog/staging/ | separate test Supabase project (demo mode until set in `app/config.js`) |

- New work happens on `dev` (or a short branch merged into `dev`). Every push to `main` or `dev` republishes both copies.
- Running the app on `localhost` always uses staging, so local testing never touches live data.
- Staging shows a red **STAGING** label and keeps its own browser storage and offline cache.
- Database changes live in `supabase/migrations/` (numbered). Run each one on staging first; run it on live only when releasing.
- Release: merge `dev` into `main` (pull request), run any new migrations on the live project, then tag the release (`v1.1`, …). `v1.0` is the last version before trainer accounts, for rollback.
