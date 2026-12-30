// The debug tools (the debug panel and its overlay, ?debug=1, with click-to-teleport on the map; the
// profiling API, ?profile=1, which scripts drive) are the owner's, on his own machine: a production
// server builds the bundle without them (server.ts defines OPENPACK_DEBUG for a development server
// only), so no rider can open them on openpack.bike. The rooms refuse jumps and set watts there too
// (OPENPACK_DEV, hub.go DevTools).
export const DEBUG_TOOLS = process.env.OPENPACK_DEBUG === "1";

/** A debug switch in the address (`?debug=1`, `?profile`), only where the debug tools are built. */
export const debugParam = (name: string, value?: string): boolean => {
  if (!DEBUG_TOOLS || typeof location === "undefined") return false;
  const q = new URLSearchParams(location.search);
  return value === undefined ? q.has(name) : q.get(name) === value;
};
