#!/usr/bin/env bun
// Fetch terrain textures from Poly Haven (CC0) into public/textures/.
//
// Per slot we pull three maps at 1K JPG:
//   - diff  (Diffuse / albedo)
//   - nor   (nor_gl  / OpenGL tangent-space normal)
//   - rough (Rough   / roughness)
//
// 1K is plenty for triplanar tiling. 4K would explode bundle size on
// the web. We stick to JPG because PNG of these maps is ~10× the size.
//
// Usage:
//   bun bin/fetch-textures.ts        # downloads everything
//   bun bin/fetch-textures.ts rock   # only one slot
//
// API docs: https://redocly.github.io/redoc/?url=https://api.polyhaven.com/api-docs/swagger.json
//
// Skips existing files — re-run safely.

import { mkdir, stat, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { POLY_HAVEN_HEADERS } from "../src/server/polyhaven";

// Curated texture IDs per slot. Hand-picked so they tile decently and
// have consistent lighting (no harsh sun shadows baked in).
const TEXTURES: Record<string, { id: string; note: string }> = {
  rock:  { id: "rock_face_03",        note: "Grey-brown weathered rock face" },
  grass: { id: "forrest_ground_01",   note: "Dark mossy forest floor"        },
  snow:  { id: "snow_02",             note: "Crisp granular snow"            },
  dirt:  { id: "rocky_terrain_02",    note: "Dry rocky earth + small stones" },
};

const RES = "1k";
const FMT = "jpg";
const MAPS = [
  { key: "diff",  apiKey: "Diffuse" },
  { key: "nor",   apiKey: "nor_gl"  },
  { key: "rough", apiKey: "Rough"   },
] as const;

const ROOT = "public/textures";

async function exists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

interface PHFiles {
  [topKey: string]: Record<string, Record<string, { url: string; size: number }>>;
}

async function fetchSlot(slot: string, id: string) {
  const dir = join(ROOT, slot);
  await mkdir(dir, { recursive: true });

  // Skip if all three already cached.
  const have = await Promise.all(MAPS.map(m => exists(join(dir, `${m.key}.${FMT}`))));
  if (have.every(Boolean)) {
    console.log(`  [skip] ${slot} (${id}) — already cached`);
    return;
  }

  console.log(`  [fetch] ${slot} ← ${id}`);
  const meta = await fetch(`https://api.polyhaven.com/files/${id}`, { headers: POLY_HAVEN_HEADERS });
  if (!meta.ok) {
    console.error(`    !! API returned ${meta.status} for ${id}`);
    return;
  }
  const data = await meta.json() as PHFiles;

  for (const m of MAPS) {
    const dst = join(dir, `${m.key}.${FMT}`);
    if (await exists(dst)) { continue; }
    const url = data?.[m.apiKey]?.[RES]?.[FMT]?.url;
    if (!url) {
      console.error(`    !! no ${m.apiKey}/${RES}/${FMT} url for ${id}`);
      continue;
    }
    const r = await fetch(url, { headers: POLY_HAVEN_HEADERS });
    if (!r.ok) {
      console.error(`    !! download ${m.apiKey} returned ${r.status}`);
      continue;
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    await writeFile(dst, bytes);
    console.log(`    + ${m.key}.${FMT}  ${(bytes.length / 1024).toFixed(0)} KB`);
  }
}

const requested = Bun.argv.slice(2);
const slots = requested.length ? requested : Object.keys(TEXTURES);
console.log(`Poly Haven textures → ${ROOT}/`);
for (const slot of slots) {
  const t = TEXTURES[slot];
  if (!t) {
    console.error(`unknown slot "${slot}". Available: ${Object.keys(TEXTURES).join(", ")}`);
    continue;
  }
  await fetchSlot(slot, t.id);
}

// Manifest so the runtime knows what's available without filesystem polling.
const manifest = Object.fromEntries(
  Object.entries(TEXTURES).map(([slot, t]) => [slot, { id: t.id, note: t.note }]),
);
const manifestPath = join(ROOT, "manifest.json");
await mkdir(dirname(manifestPath), { recursive: true });
await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
console.log(`\nWrote ${manifestPath}`);
