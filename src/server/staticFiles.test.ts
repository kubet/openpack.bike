import { describe, expect, test } from "bun:test";
import { gunzipSync, brotliDecompressSync } from "node:zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compress, decodedPath, jsonResponse, serveStatic, within } from "./staticFiles";

const dir = mkdtempSync(join(tmpdir(), "static-"));
const big = join(dir, "bundle.js"), small = join(dir, "tiny.js"), image = join(dir, "photo.png");
writeFileSync(big, "export const x = 1;\n".repeat(5000));
writeFileSync(small, "1");
writeFileSync(image, new Uint8Array(4096));
const req = (headers: Record<string, string> = {}) => new Request("http://localhost/x", { headers });

describe("static files", () => {
  test("paths cannot leave their root", () => {
    expect(within(dir, "bundle.js")).toBe(big);
    expect(within(dir, "a/../bundle.js")).toBe(big);
    expect(within(dir, "../etc/passwd")).toBeNull();
    expect(within(dir, "a/../../x")).toBeNull();
    expect(within(dir, "/etc/passwd")).toBe(join(dir, "etc/passwd")); // absolute parts stay inside
  });

  test("a reload revalidates: same validator, 304 and no body", async () => {
    const first = await serveStatic(req(), big);
    const etag = first.headers.get("etag")!;
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-cache");
    const again = await serveStatic(req({ "if-none-match": etag }), big);
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  test("text is compressed for clients that take it, and decodes to the file", async () => {
    const raw = await Bun.file(big).text();
    const br = await serveStatic(req({ "accept-encoding": "gzip, deflate, br" }), big);
    expect(br.headers.get("content-encoding")).toBe("br");
    const brBody = new Uint8Array(await br.arrayBuffer());
    expect(brBody.length).toBeLessThan(raw.length / 20);
    expect(brotliDecompressSync(brBody).toString()).toBe(raw);
    const gz = await serveStatic(req({ "accept-encoding": "gzip" }), big);
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(new Uint8Array(await gz.arrayBuffer())).toString()).toBe(raw);
    const plain = await serveStatic(req(), big);
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(raw);
  });

  test("tiny files and already-compressed images go out as they are", async () => {
    expect((await serveStatic(req({ "accept-encoding": "br" }), small)).headers.get("content-encoding")).toBeNull();
    expect((await serveStatic(req({ "accept-encoding": "br" }), image)).headers.get("content-encoding")).toBeNull();
  });

  test("versioned URLs are cached for good; missing files are 404", async () => {
    expect((await serveStatic(req(), big, { immutable: true })).headers.get("cache-control")).toContain("immutable");
    expect((await serveStatic(req(), join(dir, "nope.js"))).status).toBe(404);
    expect((await serveStatic(req(), null)).status).toBe(404);
  });

  test("large JSON is compressed, small JSON is not", async () => {
    const data = { ok: true, pts: Array.from({ length: 20000 }, (_, i) => i * 0.5) };
    const res = await jsonResponse(req({ "accept-encoding": "gzip" }), data);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(JSON.parse(gunzipSync(new Uint8Array(await res.arrayBuffer())).toString())).toEqual(data);
    const tiny = await jsonResponse(req({ "accept-encoding": "gzip" }), { ok: true }, { status: 400 });
    expect(tiny.status).toBe(400);
    expect(tiny.headers.get("content-encoding")).toBeNull();
    expect(await tiny.json()).toEqual({ ok: true });
  });
});

test("a compressed file is read only when it isn't cached (every request read a 35 MB scene whole)", async () => {
  let reads = 0;
  const load = async () => { reads++; return new TextEncoder().encode("x".repeat(5000)); };
  const [a, b] = await Promise.all([compress("scene.bin v1", load, "br"), compress("scene.bin v1", load, "br")]);
  await compress("scene.bin v1", load, "br");
  expect(reads).toBe(1);
  expect(brotliDecompressSync(a).length).toBe(5000);
  expect(b).toBe(a);
});

test("a path that names no file: a broken %-escape or a NUL is none, not a thrown error", () => {
  expect(decodedPath("/%E0%A4%A")).toBeNull();
  expect(decodedPath("/robots.txt%00.png")).toBeNull();
  expect(decodedPath("/maps/my%20route.json")).toBe("/maps/my route.json");
});
