import { IClock } from "../../interfaces";
import { MAX_DRIVE_ITERATIONS } from "../constants";

interface Timer {
  id: number;
  fireAt: number;
  callback: () => void;
}

/**
 * Deterministic clock for tests.
 *
 * - `tick()` advances to the next scheduled timer and fires it.
 * - `tickAll()` keeps firing timers until none remain.
 * - `advance(ms)` fires all timers whose fireAt <= now + ms, in order.
 */
export class SimulatedClock implements IClock {
  private _now: number;
  private _nextId = 1;
  private _timers: Map<number, Timer> = new Map();

  constructor(startMs = 0) {
    this._now = startMs;
  }

  now(): number {
    return this._now;
  }

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this._nextId++;
    this._timers.set(id, { id, fireAt: this._now + delayMs, callback });
    return id;
  }

  clearTimeout(id: number): void {
    this._timers.delete(id);
  }

  /** Fire the single next timer. Returns false if none remain. */
  tick(): boolean {
    const next = this._earliest();
    if (!next) return false;
    this._now = next.fireAt;
    this._timers.delete(next.id);
    next.callback();
    return true;
  }

  /** Fire all pending timers in chronological order. */
  tickAll(): void {
    while (this.tick()) { /* keep going */ }
  }

  /**
   * Advance clock by `ms` milliseconds, firing all timers that fall within
   * that window in chronological order.
   */
  advance(ms: number): void {
    const target = this._now + ms;
    let next: Timer | null;
    while ((next = this._earliest()) && next.fireAt <= target) {
      this._now = next.fireAt;
      this._timers.delete(next.id);
      next.callback();
    }
    this._now = target;
  }

  get timerCount(): number {
    return this._timers.size;
  }

  private _earliest(): Timer | null {
    let earliest: Timer | null = null;
    for (const t of this._timers.values()) {
      if (!earliest || t.fireAt < earliest.fireAt) earliest = t;
    }
    return earliest;
  }
}

/** Yield to the microtask queue so Promise.then() callbacks settle. */
export const flush = (): Promise<void> => Promise.resolve();

/**
 * Tick the clock and flush microtasks repeatedly until the predicate is true
 * or we hit the iteration limit (safety valve against infinite loops).
 */
export async function driveUntil(
  clock: SimulatedClock,
  predicate: () => boolean,
  maxIter = MAX_DRIVE_ITERATIONS
): Promise<void> {
  for (let i = 0; i < maxIter; i++) {
    if (predicate()) return;
    clock.tick();
    await flush();
  }
}
