/**
 * RealClock — production IClock implementation backed by the system clock.
 *
 * Tests inject their own simulated clock; this is provided for running the
 * demo and for any real-time usage.
 */

import { IClock } from "../interfaces";

export class RealClock implements IClock {
  now(): number {
    return Date.now();
  }

  setTimeout(callback: () => void, delayMs: number): number {
    return setTimeout(callback, delayMs) as unknown as number;
  }

  clearTimeout(id: number): void {
    clearTimeout(id);
  }
}
