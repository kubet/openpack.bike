// All routes, on their own page: search, the time you have and the terrain you want, your routes
// (rename, remove) and the open road with who is riding each now. Ride ▸ starts one.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { distance as toDistance, distanceUnit, fmtClimb, useUnits } from "../units";
import { TopBar } from "../ui/TopBar";
import { CustomRouteDialog } from "../ui/CustomRouteDialog";
import { routeTitle } from "../world/routeList";
import { forgetRoute, renameRoute } from "../world/savedRoutes";
import { routeLine, useRouteCatalog, type Listed } from "../world/catalog";
import { routeBadges } from "../routeBadges";
import { useAccount } from "../account";
import { fitLabel, minutesLabel, RIDE_FOR_MINUTES, useRouteFinder, type TerrainPick } from "../world/routeFinder";

const hours = (m: number) => m < 60 ? `${m} min` : m === 60 ? "1 hour" : `${m / 60} hours`;

export function RoutesPage() {
  const nav = useNavigate(), units = useUnits(s => s.units);
  const catalog = useRouteCatalog(), { live, ridden } = catalog;
  const [query, setQuery] = useState(""), [editing, setEditing] = useState<string | null>(null), [draft, setDraft] = useState("");
  const [routeDialog, setRouteDialog] = useState(false);
  // The catalog routes ridden whole (routeBadges.ts), read again once the account answers.
  const accountStatus = useAccount(s => s.status), badges = useMemo(() => routeBadges(), [accountStatus]), badged = catalog.open.filter(r => badges[r.name]).length;
  const all = useMemo(() => [...catalog.yours, ...catalog.open], [catalog.yours, catalog.open]);
  const finder = useRouteFinder(all), finding = finder.minutes > 0 || finder.terrain !== "any";
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => finder.shown.filter(r => !q || routeTitle(r, units).toLowerCase().includes(q) || (r.world ?? r.biome).replace("_", " ").includes(q)), [finder.shown, q, units]);
  const mine = shown.filter(r => "saved" in r), road = shown.filter(r => !("saved" in r));

  function ride(name: string) {
    try { localStorage.setItem("openpack:map", name); } catch { /* the pick is only a convenience */ }
    nav(`/play?map=${encodeURIComponent(name)}`);
  }

  const row = (r: Listed) => {
    const title = routeTitle(r, units), n = live.byMap[r.name] ?? 0, fit = finding ? finder.fits.get(r.name) : undefined, own = "saved" in r;
    return <li key={r.name} className="routes-row">
      {editing === r.name
        ? <form className="routes-rename" onSubmit={e => { e.preventDefault(); renameRoute(r.name, draft); setEditing(null); }}>
            <input aria-label={`New name for ${title}`} autoFocus maxLength={80} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setEditing(null); }} />
            <button type="submit" className="setup-text-button">Save</button>
            <button type="button" className="setup-text-button" onClick={() => setEditing(null)}>Cancel</button>
          </form>
        : <button type="button" className="routes-pick" onClick={() => ride(r.name)} aria-label={`Ride ${title}`}>
            <strong>{title}{!own && badges[r.name] && <i className="routes-badge" title="Route badge: ridden whole"> ✓</i>}</strong>
            <small>
              {fit && <b className="routes-fit" data-off={fit.off > .25}>{finder.minutes ? fitLabel(fit) : `${minutesLabel(fit.lapMinutes)}${fit.closed ? " a lap" : ""}`} · ↑ {fmtClimb(finder.minutes ? fit.climb : fit.lapClimb, units)} · </b>}
              {/* (A time to ride for shows that ride's climbing first.) */}
              {routeLine(r, ridden.get(r.name) ?? 0, fit ? undefined : units)}
              {n > 0 && <i> · {n} riding now</i>}
            </small>
          </button>}
      <span className="routes-dist op-mono">{toDistance(r.length, units).toFixed(1)}<i>{distanceUnit(units)}</i></span>
      {own && editing !== r.name && <span className="routes-own">
        <button type="button" className="setup-text-button" aria-label={`Rename ${title}`} onClick={() => { setEditing(r.name); setDraft(title); }}>Rename</button>
        <button type="button" className="setup-text-button" aria-label={`Remove ${title} from your routes`} onClick={() => forgetRoute(r.name)}>Remove</button>
      </span>}
      {editing !== r.name && <span className="routes-go" aria-hidden="true">Ride ▸</span>}
    </li>;
  };

  return <div className="page">
    <TopBar />
    <main className="page-body">
      <header className="page-head">
        <button type="button" className="page-back op-mono" onClick={() => nav("/")}>◂ Home</button>
        <h1>All routes</h1>
        <p>{catalog.loaded ? `${all.length} routes${badged ? ` · ${badged} of ${catalog.open.length} ridden whole` : ""}${live.riding ? ` · ${live.riding} riding now` : ""}` : live.online ? "Loading routes…" : "Server offline · retrying…"}</p>
      </header>

      <div className="routes-tools">
        <input className="routes-search" type="search" aria-label="Search routes" placeholder="Search by name or scenery" value={query} onChange={e => setQuery(e.target.value)} />
        <label><span className="op-mono">Ride for</span><select aria-label="Ride for" value={finder.minutes} onChange={e => finder.setMinutes(Number(e.target.value))}>
          <option value={0}>Any time</option>
          {RIDE_FOR_MINUTES.map(m => <option key={m} value={m}>{hours(m)}</option>)}
        </select></label>
        <label><span className="op-mono">Terrain</span><select aria-label="Terrain" value={finder.terrain} onChange={e => finder.setTerrain(e.target.value as TerrainPick)}>
          <option value="any">Any</option><option value="flat">Flat</option><option value="rolling">Rolling</option><option value="hilly">Hilly</option>
        </select></label>
      </div>
      {finding && finder.basis && <p className="routes-basis" title={finder.keyboard ? "Ride on your trainer or power meter for times at your FTP." : "Set your FTP in Rider & bike."}>{finder.basis}</p>}

      {catalog.yours.length > 0 && <section className="routes-section" aria-label="Your routes">
        <h2>Your routes <small>private · only people you invite ride them with you</small></h2>
        {mine.length ? <ul>{mine.map(row)}</ul> : <p className="routes-none">None match.</p>}
      </section>}
      <section className="routes-section" aria-label="The open road">
        <h2>The open road <small>anyone riding a route rides it together</small></h2>
        {road.length ? <ul>{road.map(row)}</ul> : catalog.loaded && <p className="routes-none">None match{finder.terrain !== "any" ? `: no ${finder.terrain} routes` : ""}.</p>}
      </section>

      <button type="button" className="custom-route-entry" onClick={() => setRouteDialog(true)}><span aria-hidden="true">＋</span><span><strong>Custom route</strong><small>Build a loop · import a GPX or FIT</small></span></button>
    </main>
    {routeDialog && <CustomRouteDialog initialTab="build" close={() => setRouteDialog(false)} onRide={id => ride(id)} />}
  </div>;
}
