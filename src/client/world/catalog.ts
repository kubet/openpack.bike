// The routes a rider can ride, for the home page and All routes: the catalog (the open road), the
// rider's own routes, who is riding each now, and how often this rider rode each.
import { useEffect, useMemo, useState } from "react";
import { orderRoutes } from "./routeList";
import { readRideLog } from "./rideLog";
import { routeKindLabel, useSavedRoutes, type SavedRoute } from "./savedRoutes";
import { fmtClimb, type Units } from "../units";

export interface MapListing { name: string; title: string; description?: string; biome: string; weather: string; world?: string; length: number; cps: number; segmentCount: number; climb?: number; maxGrade?: number; kickUp?: number; closed?: boolean; climbGrade?: number; descentGrade?: number; /** The modes it is made for (a catalog route's): catalogRoutes.ts. */ modes?: string[] }
export type Listed = MapListing | SavedRoute;

/** `byMap`: people riding each route's open room now (the Go API's lobbies). */
export interface LiveStatus { riding: number; online: boolean; byMap: Record<string, number> }

/** Who is riding, polled while a page is open. */
export function useLiveStatus(): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>({ riding: 0, online: true, byMap: {} });
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const j = await (await fetch("/api/status", { cache: "no-store" })).json() as { ok: boolean; riding: number };
        const lobbies = await fetch("/api/v1/lobbies", { cache: "no-store" }).then(r => r.ok ? r.json() as Promise<{ lobbies: { map: string; riders: number }[] }> : null).catch(() => null);
        const byMap: Record<string, number> = {};
        for (const l of lobbies?.lobbies ?? []) byMap[l.map] = (byMap[l.map] ?? 0) + l.riders;
        if (alive && j.ok) setStatus(s => ({ riding: j.riding, online: true, byMap: JSON.stringify(byMap) === JSON.stringify(s.byMap) ? s.byMap : byMap }));
      } catch { if (alive) setStatus(s => ({ ...s, online: false })); }
    };
    poll();
    const id = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return status;
}

/** The catalog (retried while the server is unreachable), your routes, who rides where, and the
 *  order routeList.ts gives them. */
export function useRouteCatalog() {
  const [maps, setMaps] = useState<MapListing[]>([]);
  const savedRoutes = useSavedRoutes(s => s.routes), live = useLiveStatus();
  useEffect(() => {
    let alive = true, retry = 0;
    const load = () => fetch("/api/maps").then(r => r.json()).then((j: { ok: boolean; maps?: MapListing[] }) => {
      if (!alive) return;
      if (!j.ok || !j.maps) throw new Error("catalog unavailable");
      setMaps(j.maps);
    }).catch(() => { if (alive) retry = window.setTimeout(load, 3000); });
    load();
    return () => { alive = false; clearTimeout(retry); };
  }, []);
  // How often each route has been ridden on this device (from the ride log).
  const ridden = useMemo(() => { const counts = new Map<string, number>(); for (const r of readRideLog()) counts.set(r.route, (counts.get(r.route) ?? 0) + 1); return counts; }, []);
  const all = useMemo<Listed[]>(() => [...savedRoutes, ...maps.filter(m => !savedRoutes.some(r => r.name === m.name))], [maps, savedRoutes]);
  const ordered = useMemo(() => orderRoutes(all, new Map(Object.entries(live.byMap)), ridden), [all, live.byMap, ridden]);
  return { loaded: maps.length > 0, all, ...ordered, live, ridden };
}

/** "Clear", "Golden hour"…: a route's weather in words. */
export function weatherLabel(w: string | undefined): string {
  switch (w) {
    case "sunny": return "Clear";
    case "sunset": return "Golden hour";
    case undefined: case "": return "";
    default: return w[0].toUpperCase() + w.slice(1);
  }
}

/** A row's second line: what kind of route, its weather, how often you rode it. */
export function routeLine(m: Listed, ridden = 0, units?: Units): string {
  const kind = routeKindLabel(m), parts = [kind[0].toUpperCase() + kind.slice(1)];
  // How much it climbs, as the home page's list shows (given `units`); else its weather.
  if (units && m.climb !== undefined) parts.push(`↑ ${fmtClimb(m.climb, units)}`);
  else if (!("saved" in m && m.source === "real")) parts.push(weatherLabel(m.weather));
  if (ridden) parts.push(`ridden ${ridden}×`);
  return parts.filter(Boolean).join(" · ");
}
