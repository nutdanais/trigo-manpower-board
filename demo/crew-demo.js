/* The crew page's demo (crew.html?demo): the crew mission link on invented sample data, in this tab
   only, with no database. Loaded by crew.html after fake-db.js, fake-client.js and seed.js, and before
   crew.js. The page is the public one, so nobody is signed in: every call goes to the in-memory
   database as the public key would. A reload starts again from the seed (demo/seed.js seedCrew):
   Non-Rayong's next working day already sent twice, PIN 4821. */
(function (root) {
  "use strict";
  const db = new root.FakeDb();
  const out = root.DemoSeed.seed(db);
  root.__crewDemo = out.crew ? { id: out.crew.id, pin: out.crew.pin, oc: out.crew.oc } : null;
  root.__demo = { db };
  root.SUPABASE_CONFIG = { url: "demo", anonKey: "demo" };
  root.__fakeSession = null;
  root.__fakeSupabaseExec = (q) => db.exec(q, null);
})(window);
