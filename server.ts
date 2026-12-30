// OpenPack — Bun server.
// One process serves: HTML routes, static assets, the client bundle (built on demand),
// the WebSocket game protocol, and a Poly Haven proxy.

import type { ServerWebSocket } from "bun";
import { join } from "node:path";
import { networkInterfaces } from "node:os";
import { readdirSync, statSync, watch } from "node:fs";
import { Room, PACK_ENABLED } from "@server/room";
import { PACK } from "@server/pack";
import { isCached, resolveAsset, type TextureMap } from "@server/polyhaven";
import { loadMap, mapExists, mapVersion } from "@server/mapLoader";
import { registerImportedRoute,saveRoute,sweepWorlds } from "@server/importedMaps";
import {buildCustomRoute} from "@shared/customRoute";
import type { RouteShape } from "@shared/routeTime";
import {terrainRouteResponse} from "@server/terrainRoutes";
import { allKnownAssetIds, polyAssetAllowed } from "@server/biomes";
import { decode, type C2S, encode, GROUP_NEEDS_ACCOUNT, isCustomRoute, isGroupRoom, isProtocolVersion, newRoomCode, ROOM_CODE, SEAT_KEY } from "@shared/protocol";
import { CATALOG_ROUTES } from "@shared/catalogRoutes";
import { decodedPath, jsonResponse, serveStatic, within } from "@server/staticFiles";
import { KeptWork } from "@server/keptWork";
import { catalogListings, routeWorks, statsOf, type Listed } from "@server/routeWork";
import { Pace, PlanError, isPlanProfile, planLeg, searchPlaces } from "@server/routePlanner";
/** Draw on a map: legs four a second (ten at once), place searches one a second, per rider. */
const planPace = new Pace(4, 10), placePace = new Pace(1, 3), errorPace = new Pace(0.1, 6);
// Poly Haven files not cached yet (each a download), and routes saved to disk (each a file): a few
// a minute per address; what is already cached or saved costs nothing and isn't counted.
const polyPace = new Pace(1 / 6, 20), routePace = new Pace(1 / 10, 12), terrainPace = new Pace(1 / 90, 4);
// Route shapes, kept routes' numbers and room data asked by a visitor (our own Go rooms ask from the
// private network).
const shapesPace = new Pace(1 / 5, 6), listedPace = new Pace(1 / 5, 6), envPace = new Pace(1 / 5, 6);
/** New routes a day per address (imports, drawn routes, real-world preparations; they share one
 *  storage budget that nothing frees: one address filled it in hours, refusing everyone's). */
const routeDay = new Pace(40 / 86_400, 40);
const ROUTE_DAY_FULL = "That's a lot of new routes for one day: ride the ones you have, or try again tomorrow.";
const newRoute = (address: string | undefined) => isPrivateAddress(address ?? "") || routeDay.take(address ?? "?");
/** A route that wasn't made (refused, busy, failed) gives its place for the day back. */
const noNewRoute = (address: string | undefined) => { if (!isPrivateAddress(address ?? "")) routeDay.give(address ?? "?"); };
const sockets = new SocketGate();
import { proxyApi, API_ORIGIN, clientOf, isPrivateAddress, RIDE_BODY_MAX } from "@server/apiProxy";
import { readBody } from "@server/requestBody";
import { crawlerHtml, isCrawler } from "@server/crawlerHome";
import { umamiWebsite, withAnalytics } from "@server/analyticsTag";
import { clientErrorLine, parseClientError } from "@server/clientErrors";
import { ROOMS_MODE, forward, openBridge, openPipe, pipeSend, roomEnvironment, sessionFrom, type Bridge, type Pipe } from "@server/roomBridge";
import { MessageBudget, SocketGate, WS_DROPS_BEFORE_CLOSE, WS_MAX_PAYLOAD, sameOrigin } from "@server/wsGuard";
import { noNodeCryptoForSjcl } from "@server/clientBuild";

/** A rider's id in the rooms: 10 random characters (50 bits; a UUID's 36 were a third of every
 *  snapshot entry, which names each rider 20 times a second). */
function riderId(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789", bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, b => alphabet[b & 31]).join("");
}

/** The most people one of this server's own rooms takes (as the backend's OPENPACK_ROOM_MAX_PEOPLE). */
const FALLBACK_ROOM_MAX_PEOPLE = ((v: number) => Number.isInteger(v) && v >= 0 ? v : 100)(Number(process.env.OPENPACK_ROOM_MAX_PEOPLE ?? 100));

const ROOT = process.cwd();
const PORT = Number(process.env.PORT ?? 3000);
/** openpack.bike counts visits only when given its Umami website id (analyticsTag.ts). */
const UMAMI_WEBSITE = umamiWebsite(process.env.OPENPACK_UMAMI_WEBSITE_ID);

// Load rooms by map name so clients using ?map=... get matching server
// physics/track length. A single global room made procedural-map teleports
// wrap against the default route length.
const ACTIVE_MAP = process.env.MAP ?? "loop1";

