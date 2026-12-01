// resolve-map-link — follows a Google Maps short link to the full address it stands for.
//
// A link from the phone's Share button (https://maps.app.goo.gl/…) holds no position in its text;
// the position is in the address it redirects to. A browser is not allowed to read where another
// site redirects, so the app asks this function: it opens the short link, follows the redirects
// without reading any page, and returns the final address. The app then reads the pin out of it
// with HostPin.fromLink (host-pin.js), the same as for a link pasted in full.
//
// Only Google's short-link hosts are followed, and only to Google addresses, so this cannot be
// used to fetch anything else. Signed-in users only: Supabase checks the caller's token before the
// function runs (the default "Verify JWT" setting; leave it on).
//
// Deploy it from the Supabase dashboard (Edge Functions → Deploy a new function → name it
// resolve-map-link → paste this file) or with `supabase functions deploy resolve-map-link`.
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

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
      return json({ url: current.toString() });
    }
    let next: URL;
    try { next = new URL(loc, current); } catch { return json({ error: "Google sent an address that could not be read." }, 502); }
    if (!isGoogle(next)) return json({ error: "The link did not lead to Google Maps." }, 400);
    current = next;
    // a full Maps address (or the consent page carrying it) is all the app needs
    if (!isShortLink(current)) return json({ url: current.toString() });
  }
  return json({ error: "The link redirected too many times." }, 502);
});
