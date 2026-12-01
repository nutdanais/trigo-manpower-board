// resolve-map-link — follows a Google Maps short link to the full address it stands for.
//
// A link from the phone's Share button (https://maps.app.goo.gl/…) holds no position in its text;
// the position is in the address it redirects to. A browser is not allowed to read where another
// site redirects, so the app asks this function: it opens the short link, follows the redirects
// and returns the final address. The app then reads the pin out of it with HostPin.fromLink
// (host-pin.js), the same as for a link pasted in full. A link shared from the phone often lands
// on an address that only names the place (…/maps?q=<name>&ftid=…): then the function also opens
// Google's page for that place and returns the position its preview map is centred on (lat, lng).
//
// Only Google's short-link hosts are followed, and only to Google addresses, so this cannot be
// used to fetch anything else. Signed-in users only: the function asks Supabase's sign-in service
// (/auth/v1/user) whether the caller's token belongs to a signed-in user, and refuses it otherwise.
//
// Deploy it from the Supabase dashboard (Edge Functions → Deploy a new function → name it
// resolve-map-link → paste this file) or with `supabase functions deploy resolve-map-link
// --no-verify-jwt`. Turn **Verify JWT off** for it (the function's Details / Settings): a project
// that signs its tokens with the newer signing keys has that gateway check refuse every call with a
// 401 before this code runs, and the function makes the same check itself in a way that works with
// both kinds of keys. A project on Supabase's newer API keys may also only let a function be called
// with its publishable key (sb_publishable_…) in the apikey header: then the app's key in config.js
// (the Netlify environment variable) must be the publishable key, not the older anon key (eyJ…).
// There are no secrets to configure, and no Google key is needed.
//
// Until it is deployed the app still works: a short link is saved as before, and the host waits
// under "Not on map" for a planner to place its pin.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const MAX_HOPS = 6;

function isShortLink(u: URL): boolean {
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (host === "maps.app.goo.gl") return true;
  if (host === "goo.gl") return u.pathname.startsWith("/maps/");
  if (host === "g.co") return u.pathname.startsWith("/kgs/");
  return false;
}

/* where a redirect may go: Google's own addresses (google.com, google.co.th, maps.google.com,
   consent.google.com, …) and the short-link hosts themselves */
function isGoogle(u: URL): boolean {
  const host = u.hostname.toLowerCase();
  return u.protocol === "https:" && (isShortLink(u) || /(^|\.)google\.[a-z.]{2,6}$/.test(host));
}

/* A position written in a Google Maps address, in the order HostPin.fromLink (host-pin.js) reads it */
function fromAddress(u: string): [number, number] | null {
  const s = u.replace(/%2C/gi, ",");
  const m = s.match(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/)
    || s.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/)
    || s.replace(/\+/g, "").match(/[?&](?:q|query|ll|center|destination)=(?:loc:)?(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/)
    || s.replace(/\+/g, "").match(/\/maps\/(?:place|search)\/(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/);
  return m ? valid(+m[1], +m[2]) : null;
}
/* A place's position in Google's own page for it, when its address has none (a link shared from the phone lands
   on ".../maps?q=<name>&ftid=...", which names the place but holds no position). The page's preview picture is a
   map centred on the place: <meta content=".../staticmap?center=13.0851%2C100.9149&..." property="og:image">.
   The same as HostPin.fromPage (host-pin.js). */
function fromPage(html: string): [number, number] | null {
  const m = html.match(/staticmap\?center=(-?\d{1,2}\.\d+)(?:%2C|,)(-?\d{1,3}\.\d+)/i)
    || html.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  return m ? valid(+m[1], +m[2]) : null;
}
function valid(lat: number, lng: number): [number, number] | null {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? [lat, lng] : null;
}
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

/* the address is final: answer with it, and with the place's position from its page when the address has none */
async function answer(url: URL): Promise<Response> {
  if (fromAddress(decodeURIComponent(url.toString())) || /(^|\.)consent\.google\./i.test(url.hostname)) return json({ url: url.toString() });
  let page = url;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetch(page, { redirect: "manual", headers: { "User-Agent": BROWSER, "Accept-Language": "en" } });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        const next = new URL(loc, page);
        if (!isGoogle(next)) break;
        const inAddress = fromAddress(decodeURIComponent(next.toString()));
        if (inAddress) return json({ url: next.toString() });
        page = next;
        continue;
      }
      if (!res.ok) { await res.body?.cancel(); if (res.status === 429) return json({ url: url.toString(), error: "Google refused the request (too many requests).", blocked: true }); break; }
      const html = (await res.text()).slice(0, 3_000_000);
      const at = fromPage(html);
      if (at) return json({ url: url.toString(), lat: at[0], lng: at[1], from: "page" });
      break;
    }
  } catch { /* the address alone is still an answer */ }
  return json({ url: url.toString() });
}

/* Is the caller signed in? Supabase's sign-in service answers for the token the app sends (the
   signed-in user's access token), with the key the app sends beside it. */
async function signedIn(req: Request): Promise<boolean> {
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer\s+\S+/i.test(auth)) { console.log("resolve-map-link: no sign-in token in the request"); return false; }
  const base = Deno.env.get("SUPABASE_URL") || "";
  // the key the app sent first, then the project's own: either one lets the sign-in service answer
  const keys = [req.headers.get("apikey"), Deno.env.get("SUPABASE_ANON_KEY")].filter((k, i, a) => k && a.indexOf(k) === i) as string[];
  if (!base || !keys.length) { console.log("resolve-map-link: SUPABASE_URL or a key is missing"); return false; }
  for (const key of keys) {
    try {
      const res = await fetch(`${base}/auth/v1/user`, { headers: { Authorization: auth, apikey: key } });
      const text = await res.text();
      if (res.ok) return true;
      console.log(`resolve-map-link: the sign-in service answered ${res.status}: ${text.slice(0, 200)}`);
    } catch (e) {
      console.log(`resolve-map-link: the sign-in service could not be reached: ${e}`);
    }
  }
  return false;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  if (!(await signedIn(req))) return json({ error: "Sign in to the board to read map links." }, 401);

  let body: { url?: unknown };
  try { body = await req.json(); } catch { return json({ error: "Send { url }." }, 400); }
  let current: URL;
  try { current = new URL(String(body.url || "").trim()); } catch { return json({ error: "That is not a link." }, 400); }
  if (!isShortLink(current)) return json({ error: "Only Google Maps short links (maps.app.goo.gl) are followed." }, 400);

  for (let hop = 0; hop < MAX_HOPS; hop++) {
    let res: Response;
    try {
      res = await fetch(current, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (compatible; map-link-resolver)" } });
    } catch {
      return json({ error: "Google could not be reached." }, 502);
    }
    await res.body?.cancel();
    const loc = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !loc) {
      // no further redirect: this is the address the link stands for
      return answer(current);
    }
    let next: URL;
    try { next = new URL(loc, current); } catch { return json({ error: "Google sent an address that could not be read." }, 502); }
    if (!isGoogle(next)) return json({ error: "The link did not lead to Google Maps." }, 400);
    // Google's "unusual traffic" page: it refuses this server, not the link
    if (/\/sorry\//.test(next.pathname)) return json({ error: "Google refused the request from the server (its unusual-traffic page).", blocked: true }, 502);
    current = next;
    // a full Maps address (or the consent page carrying it): read it, or the place's page when it holds no position
    if (!isShortLink(current)) return answer(current);
  }
  return json({ error: "The link redirected too many times." }, 502);
});