const rooms = new Map<string, Promise<Room>>();
const liveRooms = new Set<Room>();
/** A room nobody has ridden in for this long stops its 20 Hz tick and frees its route (ms). */
const EMPTY_ROOM_MS = 60_000;

/** Each imported or custom route opens its own room; without this every one ever ridden kept
 *  ticking and holding its route data for the life of the server. */
function retireWhenEmpty(room: Room) {
  setTimeout(() => {
    if (room.humans()) return;
    for (const [name, pending] of rooms) pending.then(r => { if (r === room && !room.humans()) { room.stop(); liveRooms.delete(room); if (rooms.get(name) === pending) rooms.delete(name); } }).catch(() => {});
  }, EMPTY_ROOM_MS);
}

/** A route name as rooms accept it; anything else rides the default route. */
const roomMapName = (mapName: string) => /^[a-z0-9_-]+$/i.test(mapName) ? mapName : ACTIVE_MAP;

/** A route's room, or a private one (a ride-together link's code) on the same route. */
async function getRoom(mapName: string, code?: string): Promise<Room> {
  const safeName = roomMapName(mapName), key = code && ROOM_CODE.test(code) ? `${safeName}~${code}` : safeName;
  const cached = rooms.get(key);
  if (cached) return cached;
  const pending=loadMap(safeName).then(mapData=>{const room=new Room(mapData);room.privateRoom=key.includes("~");room.onCrash=()=>{liveRooms.delete(room);if(rooms.get(key)===pending)rooms.delete(key);};room.start();liveRooms.add(room);return room;}).catch(error=>{rooms.delete(key);throw error;});
  rooms.set(key,pending);
  return pending;
}

await getRoom(ACTIVE_MAP);

/** Room data per route, kept ten minutes (a route's curve doesn't change while it is ridden), the
 *  64 last asked (each is up to a megabyte; every route ever ridden, every rider's own, would stay).
 *  A visitor's new ones are paced between all of them (`paced`); our rooms' asks are not. */
type RoomEnv = ReturnType<typeof roomEnvironment> & { catalog?: { climb: number } };
const roomEnvironments = new KeptWork<{ at: number; env: Promise<RoomEnv> }>(64, new Pace(1, 20));
async function roomEnvironmentFor(name: string, paced: boolean): Promise<RoomEnv | undefined> {
  const kept = await roomEnvironments.get(name, k => Date.now() - k.at < 600_000, () => {
    // A catalog route says so, with its climbing as listed: its badge, ridden whole (game/routes.go).
    const env = loadMap(name).then(m => ({ ...roomEnvironment(m), ...(CATALOG_ROUTES.some(r => r.id === name) ? { catalog: { climb: statsOf(m).climb } } : {}) }));
    env.catch(() => roomEnvironments.forget(name));
    return { at: Date.now(), env };
  }, paced);
  return kept?.env;
}

// Background pre-fetch every PH asset across all known biomes, in parallel.
// Idempotent — already-cached files are skipped instantly. We don't await it
// so the server starts serving immediately; missing assets get downloaded
// on-demand the first time a client requests them.
preloadAllAssets();

// Worlds no route uses any more, swept a minute after start and then daily (importedMaps.ts).
const sweep = () => void sweepWorlds().then(n => { if (n) console.log(`[route] swept ${(n / 2 ** 20).toFixed(1)} MB of worlds no route uses`); }, () => {});
setTimeout(sweep, 60_000);
setInterval(sweep, 86_400_000);

async function preloadAllAssets() {
  if (process.env.PH_PRELOAD === "0") return;
  const ids = allKnownAssetIds();
  // For textures we want diffuse + normal so the client gets PBR.
  const tasks: Promise<unknown>[] = [];
  for (const item of ids) {
    if (item.kind === "texture") {
      const maps: TextureMap[] = ["diffuse", "nor_gl"];
      for (const m of maps) {
        tasks.push(
          resolveAsset(item.id, "texture", "1k", m).catch((err) => {
            console.warn(`[ph] preload ${item.id}:${m} failed:`, (err as Error).message);
          })
        );
      }
    } else {
      tasks.push(
        resolveAsset(item.id, item.kind, "1k").catch((err) => {
          console.warn(`[ph] preload ${item.id}:${item.kind} failed:`, (err as Error).message);
        })
      );
    }
  }
  console.log(`[ph] background preload: ${tasks.length} assets queued...`);
  const t0 = Date.now();
  await Promise.allSettled(tasks);
  console.log(`[ph] preload done in ${(Date.now() - t0) / 1000}s`);
}

