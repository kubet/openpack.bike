// Scheduled rides (the backend's events): a race or a group ride on a route at a set time, ridden
// in a private room of its own that calls its race on time. Listed on the home page's Race and
// Group tabs; a signed-in rider schedules one, says they're in, adds it to their calendar.
import { saveFile } from "./download";
import { ROOM_CODE } from "@shared/protocol";

// The account's request helper, loaded when a request is made (it brings the game's store; the
// rest of this file stays pure).
const api: typeof import("./account").api = async (...args) => (await import("./account")).api(...args);

export interface RideEvent {
  id: string;
  map: string;
  kind: "race" | "group";
  /** A race's length (m). */
  distance?: number;
  /** A group ride kept together. */
  together?: boolean;
  /** Unix ms. */
  startAt: number;
  /** Its private room's code. */
  room: string;
  /** Who scheduled it. */
  by: string;
  riders: number;
  /** The asking rider is in. */
  in?: boolean;
}

/** The room opens this long before the start (the race is called then: the room's EventCallMs),
 *  and the ride can be joined until this long after. */
export const EVENT_OPENS_MS = 10 * 60 * 1000, EVENT_OPEN_AFTER_MS = 30 * 60 * 1000;
/** The soonest a ride can be scheduled (the backend's eventSoonest). */
export const EVENT_SOONEST_MS = 5 * 60 * 1000;

export const eventOpen = (e: RideEvent, now = Date.now()) => now >= e.startAt - EVENT_OPENS_MS && now < e.startAt + EVENT_OPEN_AFTER_MS;

export async function listEvents(kind: RideEvent["kind"]): Promise<RideEvent[] | null> {
  const res = await api<{ events: RideEvent[] }>("GET", `/events?kind=${kind}`);
  return res.ok ? res.data.events : null;
}

export async function getEvent(id: string): Promise<RideEvent | null> {
  if (!/^[a-z0-9]{1,40}$/.test(id)) return null;
  const res = await api<RideEvent>("GET", `/events/${id}`);
  return res.ok ? res.data : null;
}

export async function scheduleEvent(e: { map: string; kind: RideEvent["kind"]; distance?: number; together?: boolean; startAt: number }): Promise<{ event: RideEvent } | { error: string }> {
  const res = await api<RideEvent>("POST", "/events", e);
  return res.ok ? { event: res.data } : { error: res.message };
}

export async function setEventIn(id: string, inIt: boolean): Promise<RideEvent | null> {
  const res = await api<RideEvent>(inIt ? "PUT" : "DELETE", `/events/${id}/riders/me`);
  return res.ok ? res.data : null;
}

/** Race on the home page: a room of the race's own (the backend's quick races, the pack racing
 *  too), shared with whoever picks the same route, length and kind (`tt`: a time trial) in the next
 *  half minute. Null when none can be had: the race is then called on the route's open road. */
export async function quickRace(map: string, distance: number, tt = false): Promise<{ room: string; startAt: number } | null> {
  try {
    const res = await fetch("/api/v1/races/quick", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ map, distance, ...(tt ? { tt: true } : {}) }), signal: AbortSignal.timeout(2500) });
    const data = res.ok ? await res.json() as { room?: unknown; startAt?: unknown } : null;
    return data && typeof data.room === "string" && ROOM_CODE.test(data.room) && typeof data.startAt === "number" ? { room: data.room, startAt: data.startAt } : null;
  } catch { return null; }
}

/** The ride's link: the home page with it shown. */
export const eventLink = (e: RideEvent, origin = location.origin) => `${origin}/?event=${e.id}`;

/** "Race · 20 km" / "Group ride" — what it is, in words. */
export function eventWhat(e: RideEvent, fmtKm: (m: number) => string): string {
  return e.kind === "race" ? `Race · ${fmtKm(e.distance ?? 0)}` : e.together ? "Group ride · together" : "Group ride";
}

/** When it starts, as a rider reads it: "Today 19:30", "Tomorrow 07:00", "Sat 4 Oct 10:00". */
export function eventWhen(startAt: number, now = Date.now()): string {
  const d = new Date(startAt), day = (t: number) => new Date(t).toDateString(), today = new Date(now);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (day(startAt) === day(now)) return `Today ${time}`;
  // The next calendar day (24 h on from late on the eve of a clock change is the day after).
  if (day(startAt) === new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toDateString()) return `Tomorrow ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

const icsTime = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s: string) => s.replace(/[\\;,]/g, m => `\\${m}`).replace(/\n/g, "\\n");

/** The ride as a calendar file (iCalendar, an hour long), its link in it. */
export function eventCalendar(e: RideEvent, title: string, link: string, now = Date.now()): string {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//openpack//rides//EN", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", `UID:${e.id}@openpack`, `DTSTAMP:${icsTime(now)}`, `DTSTART:${icsTime(e.startAt)}`, "DURATION:PT1H",
    `SUMMARY:${icsText(`openpack · ${title}`)}`, `URL:${link}`, `DESCRIPTION:${icsText(`Open ${link} up to 10 minutes before the start.`)}`,
    "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT10M", `DESCRIPTION:${icsText(title)}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

/** Saves the ride's calendar file. */
export function downloadCalendar(e: RideEvent, title: string) {
  void saveFile(new Blob([eventCalendar(e, title, eventLink(e))], { type: "text/calendar" }), `openpack-${e.kind}-${e.id.slice(-6)}.ics`).catch(() => {});
}
