// Thin WebSocket client. Reconnects on drop. Fires typed callbacks.
// We never apply server state directly — the game layer decides whether to
// snap (for big errors) or ease toward it (normal correction).

import {
  PROTOCOL_VERSION,
  encode,
  decode,
  type S2C,
  type C2S,
  type RiderInfo,
  type RiderSnap,
  type PackLevel,
  type RaceView,
  type GroupWorkout,
  type SegmentResult,
  type Jersey,
  ROOM_CODE,
  newSeatKey,
} from "@shared/protocol";
import type { Workout } from "@shared/workout";
import { readSnapFrame } from "@shared/snapshotCodec";
import { DEFAULT_APPEARANCE, type CyclistAppearance } from "@shared/appearance";
import { DEFAULT_BIKE_APPEARANCE, type BikeAppearance } from "@shared/bikeAppearance";

export interface NetEvents {
  onWelcome?(id: string, trackLength: number, tickRate: number): void;
  onJoin?(rider: RiderInfo): void;
  onLeave?(id: string): void;
  onAppearance?(id: string, appearance: CyclistAppearance): void;
  onBikeAppearance?(id:string,style:BikeAppearance):void;
  onSnap?(tick: number, ts: number, riders: RiderSnap[]): void;
  onPong?(ts: number, serverTs: number): void;
  /** The pack the room rides with; `host` names whose choice it is when not this rider's. */
  onPack?(level: PackLevel, host: string | null): void;
  /** The room's race when it changes (null: none). */
  onRace?(race: RaceView | null): void;
  /** A timed segment's official result (the room's clock and the honest-numbers check). */
  onSegment?(result: SegmentResult): void;
  /** A ride on: from someone (`from`), or yours to someone gone through (`to`). */
  onRideOn?(rideOn: { from?: string; to?: string; name: string }): void;
  onJersey?(id: string, jersey: Jersey | null, how: { quiet: boolean; beaten: boolean; led?: Jersey }): void;
  /** The room counted the route ridden whole (signed in: the account's badge). */
  onRouteBadge?(): void;
  /** A private room keeps its riders together, or stops. */
  onTogether?(on: boolean): void;
  /** A private room's group workout, when it changes (null: none). */
  onGroup?(group: GroupWorkout | null): void;
  onErr?(msg: string, code?: "full" | "roomFull" | "account"): void;
  onOpen?(): void;
  onClose?(): void;
  /** Where the rider is (route station m, laps the server counted), sent with a hello so a
   *  reconnect or a continued ride spawns there instead of on the start line; null leaves it to the
   *  room. `first`: no connection of this ride was welcomed yet. */
  spawnAt?(first: boolean): { s: number; lap: number; v?: number } | null;
  /** The rider's callsign as it is now, for each hello (else the one the connection was made with). */
  name?(): string;
  /** The rider's weight (kg), sent with every hello; the room keeps it for the connection. */
  weightKg?(): number;
  /** The rider's FTP (W), sent with every hello (a "match" pack rides at their W/kg). */
  ftp?(): number;
}

/** A full room or server is asked again after this long (ms). */
const FULL_RETRY_MS = 20000;