let buildPromise: Promise<void> | null = null;
/** The client's sources, and when the build running or last run began (ms). */
const CLIENT_SOURCES = ["./src/client", "./src/shared", "./src/terrain"];
let builtFrom = 0;
/** A source changed since that build began? The file watcher below can stop firing (macOS, after
 *  hot reloads) and a stale bundle then passes every test of a change that isn't in it: so each
 *  page's bundle request checks too. Changed time as well as modified: a copy that keeps a file's
 *  old modified time (rsync -a) still changes it. About 370 files: a few ms, on page loads only. */
function sourcesChanged(): boolean {
  for (const dir of CLIENT_SOURCES) {
    for (const file of readdirSync(dir, { recursive: true }) as string[]) {
      try { const s = statSync(join(dir, file)); if (Math.max(s.mtimeMs, s.ctimeMs) > builtFrom) return true; } catch { /* removed meanwhile */ }
    }
  }
  return false;
}

// Build the client bundle once on startup; rebuild on-demand if missing.
// In dev this is hot-reloaded by `bun --hot`, but the bundle still needs (re)building
// when source files change — we do a single eager build at boot for simplicity.
/** Bun's resolver remembers a missing file for the life of the process: an import saved a moment
 *  before its new file kept failing ("Could not resolve") after the file arrived, and the server
 *  served HTTP 500 until restarted. After such a failure every build runs in a fresh process. */
let freshProcessBuilds = false;
async function buildClient() {
  builtFrom = Date.now();
  // Two entry points: the React/R3F app and the terrain Web Worker.
  // The worker is bundled separately so the main thread fetches a clean
  // module that can `import { TerrainGen } from "@terrain"` without
  // dragging in three.js/React.
  const options = {
    entrypoints: [
      "./src/client/main.tsx",
      "./src/client/terrainWorker.ts",
      // The phone page: a few KB, none of the game.
      "./src/client/remote.ts",
    ],
    outdir: "./public/dist",
    target: "browser" as const,
    sourcemap: "external" as const,
    // Minified, with React's production build: the dev build (5.8 MB, React's development checks on
    // every render) was what every ride ran. OPENPACK_REACT_DEV=1 keeps React's dev warnings,
    // OPENPACK_MINIFY=0 readable names (CPU profiles).
    minify: process.env.OPENPACK_MINIFY !== "0",
    // The debug tools (debugTools.ts): built in on a development server only, never on production.
    define: { ...(process.env.OPENPACK_REACT_DEV ? {} : { "process.env.NODE_ENV": JSON.stringify("production") }), "process.env.OPENPACK_DEBUG": JSON.stringify(process.env.NODE_ENV === "production" ? "" : "1") } as Record<string, string>,
    splitting: false,
  };
  // Never rejects: a failed build leaves the last good bundle, and the next change or page load
  // builds again (Bun.build throws on errors; a rejected build promise failed every request).
  if (!freshProcessBuilds) {
    try {
      const result = await Bun.build({ ...options, plugins: [noNodeCryptoForSjcl] });
      if (result.success) { console.log(`[build] client bundle ready (${result.outputs.length} files)`); return; }
    } catch { /* built again below, in a fresh process, which reports the errors */ }
    freshProcessBuilds = true;
  }
  const child = Bun.spawn([process.execPath, "-e", "try{const{noNodeCryptoForSjcl}=await import(process.env.OPENPACK_BUILD_PLUGIN);await Bun.build({...JSON.parse(process.env.OPENPACK_BUILD),plugins:[noNodeCryptoForSjcl]})}catch(e){console.error(e);process.exit(1)}"],
    { env: { ...process.env, OPENPACK_BUILD: JSON.stringify(options), OPENPACK_BUILD_PLUGIN: join(ROOT, "src/server/clientBuild.ts") }, stdout: "ignore", stderr: "pipe" });
  const [code, errors] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (code === 0) console.log("[build] client bundle ready (fresh process)");
  else { console.error(`[build] FAILED\n${errors}`); builtFrom = 0; }
}
buildPromise = buildClient();

// In dev, rebuild the client bundle whenever a client/shared file changes.
// `bun --hot` reloads server.ts; this watcher handles everything else.
if (process.env.NODE_ENV !== "production") {
  let pending: ReturnType<typeof setTimeout> | null = null;
  const trigger = () => {
    if (pending) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      console.log("[build] client change detected, rebuilding...");
      buildPromise = buildClient();
    }, 80);
  };
  for (const dir of CLIENT_SOURCES) {
    watch(dir, { recursive: true }, () => trigger());
  }
  console.log("[build] watching src/client + src/shared for changes");
}

/** Routes' listed numbers and shapes, kept per copy of a route (routeWork.ts). */
const routeWork = routeWorks({ load: loadMap, exists: mapExists, version: mapVersion });
async function shapeOf(name: string): Promise<RouteShape | undefined> { return (await routeWork(name))?.shape; }

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}

