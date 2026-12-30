// Work kept per route for every rider (a route's shape, its room's samples). The least recently asked
// go first past a count, and new work is paced between all riders, not per address: routes imported
// once and asked for over and over froze every ride (each costs the one thread tens of ms, and its
// result up to a megabyte kept).

import { Pace } from "./routePlanner";

export class KeptWork<T> {
  private readonly kept = new Map<string, T>();
  constructor(private readonly limit: number, private readonly work: Pace | null) {}

  /** The value kept under `key` while `fresh` says it holds, else a new one from `make`; undefined
   *  when new work's pace is spent (`paced`: false for our own services, whose load is ours). */
  async get(key: string, fresh: (value: T) => boolean | Promise<boolean>, make: () => T | Promise<T>, paced = true): Promise<T | undefined> {
    const known = this.kept.get(key);
    if (known !== undefined && await fresh(known)) {
      this.kept.delete(key); this.kept.set(key, known); // most recently asked last
      return known;
    }
    if (paced && this.work && !this.work.take("all")) return undefined;
    const value = await make();
    this.kept.delete(key); this.kept.set(key, value);
    if (this.kept.size > this.limit) this.kept.delete(this.kept.keys().next().value!);
    return value;
  }

  forget(key: string): void { this.kept.delete(key); }

  get size(): number { return this.kept.size; }
}