export class Net {
  private ws: WebSocket | null = null;
  private url: string;
  private name: string;
  private alive = true;
  private seq = 0;
  private reconnectMs = 800;
  /** This ride's seat key: every reconnect sends it, and takes over the rider it was (a dropped
   *  racer's held place in the race included) instead of joining as another. */
  private readonly seat = newSeatKey();
  private requestedMap: string | null;
  /** From the ride's address: a private room's code, and an account to start next to. */
  private room: string | null;
  private near: string | null;
  private appearance: CyclistAppearance;
  private appearanceTimer: ReturnType<typeof setTimeout> | null = null;
  private bikeAppearance:BikeAppearance;
  private bikeAppearanceTimer:ReturnType<typeof setTimeout>|null=null;
  private pack: PackLevel = "steady";
  private pacerWkg: number | null = null;
  /** Riders by their slot in the room (welcome, join, leave): binary snapshots name them so. */
  private slots = new Map<number, string>();
  /** A room welcomed this ride (a later hello is a reconnect). */
  private welcomed = false;
  /** The next try at the room, while waiting for it. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(name: string, ev: NetEvents, appearance: CyclistAppearance = DEFAULT_APPEARANCE, bikeAppearance:BikeAppearance=DEFAULT_BIKE_APPEARANCE) {
    this.url =
      (location.protocol === "https:" ? "wss://" : "ws://") +
      location.host +
      "/ws";
    this.name = name;
    this.events = ev;
    this.appearance = appearance;
    this.bikeAppearance=bikeAppearance;
    this.requestedMap = Net.requestedMapFromUrl();
    const q = new URLSearchParams(location.search), room = q.get("room"), near = q.get("near");
    this.room = room && ROOM_CODE.test(room) ? room : null;
    this.near = near && /^[a-z0-9_]{1,64}$/i.test(near) ? near : null;
  }
  private events: NetEvents;

  private static requestedMapFromUrl(): string | null {
    const name = new URLSearchParams(location.search).get("map");
    return name && /^[a-z0-9_-]+$/i.test(name) ? name : null;
  }

  connect() {
    if (!this.alive) return;
    const ws = new WebSocket(this.url);
    // Snapshots come in binary (protocol v2): read from an ArrayBuffer.
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      // A connection that opened resets the backoff: the next drop retries quickly again.
      this.reconnectMs = 800;
      this.events.onOpen?.();
      const at = this.events.spawnAt?.(!this.welcomed);
      this.send({
        t: "hello",
        v: PROTOCOL_VERSION,
        name: this.events.name?.() ?? this.name,
        appearance: this.appearance,
        bikeAppearance:this.bikeAppearance,
        ...(this.requestedMap ? { map: this.requestedMap } : {}),
        ...(this.room ? { room: this.room } : {}),
        // Only the first connection starts next to the friend; a reconnect keeps the rider's place.
        ...(this.near && !at ? { near: this.near } : {}),
        ...(at && Number.isFinite(at.s) ? { at } : {}),
        pack: this.pack,
        seat: this.seat,
        ...(this.pacerWkg !== null ? { pacerWkg: this.pacerWkg } : {}),
        ...(this.events.weightKg ? { weightKg: this.events.weightKg() } : {}),
        ...(this.events.ftp ? { ftp: this.events.ftp() } : {}),
      });
    };
    ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) { this.binarySnapshot(e.data); return; }
      const msg = decode<S2C>(typeof e.data === "string" ? e.data : "");
      switch (msg.t) {
        case "welcome":
          this.slots.clear();
          if (msg.slot !== undefined) this.slots.set(msg.slot, msg.id);
          this.welcomed = true;
          this.events.onWelcome?.(msg.id, msg.trackLength, msg.tickRate);
          break;
        case "join":
          if (msg.rider.slot !== undefined) this.slots.set(msg.rider.slot, msg.rider.id);
          this.events.onJoin?.(msg.rider);
          break;
        case "leave":
          for (const [slot, id] of this.slots) if (id === msg.id) this.slots.delete(slot);
          this.events.onLeave?.(msg.id);
          break;
        case "appearance":
          this.events.onAppearance?.(msg.id, msg.appearance);
          break;
        case "bikeAppearance":
          this.events.onBikeAppearance?.(msg.id,msg.bikeAppearance);
          break;
        case "snap":
          this.events.onSnap?.(msg.tick, msg.ts, msg.riders);
          break;
        case "pong":
          this.events.onPong?.(msg.ts, msg.serverTs);
          break;
        case "pack":
          this.events.onPack?.(msg.level, msg.host ?? null);
          break;
        case "together":
          this.events.onTogether?.(msg.on);
          break;
        case "group":
          this.events.onGroup?.(msg.group);
          break;
        case "race":
          this.events.onRace?.(msg.race);
          break;
        case "rideOn":
          this.events.onRideOn?.({ name: msg.name, ...(msg.from ? { from: msg.from } : {}), ...(msg.to ? { to: msg.to } : {}) });
          break;
        case "jersey":
          this.events.onJersey?.(msg.id, msg.jersey === "sprint" || msg.jersey === "kom" ? msg.jersey : null, { quiet: msg.quiet === true, beaten: msg.beaten === true, ...(msg.led === "sprint" || msg.led === "kom" ? { led: msg.led } : {}) });
          break;
        case "routeBadge":
          this.events.onRouteBadge?.();
          break;
        case "segment":
          this.events.onSegment?.({ id: msg.id, ms: msg.ms, verdict: msg.verdict, ...(msg.cat ? { cat: msg.cat } : {}), ...(msg.flag ? { flag: msg.flag } : {}), ...(msg.towed ? { towed: true as const } : {}), ...(msg.lighter ? { lighter: true as const } : {}) });
          break;
        case "err":
          // Full: asked again in a while, not every few seconds.
          if (msg.code) this.reconnectMs = FULL_RETRY_MS;
          this.events.onErr?.(msg.msg, msg.code);
          break;
      }
    };
    ws.onclose = () => {
      this.events.onClose?.();
      if (!this.alive) return;
      this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, this.reconnectMs);
      this.reconnectMs = Math.min(this.reconnectMs * 1.5, 8000);
    };
    ws.onerror = () => {
      // Swallow — onclose will retry.
    };
  }

  /** A binary snapshot (snapshotCodec.ts): its riders by id, as a JSON one's (a slot not yet
   *  announced is left out: its join comes first, so only a stray frame has one). */
  private binarySnapshot(data: ArrayBuffer) {
    const frame = readSnapFrame(data);
    if (!frame) return;
    const riders: RiderSnap[] = [];
    for (const { slot, ...r } of frame.riders) { const id = this.slots.get(slot); if (id !== undefined) riders.push({ id, ...r }); }
    this.events.onSnap?.(frame.tick, frame.ts, riders);
  }