interface ClientData {
  id: string;
  /** Where the socket is from (the rider's address behind the proxy), and its message budget. */
  address: string;
  budget: MessageBudget;
  /** The rider's session cookie (signed in), passed to the backend's rooms. */
  session?: string;
  /** Riding in the backend's rooms (backend/internal/game); `joining` while connecting to them. */
  bridge?: Bridge;
  joining?: boolean;
  /** A phone-link socket (second screen): passed through to the backend's relay. */
  remote?: boolean;
  pipe?: Pipe;
  room?: Room;
  // Filled in after the `hello` handshake. Optional because of the upgrade timing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rider?: any;
}

/** The largest request: a ride's upload to the API (its FIT up to a paid plan's 8 MiB, its stream's
 *  8 MiB, its summary): at 3 MiB a ride over about 20 hours never reached the account, the API's
 *  own limits allowing 48. The API holds its limits; this server's own bodies keep theirs. */
const MAX_BODY = RIDE_BODY_MAX, ROUTE_BODY_MAX = 4 * 1024 * 1024;
const ROUTE_TOO_LARGE = "This route is too large to send (over 4 MB).";
/** A route's JSON read to ROUTE_BODY_MAX (chunks counted): the route, or null when it is larger. */
const routeBody = async (req: Request) => { const bytes = await readBody(req, ROUTE_BODY_MAX); return bytes && new Request(req.url, { method: req.method, headers: req.headers, body: bytes, signal: req.signal }); };

