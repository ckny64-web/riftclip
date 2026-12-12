# Online match history: setup

Riftclips on your PC uploads a summary of each match to your own Supabase
project; a small website (hosted on Vercel) shows it on your phone or any
browser, with your PC off. No video is uploaded.

## 1. Supabase

1. Create a free project at https://supabase.com (any name and region close
   to you). Note the **Project URL** and the public key: the **anon** key, or
   on newer projects the **publishable** key (`sb_publishable_…`), under
   Project Settings → API Keys / Data API. Both are safe to put in the
   website; the database rules below keep your data private. Never use the
   service role or secret key.
2. SQL Editor → New query → paste all of `web/supabase/schema.sql` → Run.
   Then a second query with all of `web/supabase/clips.sql` → Run (the clips
   table and the private `clips` storage bucket).
3. Authentication → Sign In / Providers → Email: keep it **on**; magic links
   are the default.
4. Leave the email templates as they are (changing them needs your own
   mail server on the free plan). The website signs in with the emailed
   link; Riftclips on your PC and the home-screen app sign in with a password
   you set on the website (step 3 below).
5. Sign in once (from the website or Riftclips) so your account exists, then
   Authentication → Sign In / Providers → turn **off** "Allow new users to
   sign up", so nobody else can make an account.
6. Authentication → URL Configuration: set **Site URL** to your Vercel
   address (step 2), and add it under Redirect URLs too.

Free projects pause after about a week with no activity. Playing games
(uploads) or opening the site keeps it awake; a paused project is restored
from the Supabase dashboard.

## 2. Vercel

1. Sign in at https://vercel.com with GitHub → **Add New → Project** →
   import the `riftclip` repository.
2. **Root Directory**: `web`. Framework preset: **Other** (the build command
   and output folder come from `web/vercel.json`).
3. **Environment Variables**: `SUPABASE_URL` = the Project URL, and
   `SUPABASE_ANON_KEY` = the anon / publishable key. → **Deploy**.
4. Copy the address it gives you (e.g. `https://riftclip-xyz.vercel.app`) into
   Supabase step 6 (Site URL and Redirect URLs).
5. On your phone: open the address, sign in with the emailed link (or type the
   code), then Share → **Add to Home Screen** for an app-like icon.

Every push to `main` redeploys the site by itself. The site only reads; it
never changes your matches.

## 3. Riftclips

1. Open the website **in your phone's or PC's browser**, sign in with the
   emailed link, then go to **Me › App password** and set a password.
2. Riftclips on your PC: Settings → **Online history** → paste the Project URL
   and the key → your email and that password → **Sign in**. The URL and key
   are saved with it; the password is not kept (only the sign-in session).
3. The first upload starts by itself and sends your whole library in batches
   of 50 (a few minutes for a few thousand matches); the card shows how far
   it is. Afterwards Riftclips uploads by itself after each match, after
   deleting matches, imports and champion fills, and every 15 minutes if
   anything changed. Never during a game.
4. On your phone: Share → **Add to Home Screen**. The home-screen app keeps
   its own sign-in (a tapped email link opens the browser, not the app), so
   sign in there with your email and password.

What is uploaded per match: champion, queue, result, date, length, K/D/A,
all ten players (Riot IDs, champions, ranks, scores), the timeline of kills
and objectives, the gold lead (one point per 15 s) and op.gg links. Full
recordings and file paths are never uploaded.

**Clips** go online as a 720p60 copy (about 4 Mbps, roughly 10 MB for a 20 s
clip) plus a thumbnail, into a private bucket only you can read. Which clips:
Settings → Online history → *Favorites* (on by default) and *clips from the
last N days* (7 by default; 0 = none). A clip that no longer qualifies, or is
deleted, is removed online too. The free plan has 1 GB of storage, about 100
clips of 20 s; the card shows how much is in use. They appear in the
website's **Clips** tab and on each match's page.

Deleting a match in Riftclips deletes it online too. **Sign out** stops
uploads; what is online stays (delete it in the Supabase Table Editor if
wanted). Problems are written to `riftclip.log` as `online history: …`.
