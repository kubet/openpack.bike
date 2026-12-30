// What breaks in riders' browsers (phones, Bluefy, old GPUs) reaches the server log as one JSON
// line: the error, where in the code, the page, the browser and GPU kind. Nothing about the rider:
// no account, no address, no name. Logs rotate (deploy/compose.yml).

export interface ClientError { message: string; source: string; stack: string; where: string; page: string; platform: string; browser: string; gpu: string; webgl: boolean }

const text = (v: unknown, max: number) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "";
const word = (v: unknown, allowed: readonly string[]) => typeof v === "string" && allowed.includes(v) ? v : "other";
export const PLATFORMS = ["ios", "android", "mac", "windows", "linux", "chromeos", "other"] as const;
export const BROWSERS = ["safari", "chrome", "firefox", "edge", "bluefy", "openpack-app", "samsung", "other"] as const;

/** The report a browser sent, checked and cut to size; null when it isn't one. */
export function parseClientError(body: unknown): ClientError | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>, message = text(b.message, 300);
  if (!message) return null;
  return { message, source: text(b.source, 160), stack: text(b.stack, 900), where: text(b.where, 40), page: text(b.page, 80).replace(/[?#].*$/, ""),
    platform: word(b.platform, PLATFORMS), browser: word(b.browser, BROWSERS), gpu: text(b.gpu, 80), webgl: b.webgl === true };
}

export function clientErrorLine(e: ClientError, now = Date.now()): string {
  return JSON.stringify({ type: "client-error", at: new Date(now).toISOString(), ...e });
}
