// One download for everyone asking for the same thing at once (a map tile, a street layout): it
// stops only when every rider waiting on it has cancelled. It used to carry the first asker's
// signal, so one rider cancelling a preparation failed the same tile for another rider's, whose
// route was then saved without its map for good.

type Run<T> = { work: Promise<T>; waiting: number; stop: AbortController };

export class SharedWork<T> {
  private readonly runs = new Map<string, Run<T>>();

  /** `start`'s result for `key`: begun now (with its own stop signal), or joined if under way. A
   *  caller cancelling (`signal`) is let go at once; the work goes on while anyone without a signal,
   *  or with one not cancelled, still waits on it. */
  join(key: string, start: (stop: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let run = this.runs.get(key);
    if (!run || run.stop.signal.aborted) {
      const stop = new AbortController(), begun: Run<T> = { work: (async () => start(stop.signal))(), waiting: 0, stop };
      const done = () => { if (this.runs.get(key) === begun) this.runs.delete(key); };
      begun.work.then(done, done);
      this.runs.set(key, run = begun);
    }
    const joined = run;
    joined.waiting++;
    if (!signal) return joined.work;
    return new Promise<T>((resolve, reject) => {
      const cancel = () => { if (--joined.waiting === 0) joined.stop.abort(signal.reason); reject(signal.reason); };
      signal.addEventListener("abort", cancel, { once: true });
      joined.work.then(value => { signal.removeEventListener("abort", cancel); resolve(value); },
        error => { signal.removeEventListener("abort", cancel); reject(error); });
    });
  }
}
