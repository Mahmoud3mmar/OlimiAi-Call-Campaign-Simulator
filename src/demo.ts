/**
 * demo.ts — end-to-end simulation using a minimal SimulatedClock.
 *
 * Scenario:
 *  - 10 phone numbers
 *  - Working hours 09:00–17:00 UTC
 *  - Max 3 concurrent calls
 *  - Max 60 daily minutes
 *  - Max 2 retries, 5-second retry delay (simulated)
 *  - Every 3rd call fails and is retried
 */

import { IClock, CallHandler, CallResult } from "../interfaces";
import { Campaign } from "./campaign";
import { MS_PER_MINUTE } from "./constants";

// ---------------------------------------------------------------------------
// Demo constants
// ---------------------------------------------------------------------------

const DEMO_START_ISO = "2024-01-15T09:00:00.000Z";
const DEMO_CUSTOMER_COUNT = 10;
const DEMO_FAIL_EVERY_NTH = 3;
const DEMO_ANSWERED_DURATION_MS = 2 * MS_PER_MINUTE;
const DEMO_UNANSWERED_DURATION_MS = 30_000;
const DEMO_MAX_CONCURRENT = 3;
const DEMO_MAX_DAILY_MINUTES = 60;
const DEMO_MAX_RETRIES = 2;
const DEMO_RETRY_DELAY_MS = 5_000;
const DEMO_MAX_ITERATIONS = 10_000;

// ---------------------------------------------------------------------------
// Minimal SimulatedClock for demo
// ---------------------------------------------------------------------------

class SimulatedClock implements IClock {
  private _now: number;
  private _nextId = 1;
  private _timers: Map<number, { fireAt: number; callback: () => void }> = new Map();

  constructor(startMs: number) {
    this._now = startMs;
  }

  now(): number { return this._now; }

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this._nextId++;
    this._timers.set(id, { fireAt: this._now + delayMs, callback });
    return id;
  }

  clearTimeout(id: number): void { this._timers.delete(id); }

  tick(): boolean {
    let earliest: { id: number; fireAt: number; callback: () => void } | null = null;
    for (const [id, t] of this._timers) {
      if (!earliest || t.fireAt < earliest.fireAt) earliest = { id, ...t };
    }
    if (!earliest) return false;
    this._now = earliest.fireAt;
    this._timers.delete(earliest.id);
    earliest.callback();
    return true;
  }

  get timerCount(): number { return this._timers.size; }
}

// ---------------------------------------------------------------------------
// Demo call handler
// ---------------------------------------------------------------------------

function makeCallHandler(clock: SimulatedClock): CallHandler {
  let callCount = 0;
  return (_phoneNumber: string): Promise<CallResult> => {
    callCount++;
    const answered = callCount % DEMO_FAIL_EVERY_NTH !== 0;
    const durationMs = answered ? DEMO_ANSWERED_DURATION_MS : DEMO_UNANSWERED_DURATION_MS;
    return new Promise((resolve) => {
      clock.setTimeout(() => resolve({ answered, durationMs }), durationMs);
    });
  };
}

// ---------------------------------------------------------------------------
// Run demo
// ---------------------------------------------------------------------------

const START_MS = new Date(DEMO_START_ISO).getTime();
const clock = new SimulatedClock(START_MS);
const callHandler = makeCallHandler(clock);

const customerList = Array.from(
  { length: DEMO_CUSTOMER_COUNT },
  (_, i) => `+1555000${String(i).padStart(4, "0")}`
);

const campaign = new Campaign(
  {
    customerList,
    startTime: "09:00",
    endTime: "17:00",
    maxConcurrentCalls: DEMO_MAX_CONCURRENT,
    maxDailyMinutes: DEMO_MAX_DAILY_MINUTES,
    maxRetries: DEMO_MAX_RETRIES,
    retryDelayMs: DEMO_RETRY_DELAY_MS,
    timezone: "UTC",
  },
  callHandler,
  clock
);

campaign.start();
console.log("Campaign started. Simulating...\n");

async function runSimulation(): Promise<void> {
  let iterations = 0;
  while (campaign.getStatus().state !== "completed" && iterations < DEMO_MAX_ITERATIONS) {
    const advanced = clock.tick();
    await Promise.resolve();
    if (!advanced && clock.timerCount === 0) break;
    iterations++;
  }

  const status = campaign.getStatus();
  console.log("Final status:", JSON.stringify(status, null, 2));
  console.log(
    `\nSimulated time elapsed: ${((clock.now() - START_MS) / MS_PER_MINUTE).toFixed(1)} minutes`
  );
}

runSimulation().catch(console.error);
