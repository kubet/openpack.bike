// Ride loops that keep their pace in a hidden tab. Chrome slows a hidden page's timers to once a
// second, and to once a minute after five minutes; a worker's timers are not slowed, and its
// messages still reach the page on time. The ride's input and HUD loops run on these, so a trainer
// rider can watch something in another tab and keep riding.
const SOURCE = "let t=null;onmessage=e=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(0),e.data)}";

/** Calls fn every ms until the returned stop; falls back to setInterval where workers are unavailable. */
export function every(ms: number, fn: () => void): () => void {
  let worker: Worker | null = null;
  try {
    const url = URL.createObjectURL(new Blob([SOURCE], { type: "text/javascript" }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
  } catch { worker = null; }
  if (!worker) { const id = setInterval(fn, ms); return () => clearInterval(id); }
  worker.onmessage = () => fn();
  worker.postMessage(ms);
  return () => worker!.terminate();
}
