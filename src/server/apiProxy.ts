// Accounts, saved rides, preferences and friends live in the Go API (backend/). The game server
// passes /api/v1/* through to it, so the browser talks to one site and the session cookie stays
// first-party. Riding never depends on it: when the API is down, only account features answer 503.

import { BodyGate, readBody } from "./requestBody";

export const API_ORIGIN = process.env.OPENPACK_API_ORIGIN ?? "http://127.0.0.1:8787";

/** A ride's upload (its FIT up to a paid plan's 8 MiB, its stream's 8 MiB, its summary) is the one
 *  large body the API takes: at 3 MiB a ride over about 20 hours never reached the account. Every
 *  other call is JSON the API reads to 64 KiB. Bodies over LARGE_BODY go a few at a time. */
export const RIDE_BODY_MAX = 17 * 1024 * 1024, API_BODY_MAX = 1024 * 1024, LARGE_BODY = 3 * 1024 * 1024;
const large = new BodyGate(4);
const tooLarge = () => Response.json({ error: { code: "too_large", message: "That is too large to send." } }, { status: 413, headers: { "Cache-Control": "no-store" } });

/** A peer on this machine or a private network: our own reverse proxy (Caddy in production). */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.replace(/^::ffff:/i, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split(".").map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return ip === "::1" || /^f[cd][0-9a-f]{2}:/i.test(ip);
}

/** The rider's address and scheme. Behind our own reverse proxy (OPENPACK_TRUST_PROXY=1) they are
 *  the X-Forwarded-For hop and X-Forwarded-Proto it set, believed only from a private-network peer
 *  (a rider can't reach us there); otherwise the connection's own. */
export function clientOf(req: Request, peer: string | undefined, trustProxy = process.env.OPENPACK_TRUST_PROXY === "1"): { address: string | undefined; proto: string | undefined } {
  if (trustProxy && peer && isPrivateAddress(peer)) {
    const hop = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim(), proto = req.headers.get("x-forwarded-proto")?.trim();
    return { address: hop || peer, proto: proto === "https" || proto === "http" ? proto : undefined };
  }
  return { address: peer, proto: undefined };
}

/** Hop-by-hop headers are the connection's, not the request's (RFC 9110 §7.6.1). */
const HOP = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "host"];

export async function proxyApi(req: Request, url: URL, clientAddress: string | undefined, origin = API_ORIGIN, clientProto?: string): Promise<Response> {
  const headers = new Headers(req.headers);
  for (const h of HOP) headers.delete(h);
  // Set, not appended: the API trusts this header from us alone, so a client can't forge its address.
  if (clientAddress) headers.set("X-Forwarded-For", clientAddress); else headers.delete("X-Forwarded-For");
  headers.set("X-Forwarded-Proto", clientProto ?? url.protocol.replace(":", ""));
  // The site the rider is on, for links the API builds (an app's sign-in return address).
  headers.set("X-Forwarded-Host", url.host);
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const cap = req.method === "POST" && url.pathname === "/api/v1/me/rides" ? RIDE_BODY_MAX : API_BODY_MAX;
  const declared = req.headers.get("content-length"), big = hasBody && cap > LARGE_BODY && (declared === null || Number(declared) > LARGE_BODY);
  if (big && !large.take()) return Response.json({ error: { code: "busy", message: "Busy right now: your ride is sent again in a few minutes." } }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  try {
    const body = hasBody ? await readBody(req, cap) : undefined;
    if (body === null) return tooLarge();
    const res = await fetch(origin + url.pathname + url.search, {
      method: req.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(30_000),
    });
    const out = new Headers(res.headers);
    for (const h of HOP) out.delete(h);
    // fetch has already decoded any compressed body.
    out.delete("content-encoding"); out.delete("content-length");
    return new Response(res.body, { status: res.status, headers: out });
  } catch {
    return Response.json({ error: { code: "api_offline", message: "Accounts are offline right now. Riding still works." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  } finally {
    if (big) large.give();
  }
}