  sendInput(pedal: number, brake: number,trainer?:{power?:number;cadence?:number;est?:1},attack=false) {
    this.send({ t: "input", pedal, brake, seq: ++this.seq,...(trainer?{trainer}:{}),...(attack?{attack:1 as const}:{}) });
  }
  ping() {
    this.send({ t: "ping", ts: performance.now() });
  }
  teleport(s: number) {
    this.send({ t: "teleport", s });
  }
  // Set or clear a server-side power override (debug panel). Pass null to
  // revert to keyboard-pedal control.
  wattOverride(w: number | null) {
    this.send({ t: "wattOverride", w });
  }
  celebrate() {
    this.send({ t: "celebrate" });
  }
  /** A ride on to another rider in the room. */
  rideOn(to: string) {
    this.send({ t: "rideOn", to });
  }
  /** A pace partner at this W/kg, or null for none (sent with every hello, and now). */
  setPacer(wkg: number | null) {
    this.pacerWkg = wkg;
    this.send({ t: "pacer", wkg });
  }
  /** The rider's FTP changed (a "match" pack follows it). */
  setFtp(w: number) { this.send({ t: "ftp", w }); }
  /** Start a race over `distance` m, or join or leave the room's race. */
  race(action: "start", distance: number, tt?: boolean): void;
  race(action: "join" | "leave"): void;
  race(action: "start" | "join" | "leave", distance?: number, tt?: boolean) {
    this.send(action === "start" ? { t: "race", action, distance: distance ?? 0, ...(tt ? { tt: true } : {}) } : { t: "race", action });
  }
  /** Keep this private room's riders together, or not (the room tells everyone). */
  together(on: boolean) { this.send({ t: "together", on }); }
  /** A group workout: start one for this private room, or (its host) pause, resume, seek or stop it. */
  group(action: "start", workout: Workout): void;
  group(action: "seek", elapsed: number): void;
  group(action: "pause" | "resume" | "stop"): void;
  group(action: "start" | "seek" | "pause" | "resume" | "stop", arg?: Workout | number) {
    this.send(action === "start" ? { t: "group", action, workout: arg as Workout } : action === "seek" ? { t: "group", action, elapsed: arg as number } : { t: "group", action });
  }
  /** The pack this rider asks for (sent with every hello, and now). */
  setPack(level: PackLevel) {
    this.pack = level;
    this.send({ t: "pack", level });
  }
  setAppearance(appearance: CyclistAppearance) {
    this.appearance = appearance;
    if (this.appearanceTimer) clearTimeout(this.appearanceTimer);
    this.appearanceTimer = setTimeout(() => {
      this.appearanceTimer = null;
      this.send({ t: "appearance", appearance: this.appearance });
    }, 100);
  }

  private send(msg: C2S) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(encode(msg));
  }

  setBikeAppearance(style:BikeAppearance){
    this.bikeAppearance=style;
    if(this.bikeAppearanceTimer)clearTimeout(this.bikeAppearanceTimer);
    this.bikeAppearanceTimer=setTimeout(()=>{this.bikeAppearanceTimer=null;this.send({t:"bikeAppearance",bikeAppearance:this.bikeAppearance});},100);
  }

  /** Asks the room again at once when waiting to (the reason it said no is gone: the rider signed in). */
  retryNow() {
    if (!this.alive || !this.retryTimer) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.reconnectMs = 800;
    this.connect();
  }

  /** Joins again now, on the seat and where the rider is: they signed in, and the room joined them as
   *  a guest, or this server's stand-in room took them while the account and the backend's rooms
   *  were out of reach (no races, badges or boards there). */
  rejoin() {
    if (!this.alive) return;
    if (this.retryTimer) { this.retryNow(); return; }
    this.reconnectMs = 800;
    this.ws?.close();
  }

  close() {
    if(this.bikeAppearanceTimer)clearTimeout(this.bikeAppearanceTimer);
    if (this.appearanceTimer) clearTimeout(this.appearanceTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.alive = false;
    this.ws?.close();
  }
}
