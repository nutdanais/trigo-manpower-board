# Publishing the board to a shareable link (Netlify)

> **⚠️ The manual drag-and-drop process below has been superseded.** The Netlify
> site is now connected to this GitHub repository and rebuilds on push, and
> `config.js` is generated at build time from environment variables rather than
> being copied out of the working folder (which is why `.gitignore` excludes it).
> So the release chore is just: **push to the branch Netlify builds from, having
> run `node bump-version.js`** (see "Releasing a change" in the README). `build-deploy.ps1` and the `deploy/` folder are only needed for a
> hand-upload, which nothing normally requires any more.
>
> The rest of this file is kept as the record of the original setup and as the
> fallback if the Git connection is ever removed. Someone with access to the
> Netlify dashboard should fill in the real build command and the environment
> variable names here — they aren't recorded anywhere in this repo.

The app is a set of static files that talk to Supabase. Netlify hosts those files
for free and gives you one HTTPS link the whole team can open.

The folder to publish (for a hand-upload) is **`deploy/`** — it contains only the
files the app needs (including `version.js`, which the update banner re-reads). (Re-create it any time with `build-deploy.ps1` after a change.)

## Recommended: free account → stable link you can update

Using a free account (rather than the anonymous "Drop" page) means you get a
**permanent URL** you can rename and redeploy to. Worth the extra 2 minutes.

1. Go to https://app.netlify.com and sign up (email, or your Microsoft/Google account).
2. Click **Add new site** → **Deploy manually**.
3. In File Explorer, open this project folder and **drag the `deploy` folder** onto the
   upload area in the browser.
4. Wait ~20 seconds. Netlify gives you a URL like `https://random-name-1234.netlify.app`.
5. (Optional) **Site configuration → Change site name** to something tidy, e.g.
   `trigo-manpower` → your link becomes `https://trigo-manpower.netlify.app`.
6. Open the link, sign in with a Supabase account, and confirm the board loads.
7. Share the link with your team. They sign in with their `@trigo-group.com` account,
   or use **Request access** and wait for you to approve them in Settings → Users.

### To update later (new features, fixes, or config changes)

1. Run `build-deploy.ps1` (double-click, or right-click → Run with PowerShell) to
   refresh the `deploy` folder.
2. In Netlify: open your site → **Deploys** tab → drag the `deploy` folder onto the
   page again. The same URL updates in place. Everyone gets the new version on refresh.

### What's new after sign-in

After someone signs in, the app shows the month's updates page in a popup, in the language they use in the app. Each
person sees it once per browser session until they scroll to the end and tick **Don't show this again**. The page is
`design/december-2026-updates/`, and `build-deploy.ps1` copies it into the `deploy` folder. For next month, make the
new page, point `WHATS_NEW` near the top of the What's new section in `app.js` at it (a new `id` shows it again to
everyone), and change the folder in `build-deploy.ps1`.

## Fastest, no account (just to preview it live)

Go to https://app.netlify.com/drop and drag the `deploy` folder on. You get an instant
public URL — but each drop makes a **new random URL** and it isn't easily updatable,
so use this only for a quick look, not as the real team link.

## Notes

- **Worth setting your Netlify URL as the Supabase Site URL.** Go to
  **Authentication** → **URL Configuration** and put the site's address
  (e.g. `https://trigo-manpower.netlify.app`) in **Site URL**. Nothing in the app
  depends on it any more — this deployment sends no email, so there are no reset or
  invitation links to land anywhere — but it is what a password-recovery link
  triggered from the Supabase dashboard would use, which is the project owner's one
  way back in if they lock themselves out.
- **The anon key in `config.js` is fine to publish** — Row Level Security is the real
  guard, and it requires a valid sign-in for any data access.
- **Access control:** anyone with the link reaches the *sign-in page*, but only people
  with an approved `@trigo-group.com` account can get in, and what they can do once in
  depends on their role (Settings → Users). If you ever need to hide the sign-in page
  itself behind your company identity, that's the Entra ID / Azure route we can revisit
  later.