const server = Bun.serve<ClientData, never>({
  port: PORT,
  maxRequestBodySize: MAX_BODY,
  // A route's first load after a start upgrades its saved world once (street widths, layout,
  // piers, places of worship: each reads the cached tiles), which can outlast Bun's 10 s default.
  idleTimeout: 120,
  development: process.env.NODE_ENV !== "production",

  async fetch(req, srv) {
    const url = new URL(req.url);
    // The account API, and Google's return from "Sign in with Google" (the redirect URI its client lists).
    // Who is asking: behind our reverse proxy (production), the rider its headers name.
    const client = clientOf(req, srv.requestIP(req)?.address);
    if (url.pathname.startsWith("/api/v1/") || url.pathname === "/google/redirect") return proxyApi(req, url, client.address, API_ORIGIN, client.proto);
    // A path that names no file (a broken %-escape, a NUL): said so, not thrown as a 500.
    if (decodedPath(url.pathname) === null) return new Response("Bad request", { status: 400 });
    // An error in a rider's browser, to the log (clientErrors.ts): small, a few a minute, nothing about them.
    if (url.pathname === "/api/client-errors" && req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > 4096 || !errorPace.take(client.address ?? "?")) return new Response(null, { status: 429 });
      const body = new TextDecoder().decode(await readBody(req, 4096).catch(() => null) ?? new Uint8Array(0));
      const report = body.length <= 4096 ? parseClientError((() => { try { return JSON.parse(body); } catch { return null; } })()) : null;
      if (report) console.log(clientErrorLine(report));
      return new Response(null, { status: report ? 204 : 400 });
    }
    if(url.pathname==="/api/routes/terrain" || url.pathname.startsWith("/api/terrain/") || url.pathname.startsWith("/api/world/")){
      // Preparing a real-world route's terrain is the heaviest thing asked of this server: a few an hour per address.
      if(url.pathname==="/api/routes/terrain"&&req.method==="POST"&&!terrainPace.take(client.address??"?"))return Response.json({ok:false,error:"Slow down a little: a few real-world routes an hour."},{status:429});
      const making=url.pathname==="/api/routes/terrain"&&req.method==="POST",asked=making?await routeBody(req):req;
      if(!asked)return Response.json({ok:false,error:ROUTE_TOO_LARGE},{status:413});
      if(making&&!newRoute(client.address))return Response.json({ok:false,error:ROUTE_DAY_FULL},{status:429});
      const response=await terrainRouteResponse(asked,making?()=>noNewRoute(client.address):undefined);if(response)return response;
    }

    // The phone link (second screen): both the ride's tab and the phone connect here.
    if (url.pathname === "/ws/remote" || url.pathname === "/ws") {
      if (!sameOrigin(req.headers.get("origin"), url.host)) return new Response("Not from this site.", { status: 403 });
      // One address holds a few sockets and opens them at a pace (wsGuard.ts).
      const address = client.address ?? "?";
      if (!sockets.admit(address)) return new Response("Too many connections from your address.", { status: 429 });
      const data: ClientData = url.pathname === "/ws" ? { id: riderId(), address, budget: new MessageBudget(), session: sessionFrom(req) } : { id: crypto.randomUUID(), address, budget: new MessageBudget(), remote: true };
      if (srv.upgrade(req, { data })) return undefined;
      sockets.release(address);
      return new Response("WebSocket upgrade failed", { status: 500 });
    }

    // HTML shell — same SPA bundle handles every client route via React
    // Router. List the routes we *expect* the client to handle so the
    // server returns the same index.html for any of them. (We don't do a
    // catch-all because asset/API paths below need their own handlers.)
    if (
      url.pathname === "/" ||
      url.pathname === "/index.html" ||
      url.pathname === "/play" ||
      url.pathname === "/play/" ||
      url.pathname === "/routes" ||
      url.pathname === "/routes/" ||
      url.pathname === "/rides" ||
      url.pathname === "/rides/" ||
      url.pathname === "/profile" ||
      url.pathname.startsWith("/profile/") ||
      url.pathname === "/terrain" ||
      url.pathname === "/terrain/" ||
      url.pathname === "/animation-lab" ||
      url.pathname === "/animation-lab/"
    ) {
      // Crawlers and Google's checks get the home page without the game (crawlerHome.ts).
      if (url.pathname === "/" && isCrawler(req.headers.get("user-agent")))
        return new Response(req.method === "HEAD" ? null : crawlerHtml(await Bun.file(join(ROOT, "public/index.html")).text()), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Vary": "User-Agent" } });
      if (UMAMI_WEBSITE)
        return new Response(req.method === "HEAD" ? null : withAnalytics(await Bun.file(join(ROOT, "public/index.html")).text(), UMAMI_WEBSITE), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
      return serveStatic(req, join(ROOT, "public/index.html"), { contentType: "text/html; charset=utf-8" });
    }

    // Where a phone reaches this server. A ride opened as localhost can't put "localhost" in the
    // QR, so on a dev machine it's this computer's Wi-Fi address; elsewhere the page's own.
    if (url.pathname === "/api/remote/origin") {
      const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
      const lan = loopback && process.env.NODE_ENV !== "production"
        ? Object.values(networkInterfaces()).flat().find(a => a && a.family === "IPv4" && !a.internal)?.address : undefined;
      return Response.json({ origin: lan ? `${url.protocol}//${lan}:${srv.port}` : null });
    }
    // The phone page (second screen): its own small page, not the game's.
    if (url.pathname === "/remote") return serveStatic(req, join(ROOT, "public/remote.html"), { contentType: "text/html; charset=utf-8" });
    // The privacy policy and terms: plain pages (Google's sign-in consent screen links to them).
    if (url.pathname === "/privacy" || url.pathname === "/terms") return serveStatic(req, join(ROOT, `public${url.pathname}.html`), { contentType: "text/html; charset=utf-8" });

    // Client JS bundle
    if (url.pathname.startsWith("/dist/")) {
      if (buildPromise) await buildPromise;
      if (process.env.NODE_ENV !== "production" && url.pathname === "/dist/main.js" && sourcesChanged()) {
        console.log("[build] sources newer than the bundle, rebuilding before serving it...");
        await (buildPromise = buildClient());
      }
      // Revalidated on every load (a rebuild changes the validator); unchanged, the answer is a 304.
      const path = within(join(ROOT, "public/dist"), url.pathname.slice("/dist/".length));
      return serveStatic(req, path, { contentType: url.pathname.endsWith(".map") ? "application/json" : "application/javascript; charset=utf-8" });
    }

    // The rider and bike. The public source comes without them: then the stand-in (bin/stand-in-rider.ts),
    // not kept by the browser for good, so the model shows once it is there.
    if (url.pathname.startsWith("/cyclist/")) {
      const file = decodeURIComponent(url.pathname.slice("/cyclist/".length)), path = within(join(ROOT, "cyclist"), file);
      if (path && !(await Bun.file(path).exists())) return serveStatic(req, within(join(ROOT, "cyclist/stand-in"), file));
      return serveStatic(req, path, { immutable: url.searchParams.has("rev") });
    }

    // Cached Poly Haven assets
    if (url.pathname.startsWith("/assets/polyhaven/")) {
      const path = within(join(ROOT, "assets/polyhaven"), decodeURIComponent(url.pathname.slice("/assets/polyhaven/".length)));
      return serveStatic(req, path);
    }

    // Draw on a map (routePlanner.ts): the road between two clicked points, and places to start from;
    // each rider at their own pace, so the public router and search see a polite client.
    if(url.pathname==="/api/routes/plan"){
      if(!planPace.take(client.address??"?"))return Response.json({ok:false,error:"Slow down a little: the planner takes a few points a second."},{status:429});
      const profile=url.searchParams.get("profile"),point=(v:string|null)=>(v??"").split(",").map(Number) as [number,number];
      if(!isPlanProfile(profile))return Response.json({ok:false,error:"Choose road or gravel."},{status:400});
      try{return Response.json({ok:true,leg:await planLeg(point(url.searchParams.get("from")),point(url.searchParams.get("to")),profile,fetch,client.address??"?")});}
      catch(error){return Response.json({ok:false,error:(error as Error).message},{status:error instanceof PlanError&&error.retry?502:400});}
    }
    if(url.pathname==="/api/places"){
      if(!placePace.take(client.address??"?"))return Response.json({ok:false,error:"Slow down a little."},{status:429});
      const near=url.searchParams.get("near")?.split(",").map(Number);
      try{return Response.json({ok:true,places:await searchPlaces(url.searchParams.get("q")??"",near?.length===2?[near[0],near[1]]:undefined)});}
      catch(error){return Response.json({ok:false,error:(error as Error).message},{status:502});}
    }
    // MapLibre for the map in Draw on a map, from its package: only that tab loads it.
    if(url.pathname.startsWith("/vendor/maplibre-gl/")){
      const file=url.pathname.slice("/vendor/maplibre-gl/".length);
      if(!/^maplibre-gl(-shared|-worker)?\.(mjs|css)$/.test(file))return new Response("Not found",{status:404});
      return serveStatic(req,join(ROOT,"node_modules/maplibre-gl/dist",file),{contentType:file.endsWith(".css")?"text/css; charset=utf-8":"text/javascript; charset=utf-8"});
    }
    if(url.pathname==="/api/routes/custom" && req.method==="POST"){
      const asked=await routeBody(req);
      if(!asked)return Response.json({ok:false,error:ROUTE_TOO_LARGE},{status:413});
      if(!routePace.take(client.address??"?"))return Response.json({ok:false,error:"Slow down a little: a few routes a minute."},{status:429});
      if(!newRoute(client.address))return Response.json({ok:false,error:ROUTE_DAY_FULL},{status:429});
      try{return Response.json({ok:true,map:await saveRoute(buildCustomRoute(await asked.json()))});}
      catch(error){noNewRoute(client.address);return Response.json({ok:false,error:(error as Error).message},{status:400});}
    }
    if(url.pathname==="/api/routes" && req.method==="POST") {
      const asked=await routeBody(req);
      if(!asked)return Response.json({ok:false,error:ROUTE_TOO_LARGE},{status:413});
      if(!routePace.take(client.address??"?"))return Response.json({ok:false,error:"Slow down a little: a few routes a minute."},{status:429});
      if(!newRoute(client.address))return Response.json({ok:false,error:ROUTE_DAY_FULL},{status:429});
      try {return Response.json({ok:true,map:await registerImportedRoute(await asked.json())});}
      catch(error){noNewRoute(client.address);return Response.json({ok:false,error:(error as Error).message},{status:400});}
    }
    // A route's room data for the backend's rooms: the same grade and headwind samples this server's
    // rooms compute. Public: every client downloads the whole route anyway.
    if (url.pathname === "/api/rooms/env") {
      const name = url.searchParams.get("map") ?? "";
      if (!/^[a-z0-9_-]+$/i.test(name)) return Response.json({ error: "bad route name" }, { status: 400 });
      if (!mapExists(name)) return Response.json({ error: `Route '${name}' was not found.` }, { status: 404 });
      const ours = isPrivateAddress(client.address ?? "");
      if (!ours && !envPace.take(client.address ?? "?")) return Response.json({ error: "Slow down a little." }, { status: 429 });
      try {
        const env = await roomEnvironmentFor(name, !ours);
        return env ? Response.json(env, { headers: { "Cache-Control": "no-store" } }) : Response.json({ error: "Busy: try again in a moment." }, { status: 503 });
      }
      catch (error) { return Response.json({ error: (error as Error).message }, { status: 404 }); }
    }
    // Live status for the landing page: who is riding right now, and the pack size.
    if (url.pathname === "/api/status") {
      let riding = 0, active = 0;
      for (const room of liveRooms) { const n = room.humans(); riding += n; if (n) active++; }
      if (ROOMS_MODE === "go") {
        try {
          const res = await fetch(API_ORIGIN + "/api/v1/lobbies", { signal: AbortSignal.timeout(400) });
          // Everyone on the road (`people`: private rooms too), not only the open rooms' riders.
          if (res.ok) { const body = await res.json() as { riding: number; people?: number; lobbies: unknown[] }; riding += body.people ?? body.riding; active += body.lobbies.length; }
        } catch { /* the backend is down: only this server's rooms count */ }
      }
      return Response.json({ ok: true, riding, rooms: active, pack: PACK_ENABLED ? PACK.length : 0 }, { headers: { "Cache-Control": "no-store" } });
    }
    // Track / map data: the engine fetches this at boot and builds the world.
    // Same data the server's physics is using — no drift between sides.
    if (url.pathname === "/api/track") {
      return Response.json({ ok: true, map: await loadMap(ACTIVE_MAP) });
    }
    // List available maps — used by the Landing page map picker.
    // Returns just enough meta to render a card (name, description,
    // world, biome, weather, length, segment count).
    // Elevation shapes for "ride for N minutes" (the catalog's and your own routes'): fetched
    // when a rider picks a time, not with every catalog load.
    if (url.pathname === "/api/routes/shapes") {
      if (!isPrivateAddress(client.address ?? "") && !shapesPace.take(client.address ?? "?")) return Response.json({ ok: false, error: "Slow down a little." }, { status: 429 });
      const names = [...new Set((url.searchParams.get("names") ?? "").split(",").filter(n => /^[A-Za-z0-9_-]{1,80}$/.test(n)))].slice(0, 80);
      // Routes this server doesn't have are named (`gone`); one left out otherwise was busy work.
      const shapes: Record<string, RouteShape> = {}, gone = names.filter(name => !mapExists(name));
      await Promise.all(names.filter(name => !gone.includes(name)).map(async name => {
        try { const shape = await shapeOf(name); if (shape) shapes[name] = shape; } catch { /* failed to load: left out */ }
      }));
      return jsonResponse(req, { ok: true, shapes, gone });
    }
    // A rider's kept routes' numbers as this server's copies have them now (savedRoutes.ts): one at
    // a time, as a route prepared again for new street data takes a while.
    if (url.pathname === "/api/routes/listed") {
      if (!isPrivateAddress(client.address ?? "") && !listedPace.take(client.address ?? "?")) return Response.json({ ok: false, error: "Slow down a little." }, { status: 429 });
      const names = [...new Set((url.searchParams.get("names") ?? "").split(",").filter(n => /^route_[a-f0-9]{32}$/.test(n)))].slice(0, 24);
      const routes: Record<string, Listed> = {};
      for (const name of names) {
        try { const kept = await routeWork(name); if (kept) routes[name] = kept.listed; } catch { /* gone from this server: left out */ }
      }
      return jsonResponse(req, { ok: true, routes });
    }
    if (url.pathname === "/api/maps") {
      try {
        const list = await catalogListings(loadMap);
        return Response.json({ ok: true, maps: list });
      } catch (err) {
        return Response.json(
          { ok: false, error: (err as Error).message },
          { status: 500 }
        );
      }
    }
    // Switch maps at runtime: /api/maps/:name returns one map's data.
    if (url.pathname.startsWith("/api/maps/")) {
      const name = decodeURIComponent(url.pathname.replace("/api/maps/", ""));
      try {
        const m = await loadMap(name);
        return jsonResponse(req, { ok: true, map: m });
      } catch (err) {
        return Response.json(
          { ok: false, error: (err as Error).message },
          { status: 400 }
        );
      }
    }

    // Poly Haven proxy/resolver. Examples:
    //   /api/poly/aerial_asphalt_01?kind=texture&res=1k&map=diffuse
    //   /api/poly/aerial_asphalt_01?kind=texture&res=1k&map=nor_gl
    //   /api/poly/kloofendal_43d_clear_puresky?kind=hdri&res=1k
    if (url.pathname.startsWith("/api/poly/")) {
      const id = decodeURIComponent(url.pathname.replace("/api/poly/", ""));
      const kind = (url.searchParams.get("kind") ?? "texture") as
        | "hdri"
        | "texture"
        | "model";
      const res = url.searchParams.get("res") ?? "1k";
      const mapSlot = (url.searchParams.get("map") ?? "diffuse") as TextureMap;
      if (!polyAssetAllowed(id, kind, res, mapSlot)) return Response.json({ ok: false, error: "Not one of the game's assets." }, { status: 404 });
      if (!isCached(id, kind, res, mapSlot) && !polyPace.take(client.address ?? "?")) return Response.json({ ok: false, error: "Slow down a little." }, { status: 429 });
      try {
        const asset = await resolveAsset(id, kind, res, mapSlot);
        return Response.json({ ok: true, ...asset });
      } catch (err) {
        return Response.json(
          { ok: false, error: (err as Error).message },
          { status: 502 }
        );
      }
    }

    // Static fallback in /public
    const staticPath = within(join(ROOT, "public"), decodeURIComponent(url.pathname));
    if (staticPath && await Bun.file(staticPath).exists()) {
      return serveStatic(req, staticPath, { immutable: url.searchParams.has("rev") });
    }

    return notFound();
  },

  websocket: {
    idleTimeout: 60,
    // Off: frames are small (inputs ~100 bytes, snapshots binary), and deflating every one costs
    // both ends time for nothing.
    perMessageDeflate: false,
    maxPayloadLength: WS_MAX_PAYLOAD,

    open(ws) {
      // (Not logged: a line a socket, twice, filled the logs' rotation in hours with a crowd.)
      if (ws.data.remote) ws.data.pipe = openPipe(ws);
    },

    async message(ws, raw) {
      // A flood is dropped past the socket's budget, and a socket that keeps on is closed.
      if (!ws.data.budget.take()) {
        if (ws.data.budget.drops === WS_DROPS_BEFORE_CLOSE) { console.warn(`[ws] ${ws.data.id}: closed, too many messages`); ws.close(1008, "Too many messages"); }
        return;
      }
      // Whatever a client sends, it can't take the server down: a message that throws is dropped.
      try { await onMessage(ws, raw); }
      catch (error) { console.warn(`[ws] ${ws.data.id}: dropped a message (${(error as Error).message})`); }
    },

    close(ws) {
      onClose(ws);
    },
  },
});

async function onMessage(ws: ServerWebSocket<ClientData>, raw: string | Buffer) {
  if (ws.data.pipe) { pipeSend(ws.data.pipe, String(raw)); return; }
  // A rider's input, twenty a second, goes on to the backend's room as it came (the room reads and
  // checks it): no parsing on the way, the hop riders feel.
  if (ws.data.bridge && typeof raw === "string" && raw.startsWith('{"t":"input"')) {
    if (ws.data.bridge.upstream.readyState === WebSocket.OPEN) ws.data.bridge.upstream.send(raw);
    return;
  }
  let msg: C2S;
  try {
    msg = decode<C2S>(raw as string);
  } catch {
    ws.send(encode({ t: "err", msg: "bad json" }));
    return;
  }
  // A message is an object naming its kind; anything else (null, a number, a list) is not one.
  if (!msg || typeof msg !== "object" || typeof (msg as { t?: unknown }).t !== "string") { ws.send(encode({ t: "err", msg: "bad message" })); return; }

  if (msg.t === "hello") {
    if (!isProtocolVersion(msg.v)) {
      ws.send(encode({ t: "err", msg: "protocol mismatch" }));
      ws.close();
      return;
    }
    if(ws.data.room || ws.data.bridge || ws.data.joining)return;
    if (ROOMS_MODE === "go") {
      ws.data.joining = true;
      const bridge = await openBridge(ws, msg, roomMapName(msg.map ?? ACTIVE_MAP));
      ws.data.joining = false;
      if (bridge) {
        if (ws.readyState !== 1) { bridge.upstream.close(); return; }
        ws.data.bridge = bridge;
        return;
      }
      console.warn(`[ws] backend rooms unreachable; ${ws.data.id} rides this server's room`);
    }
    let room:Room;
    // Your own route is private: without an invite's code it gets a room of its own.
    const map = msg.map ?? ACTIVE_MAP;
    // A group ride is for riders with an account (hub.go says it the same): a guest is told why.
    if (isGroupRoom(msg.room) && !ws.data.session) { ws.send(encode({ t: "err", code: "account", msg: GROUP_NEEDS_ACCOUNT })); ws.close(); return; }
    ws.data.joining = true;
    try {room=await getRoom(map, msg.room ?? (isCustomRoute(map) ? newRoomCode() : undefined));}
    catch(error){ws.send(encode({t:"err",msg:(error as Error).message}));ws.close();return;}
    finally{ws.data.joining = false;}
    // Gone (or placed) while the room loaded: a room made for nobody doesn't keep running.
    if(ws.readyState!==1 || ws.data.room){if(!room.humans())retireWhenEmpty(room);return;}
    // This server's rooms stand in for the backend's: they take as many people as one of its rooms.
    // (0: no limit, as the backend's. No shards here: past it, the next rider is turned away.)
    const seat = typeof msg.seat === "string" && SEAT_KEY.test(msg.seat) ? msg.seat : undefined;
    if(FALLBACK_ROOM_MAX_PEOPLE>0&&room.humans()>=FALLBACK_ROOM_MAX_PEOPLE&&!(seat&&room.seated(seat))){ws.send(encode({t:"err",code:"roomFull",msg:`This ride is full (${FALLBACK_ROOM_MAX_PEOPLE} riders).`}));ws.close();return;}
    // A private room with someone else riding in it is a group ride too: a guest rides one alone
    // (after the room-full check, as the backend's Join).
    if(msg.room&&!ws.data.session&&!room.guestMayJoin(seat)){ws.send(encode({t:"err",code:"account",msg:GROUP_NEEDS_ACCOUNT}));ws.close();return;}
    ws.data.room = room;
    const rider = room.add(ws, msg.name, msg.appearance, msg.bikeAppearance, msg.at, msg.pack, msg.weightKg, msg.pacerWkg, msg.ftp, seat);
    // A v2 client takes its snapshots in binary (from the next tick: nothing was sent yet).
    rider.binary = msg.v === 2;
    // Send roster of existing peers.
    for (const peer of room.rosterFor(rider.id)) {
      ws.send(encode({ t: "join", rider: peer }));
    }
    return;
  }

  if (ws.data.bridge) { forward(ws.data.bridge, raw as string, msg); return; }
  const rider = ws.data.rider;
  // Not yet helloed, or taken over by a newer connection (the same seat).
  if (!rider || rider.ws !== ws) return;
  ws.data.room?.handle(rider, msg);
}

function onClose(ws: ServerWebSocket<ClientData>) {
  sockets.release(ws.data.address);
  if (ws.data.pipe) { ws.data.pipe.upstream.close(); return; }
  ws.data.bridge?.upstream.close();
  const room = ws.data.room;
  room?.remove(ws.data.rider?.id ?? ws.data.id, ws);
  if (room && !room.humans()) retireWhenEmpty(room);
}

console.log(`OpenPack server: http://localhost:${server.port}`);
