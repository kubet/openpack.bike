// The game server's guard on riders' sockets (/ws and the phone link): how many one address holds
// open, how fast it opens them, and how many messages a socket sends. A rider's client sends 20
// inputs a second and a ping every 2 s; the limits sit well above that and only stop floods.
// Loopback (this machine's tools, the e2e runs) isn't capped.

/** Sockets one address holds open: a household or a club's trainers behind one router fit. */
export const WS_PER_ADDRESS = 16;
/** Sockets one address opens: this many at once, then one a second (a reload storm, a script). */
export const WS_OPEN_BURST = 30, WS_OPENS_PER_S = 1;
/** Messages a socket sends: twice a rider's steady rate, with room for a stalled tab's backlog. */
export const WS_MESSAGES_PER_S = 40, WS_MESSAGE_BURST = 120;
/** A socket that keeps sending past its budget for this many messages is closed (1008). */
export const WS_DROPS_BEFORE_CLOSE = 400;
/** The largest message (bytes): a group workout's 32 KB and its envelope. */
export const WS_MAX_PAYLOAD = 64 * 1024;

/** A socket's page is this server's own (its Origin names the host it asked): a page elsewhere, a
 *  sibling subdomain's too, may not open a rider's socket with their cookie. No Origin: not a browser. */
export function sameOrigin(origin: string | null, host: string): boolean {
  if (origin === null) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}

const loopback = (address: string) => address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127.");

/** Open sockets and openings by address. */
export class SocketGate {
  private readonly open = new Map<string, number>();
  private readonly opens = new Map<string, { tokens: number; at: number }>();
  /** A socket for `address` may open: counted until `release`. */
  admit(address: string, now = Date.now()): boolean {
    if (loopback(address)) return true;
    const held = this.open.get(address) ?? 0;
    if (held >= WS_PER_ADDRESS) return false;
    const b = this.opens.get(address) ?? { tokens: WS_OPEN_BURST, at: now };
    b.tokens = Math.min(WS_OPEN_BURST, b.tokens + (now - b.at) / 1000 * WS_OPENS_PER_S);
    b.at = now;
    this.opens.set(address, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    this.open.set(address, held + 1);
    // Forget the quietest: full buckets are as good as none.
    if (this.opens.size > 20000) for (const [k, v] of this.opens) { if (v.tokens + (now - v.at) / 1000 * WS_OPENS_PER_S >= WS_OPEN_BURST) this.opens.delete(k); if (this.opens.size <= 10000) break; }
    return true;
  }
  release(address: string) {
    if (loopback(address)) return;
    const held = (this.open.get(address) ?? 0) - 1;
    if (held > 0) this.open.set(address, held); else this.open.delete(address);
  }
  holding(address: string): number { return this.open.get(address) ?? 0; }
}

/** One socket's message budget: a token bucket; `drops` counts messages refused since the bucket
 *  was last full (a socket that calmed down starts over). */
export class MessageBudget {
  private tokens = WS_MESSAGE_BURST;
  private at: number;
  drops = 0;
  constructor(now = Date.now()) { this.at = now; }
  take(now = Date.now()): boolean {
    this.tokens = Math.min(WS_MESSAGE_BURST, this.tokens + (now - this.at) / 1000 * WS_MESSAGES_PER_S);
    this.at = now;
    if (this.tokens >= WS_MESSAGE_BURST) this.drops = 0;
    if (this.tokens < 1) { this.drops++; return false; }
    this.tokens -= 1;
    return true;
  }
}
