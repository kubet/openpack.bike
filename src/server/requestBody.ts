// A request's body, read to a cap. A declared length over it is refused before a byte is read; a
// body sent in chunks (no length) is counted as it comes (a 5 MiB route in chunks got past a check
// of the header alone, to the server's 17 MiB).

/** The body's bytes, or null when it is over `cap`. */
export async function readBody(req: Request, cap: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null) return Number(declared) <= cap ? new Uint8Array(await req.arrayBuffer()) : null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out;
}

/** How many large bodies are read at once: past `max`, the next is turned away (busy) until one is
 *  done. Unlimited, a few hundred 16 MiB uploads held open (no account needed: the API checks the
 *  session after the body) took the server's memory. */
export class BodyGate {
  private open = 0;
  constructor(private readonly max: number) {}
  take(): boolean { if (this.open >= this.max) return false; this.open++; return true; }
  give() { this.open = Math.max(0, this.open - 1); }
}
