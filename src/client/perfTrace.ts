// Performance trace log. A ring of labelled events with durations so the
// PERF panel can show *what* was happening when a spike occurred.
//
// Two ways to log events:
//   1. `traced(label, fn)` — wraps any synchronous block, captures duration.
//   2. Browser PerformanceObserver listens to `longtask` entries (any JS
//      task ≥50 ms automatically shows up with a label of "longtask"). This
//      catches spikes inside code we haven't manually wrapped, e.g. major GC.

export interface TraceEvent {
  /** performance.now() at start of the event. */
  time: number;
  /** Duration in milliseconds. */
  duration: number;
  /** Short human-readable label. */
  label: string;
}

const MAX_EVENTS = 60;
const events: TraceEvent[] = [];
let revision = 0;

export function logEvent(label: string, durationMs: number, atTime?: number): void {
  events.push({
    time: atTime ?? performance.now(),
    duration: durationMs,
    label,
  });
  if (events.length > MAX_EVENTS) events.shift();
  revision++;
}

/**
 * Wrap a synchronous block to capture its wall-clock duration as a trace
 * event. Returns the wrapped function's return value untouched.
 *
 * Example:
 *   const geom = traced('chunk-build', () => buildChunkGeom(data));
 */
export function traced<T>(label: string, fn: () => T): T {
  const t0 = performance.now();
  const result = fn();
  const dt = performance.now() - t0;
  // Only log work over a tiny threshold so we don't drown in 0.01 ms noise.
  if (dt >= 0.5) logEvent(label, dt, t0);
  return result;
}

export function getTraceEvents(): readonly TraceEvent[] {
  return events;
}

/** Bumped on every push; lets UI poll cheaply for "did anything change?". */
export function getTraceRevision(): number {
  return revision;
}

// Browser long-task observer — fires for any JS task ≥50 ms. Catches GC
// pauses, slow handlers, anything we haven't instrumented manually.
// Safari doesn't ship the `longtask` entry type yet; the try/catch makes
// the absence silent on those browsers.
let initialized = false;
function initLongtaskObserver() {
  if (initialized) return;
  initialized = true;
  if (typeof PerformanceObserver === "undefined") return;
  try {
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        logEvent("longtask", entry.duration, entry.startTime);
      }
    });
    po.observe({ entryTypes: ["longtask"] });
  } catch {
    // unsupported — fall through silently.
  }
}

initLongtaskObserver();
