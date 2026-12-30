#!/usr/bin/env bun
// Poly Haven CLI.
//
//   bun bin/ph.ts list <type> [category]
//     List assets of a given type (textures|hdris|models). Optional category filter.
//     Example:
//       bun bin/ph.ts list textures asphalt
//       bun bin/ph.ts list hdris outdoor
//
//   bun bin/ph.ts fetch <id> [kind] [res]
//     Download a single asset and cache it under assets/polyhaven/<id>/.
//     kind ∈ {hdri, texture, model}; default = texture.
//     res  ∈ {1k, 2k, 4k, 8k}; default = 1k.
//     Example:
//       bun bin/ph.ts fetch aerial_asphalt_01 texture 1k
//       bun bin/ph.ts fetch kloofendal_43d_clear_puresky hdri 1k
//
//   bun bin/ph.ts bulk
//     Pre-fetch every asset referenced by a known biome — gets the world
//     fully usable offline.
//
//   bun bin/ph.ts info <id>
//     Print metadata for a single asset.

import { POLY_HAVEN_HEADERS, resolveAsset } from "../src/server/polyhaven";
import { allKnownAssetIds } from "../src/server/biomes";

const PH_API = "https://api.polyhaven.com";

async function listCmd(type: string, category?: string) {
  const url = new URL(`${PH_API}/assets`);
  url.searchParams.set("type", type);
  if (category) url.searchParams.set("categories", category);
  const res = await fetch(url, { headers: POLY_HAVEN_HEADERS });
  if (!res.ok) throw new Error(`PH list ${type} -> ${res.status}`);
  const all = (await res.json()) as Record<
    string,
    { name: string; categories?: string[]; tags?: string[] }
  >;
  const entries = Object.entries(all).slice(0, 200);
  console.log(`# ${entries.length} of ${Object.keys(all).length} ${type}` +
              (category ? ` (category=${category})` : ""));
  console.log("# id".padEnd(40), "name".padEnd(36), "categories");
  for (const [id, asset] of entries) {
    console.log(
      id.padEnd(40),
      (asset.name ?? "").padEnd(36),
      (asset.categories ?? []).join(",")
    );
  }
}

async function infoCmd(id: string) {
  const res = await fetch(`${PH_API}/info/${encodeURIComponent(id)}`, { headers: POLY_HAVEN_HEADERS });
  if (!res.ok) throw new Error(`PH info ${id} -> ${res.status}`);
  const info = await res.json();
  console.log(JSON.stringify(info, null, 2));
}

async function fetchCmd(
  id: string,
  kind: "hdri" | "texture" | "model" = "texture",
  res = "1k"
) {
  const t0 = performance.now();
  const a = await resolveAsset(id, kind, res);
  const took = performance.now() - t0;
  console.log(
    `fetched ${id} ${kind}/${res} -> ${a.publicPath} (${took.toFixed(0)}ms)`
  );
}

async function bulkCmd() {
  const ids = allKnownAssetIds();
  console.log(`# bulk-fetching ${ids.length} assets across all biomes...`);
  let ok = 0;
  let fail = 0;
  for (const item of ids) {
    try {
      const t0 = performance.now();
      const a = await resolveAsset(item.id, item.kind, "1k");
      console.log(`  ✓ ${item.id} ${item.kind} (${(performance.now() - t0).toFixed(0)}ms)`);
      ok++;
      void a;
    } catch (err) {
      console.log(`  ✗ ${item.id} ${item.kind}: ${(err as Error).message}`);
      fail++;
    }
  }
  console.log(`# done. ${ok} ok, ${fail} failed.`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "list":
      await listCmd(rest[0] ?? "textures", rest[1]);
      break;
    case "fetch":
      if (!rest[0]) throw new Error("usage: fetch <id> [kind] [res]");
      await fetchCmd(
        rest[0],
        (rest[1] ?? "texture") as "hdri" | "texture" | "model",
        rest[2] ?? "1k"
      );
      break;
    case "info":
      if (!rest[0]) throw new Error("usage: info <id>");
      await infoCmd(rest[0]);
      break;
    case "bulk":
      await bulkCmd();
      break;
    default:
      console.log(
        "usage: bun bin/ph.ts <list|fetch|info|bulk> ...\n" +
          "  list <type> [category]    e.g. list textures asphalt\n" +
          "  fetch <id> [kind] [res]   e.g. fetch aerial_asphalt_01 texture 1k\n" +
          "  info <id>                 e.g. info kloofendal_43d_clear_puresky\n" +
          "  bulk                      pre-fetch the whole biome library"
      );
      process.exit(cmd ? 2 : 0);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
