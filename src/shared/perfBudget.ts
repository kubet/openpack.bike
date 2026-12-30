// The ride's performance budget: what one streamed terrain chunk and one frame may cost, so a
// 7×7 ring holds 60 FPS on an M2 laptop (render scale 1.5) and a phone in lite mode (5×5 ring).
// World generators (streets, furniture, riverside, bridges, landmarks, vegetation) must fit
// their additions in here.
// Checked offline by `src/server/chunkBudget.test.ts` (worker output of the densest town
// chunks) and in the browser by `bin/e2e-perf.mjs`; measured by `bin/benchmark-chunks.ts`.
//
// Measured on the test route (Novi Sad, OPENPACK_TOWN_ROUTE), densest chunks
// of the old town (1300) and the town streets (72000), everything merged (street network, ride
// cross-section, riverside, furniture, landmarks, vegetation): up to 258k triangles, 29 draws,
// 11 shadow draws, 9.4 MB upload per chunk (worker p50 ~2× the pre-network tree). Budget = that
// with ~20 % headroom: the next addition must pay for itself.

/** One streamed chunk at its near level of detail (the 3×3 around the camera draws this). */
export const CHUNK_BUDGET = {
  /** Triangles drawn (terrain, mapped layers, near props). */
  triangles: 300_000,
  /** Draw calls in the colour pass (one per mesh; instanced props are one per kind). */
  draws: 32,
  /** Draw calls added to the shadow pass (casting meshes; small props shade within 40 m only,
   *  scene/shadowReach.ts, but each kind is still a draw). */
  shadowDraws: 14,
  /** Geometry and texture bytes uploaded when the chunk first draws (staged ≤ 2 MB a frame). */
  uploadBytes: 12 * 1048576,
  /** Worker time per chunk on a quiet M2 (two workers fill the 3×3 in about a second). The
   *  merged tree runs ~200 ms p50 in town, so new work there must come with savings. */
  workerMsP50: 200,
  workerMsMax: 1500,
  /** Main-thread finalisation per chunk (geometry wrappers, materials, prop matrices). */
  finalizeMs: 4,
} as const;

/** One frame, full quality, in the densest town view (riders in view, streaming settled). */
export const FRAME_BUDGET = {
  /** Frame time at 60 FPS; the GPU part at render scale 1.5 should stay under ~12 ms. */
  frameMs: 16.7,
  /** Main-thread time of a frame (update, cull, draw submission). */
  cpuMs: 6,
  draws: 400,
  triangles: 2_000_000,
  /** Shader programs linked after the loading screen: every one used to stall 80–700 ms. */
  programsAfterLoad: 0,
} as const;
