// End-to-end check of the account API through the game server: sign in with an emailed code (the
// dev API returns it), save preferences, upload a real FIT made by the client's exporter, read it
// back, and befriend a second rider. Usage: bun bin/api-smoke.ts [http://localhost:3000]
import { encodeFitActivity, type RideSample } from "../src/client/world/fitExport";

const base = process.argv[2] ?? "http://localhost:3000";
const origin = new URL(base).origin;
type Jar = { cookie: string };
async function call(jar: Jar, method: string, path: string, body?: unknown | FormData) {
  const headers: Record<string, string> = { Origin: origin };
  if (jar.cookie) headers.Cookie = jar.cookie;
  const init: RequestInit = { method, headers };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
  const res = await fetch(base + path, init);
  const set = res.headers.get("set-cookie");
  if (set) jar.cookie = set.split(";")[0];
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer()) } as { status: number; body: any };
}
function check(label: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok || detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) process.exitCode = 1;
}
async function signIn(email: string, name: string): Promise<Jar & { user: any }> {
  const jar: Jar = { cookie: "" };
  const start = await call(jar, "POST", "/api/v1/auth/email/start", { email });
  const verify = await call(jar, "POST", "/api/v1/auth/email/verify", { email, code: start.body.devCode, name });
  check(`sign in ${email}`, verify.status === 200 && !!jar.cookie, verify.body);
  return { ...jar, user: verify.body.user };
}

const stamp = Date.now();
const guest = await call({ cookie: "" }, "POST", "/api/v1/auth/guest", { name: "Smoke" });
check("guest token", guest.status === 200 && guest.body.token?.startsWith("g1."), guest.body);
if (guest.status !== 200) { console.log("The API is not answering: start it with `cd backend && OPENPACK_DEV=1 go run ./cmd/openpack-api`."); process.exit(1); }
const a = await signIn(`ana+${stamp}@example.com`, "Ana"), b = await signIn(`ben+${stamp}@example.com`, "Ben");
const me = await call(a, "GET", "/api/v1/me");
check("me: free plan, 60-day rides", me.status === 200 && me.body.plan.tier === "free" && me.body.plan.rideDays === 60, me.body);
const prefs = await call(a, "PUT", "/api/v1/me/preferences", { preferences: { pack: "strong", ghost: "auto" }, version: 0 });
check("preferences saved", prefs.status === 200 && prefs.body.version === 1, prefs.body);

// A 20-minute ride at 8 m/s, one sample a second, as the recorder makes it.
const t0 = stamp - 20 * 60_000, samples: RideSample[] = [];
for (let i = 0; i <= 1200; i++) samples.push({ t: t0 + i * 1000, d: i * 8, alt: 80 + Math.sin(i / 60) * 5, v: 8, p: 210, c: 88, lat: 45.25 + i * 7e-5, lon: 19.84 });
const fit = encodeFitActivity({ samples, events: [{ t: t0, kind: "start" }], totals: { distance: 9600, time: 1200, climb: 40, energy: 252, maxSpeed: 8 } });
const form = new FormData();
form.set("ride", JSON.stringify({ clientId: `smoke-${stamp}`, routeKey: "route_smoke", routeName: "Smoke loop", startedAt: t0, movingSeconds: 1200, distanceMeters: 9600, climbMeters: 40, energyKilojoules: 252, laps: 0 }));
form.set("fit", new Blob([fit]), "ride.fit");
const up = await call(a, "POST", "/api/v1/me/rides", form);
check(`real FIT upload (${fit.length} bytes)`, up.status === 200 && up.body.ride?.fitBytes === fit.length, up.body);
const list = await call(a, "GET", "/api/v1/me/rides");
check("ride listed", list.status === 200 && list.body.rides?.[0]?.clientId === `smoke-${stamp}`, list.body);
const back = await call(a, "GET", `/api/v1/me/rides/${up.body.ride?.id}/fit`);
check("FIT comes back byte for byte", back.status === 200 && back.body.length === fit.length && back.body.every((v: number, i: number) => v === fit[i]));
const add = await call(a, "POST", "/api/v1/me/friends", { friendCode: b.user.friendCode });
const accept = await call(b, "POST", `/api/v1/me/friends/${a.user.id}/accept`);
const friends = await call(a, "GET", "/api/v1/me/friends");
check("friends by code", add.body.status === "requested" && accept.status === 200 && friends.body.friends?.[0]?.name === "Ben", friends.body);
const evil = await fetch(base + "/api/v1/auth/logout", { method: "POST", headers: { Origin: "https://evil.example", Cookie: a.cookie } });
check("cross-site request refused", evil.status === 403);
// Leave nothing behind: both test accounts are deleted.
const goneA = await call(a, "DELETE", "/api/v1/me", { confirmEmail: a.user.email }), goneB = await call(b, "DELETE", "/api/v1/me", { confirmEmail: b.user.email });
check("test accounts deleted", goneA.status === 204 && goneB.status === 204);
