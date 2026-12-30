// The phone page (/remote): the second screen for a ride on another device. It joins the ride's
// code, shows the ride's numbers large, and sends its buttons back. Its own small bundle, so a phone
// doesn't load the game (three.js, the rider model) to show a few numbers.

interface RideState {
  /** The ride's units: speed comes in km/h or mph; distance in metres. */
  units?: "metric" | "imperial";
  power: number; wkg: number; speed: number; grade: number; cadence: number | null; hr: number | null;
  time: number; distance: number; paused: boolean; gear: number | null; erg: number | null;
  workout: { name: string; watts: number | null; left: number; next: number | null; step: number; steps: number } | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const CODE = /^[A-Z0-9]{8}$/;

let socket: WebSocket | null = null, code = "", retry = 0, retryTimer = 0, staleTimer = 0, lastState: RideState | null = null;
let wakeLock: { release(): Promise<void> } | null = null;

function show(view: "join" | "ride") {
  $("join").hidden = view !== "join";
  $("ride").hidden = view !== "ride";
}

function note(text: string, error = false) {
  const el = $("note");
  el.textContent = text;
  el.dataset.error = String(error);
}

function join(next: string) {
  code = next.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!CODE.test(code)) { show("join"); note("The code is the 8 letters and numbers on the ride's screen.", true); return; }
  history.replaceState(null, "", `/remote?c=${code}`);
  connect();
}

function connect() {
  clearTimeout(retryTimer);
  socket?.close();
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/remote`);
  socket = ws;
  let ended = false;
  $("link").textContent = "Linking…";
  ws.onopen = () => ws.send(JSON.stringify({ t: "join", code }));
  ws.onmessage = e => {
    let m: { t: string; msg?: string } & Partial<RideState>;
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.t === "joined") { retry = 0; show("ride"); $("link").textContent = "Linked"; keepAwake(); stale(); }
    else if (m.t === "state") { lastState = m as unknown as RideState; render(lastState); stale(); }
    else if (m.t === "gone") { ended = true; stop("The ride closed the link. Open a new code on the ride's screen."); }
    else if (m.t === "err") { ended = true; stop(m.msg ?? "That code didn't link."); }
  };
  ws.onclose = () => {
    if (socket !== ws || ended) return;
    // A dropped connection (phone asleep, network change): back again shortly, same code.
    $("link").textContent = "Reconnecting…";
    retryTimer = window.setTimeout(connect, Math.min(8000, 1000 * 2 ** retry++));
  };
}

function stop(why: string) {
  clearTimeout(retryTimer); clearTimeout(staleTimer);
  const ws = socket;
  socket = null;
  ws?.close();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  show("join");
  note(why, true);
}

// No numbers for a few seconds: the ride's tab is closed or asleep.
function stale() {
  clearTimeout(staleTimer);
  $("ride").dataset.stale = "false";
  staleTimer = window.setTimeout(() => { $("ride").dataset.stale = "true"; $("link").textContent = "Waiting for the ride…"; }, 3000);
}

async function keepAwake() {
  if (wakeLock || document.visibilityState !== "visible") return;
  try { wakeLock = await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen") ?? null; }
  catch { wakeLock = null; }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") { wakeLock = null; return; }
  if (socket) keepAwake();
  // Back from the lock screen: link again at once instead of waiting out a backoff.
  if (code && socket?.readyState !== WebSocket.OPEN && !$("ride").hidden) connect();
});

const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = Math.floor(s) % 60;
  return (h ? `${h}:${String(m).padStart(2, "0")}` : String(m)) + ":" + String(sec).padStart(2, "0");
};
const set = (id: string, text: string) => { const el = $(id); if (el.textContent !== text) el.textContent = text; };

function render(s: RideState) {
  $("link").textContent = s.paused ? "Paused" : "Linked";
  set("power", String(s.power));
  set("wkg", s.wkg.toFixed(1));
  set("hr", s.hr == null ? "—" : String(s.hr));
  set("cadence", s.cadence == null ? "—" : String(s.cadence));
  const imperial = s.units === "imperial";
  set("speed-unit", imperial ? "MPH" : "KM/H");
  set("distance-unit", imperial ? "MI" : "KM");
  set("speed", s.speed.toFixed(1));
  set("grade", `${s.grade > 0 ? "+" : ""}${s.grade.toFixed(1)}`);
  set("time", clock(s.time));
  set("distance", (s.distance / (imperial ? 1609.344 : 1000)).toFixed(2));
  set("pause", s.paused ? "Resume" : "Pause");
  $("pause").dataset.paused = String(s.paused);
  $("gears").hidden = s.gear == null;
  if (s.gear != null) set("gear", String(s.gear));
  $("ergs").hidden = s.erg == null || s.workout != null;
  if (s.erg != null) set("erg", String(Math.round(s.erg)));
  $("workout").hidden = $("steps").hidden = !s.workout;
  if (s.workout) {
    const w = s.workout;
    set("w-name", w.name);
    set("w-step", `Step ${w.step} of ${w.steps}`);
    set("w-target", w.watts == null ? "Free ride" : `${w.watts} W`);
    set("w-left", clock(Math.max(0, w.left)));
    set("w-next", w.next == null ? (w.step >= w.steps ? "Last step" : "Then free ride") : `Then ${w.next} W`);
  }
}

function send(action: string) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ t: "cmd", action }));
  navigator.vibrate?.(12);
}

document.addEventListener("click", e => {
  const action = (e.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset.action;
  if (action) send(action);
});
$<HTMLFormElement>("join-form").addEventListener("submit", e => {
  e.preventDefault();
  note("");
  join($<HTMLInputElement>("code").value);
});
$("unlink").addEventListener("click", () => { code = ""; history.replaceState(null, "", "/remote"); stop(""); note("Unlinked. Type a code to link again."); });

const start = new URLSearchParams(location.search).get("c");
if (start) { $<HTMLInputElement>("code").value = start.toUpperCase(); join(start); }
else show("join");
