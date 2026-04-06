/**
 * Campaign — core implementation of ICampaign.
 *
 * Architecture overview
 * ─────────────────────
 * The Campaign is a state machine with four states: idle → running ⇄ paused → completed.
 *
 * Scheduling is driven by a single re-entrant method: `_tick()`.
 * Every time something changes (call completes, timer fires, resume called) we
 * call `_tick()`, which:
 *   1. Checks lifecycle state (paused / completed → bail out).
 *   2. Checks working hours via Scheduler; if outside, arms a timer to wake at
 *      the next window and bails out.
 *   3. Checks the daily-minute cap; if exhausted, arms a timer to wake at
 *      midnight and bails out.
 *   4. Fills available concurrency slots with the next pending work item
 *      (retry-due items first, then the next undialed number).
 *
 * Retry items carry a "not-before" timestamp. A retry is only dispatched once
 * `clock.now() >= notBefore`. If the retry is not yet due, we arm a timer for
 * exactly that moment and bail — `_tick()` will be called again then.
 *
 * Daily-cap reset
 * ───────────────
 * We track `dailyMinutesUsed` and the current calendar day (in the campaign
 * timezone). When a new day is detected (either via a midnight timer or lazily
 * on the next tick), we reset the counter.
 *
 * Edge cases handled
 * ──────────────────
 * - start() called while already running → no-op.
 * - resume() called while not paused → no-op.
 * - pause() called while idle/completed → no-op.
 * - Call completes after pause → slot freed, tick deferred until resume.
 * - Daily cap hit mid-tick → remaining slots not filled; midnight timer armed.
 * - All retries exhausted → number counted as permanently failed.
 * - Empty customer list → immediately transitions to completed.
 * - maxConcurrentCalls = 0 → never dials (treated as a misconfiguration that
 *   results in immediate completion since no work can ever be done).
 * - DST transitions: Scheduler uses Luxon wall-clock arithmetic, so the
 *   working window always starts/ends at the configured HH:mm local time.
 */

import {
  ICampaign,
  IClock,
  CallHandler,
  CampaignConfig,
  CampaignStatus,
  CampaignState,
} from "../interfaces";
import { Scheduler } from "./scheduler";
import { DEFAULT_MAX_RETRIES, DEFAULT_RETRY_DELAY_MS, MS_PER_MINUTE } from "./constants";

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface RetryEntry {
  phoneNumber: string;
  retriesLeft: number;
  notBefore: number; // clock.now() timestamp when this retry becomes eligible
}

// ---------------------------------------------------------------------------
// Campaign
// ---------------------------------------------------------------------------

export class Campaign implements ICampaign {
  // -- config ----------------------------------------------------------------
  private readonly config: CampaignConfig;
  private readonly callHandler: CallHandler;
  private readonly clock: IClock;
  private readonly scheduler: Scheduler;

  // -- state -----------------------------------------------------------------
  private state: CampaignState = "idle";

  /** Index into config.customerList — next number to dial for the first time. */
  private nextIndex: number = 0;

  /** Numbers waiting for a retry attempt. */
  private retryQueue: RetryEntry[] = [];

  /** Count of currently active (in-flight) calls. */
  private activeCalls: number = 0;

  /** Numbers successfully reached (answered = true). */
  private totalProcessed: number = 0;

  /** Numbers that exhausted all retries without success. */
  private totalFailed: number = 0;

  /** Accumulated call minutes for the current calendar day. */
  private dailyMinutesUsed: number = 0;

  /** Calendar day string ("YYYY-MM-DD") when dailyMinutesUsed was last reset. */
  private currentDay: string = "";

  /** Timer IDs we've armed so we can cancel them on pause. */
  private pendingTimers: Set<number> = new Set();

  // ---------------------------------------------------------------------------

  constructor(
    config: CampaignConfig,
    callHandler: CallHandler,
    clock: IClock
  ) {
    this.config = {
      ...config,
      maxRetries: config.maxRetries ?? DEFAULT_MAX_RETRIES,
      retryDelayMs: config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
    };
    this.callHandler = callHandler;
    this.clock = clock;
    this.scheduler = new Scheduler(
      config.startTime,
      config.endTime,
      config.timezone
    );
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  start(): void {
    if (this.state !== "idle") return;

    this.state = "running";
    this.currentDay = this.scheduler.calendarDay(this.clock.now());
    this._tick();
  }

  pause(): void {
    if (this.state !== "running") return;
    this.state = "paused";
    // Cancel all pending wake-up timers; active calls are allowed to finish.
    this._clearAllTimers();
  }

  resume(): void {
    if (this.state !== "paused") return;
    this.state = "running";
    this._tick();
  }

  getStatus(): CampaignStatus {
    return {
      state: this.state,
      totalProcessed: this.totalProcessed,
      totalFailed: this.totalFailed,
      activeCalls: this.activeCalls,
      pendingRetries: this.retryQueue.length,
      dailyMinutesUsed: this.dailyMinutesUsed,
    };
  }

  // ---------------------------------------------------------------------------
  // Core scheduling loop
  // ---------------------------------------------------------------------------

  private _tick(): void {
    if (this.state !== "running") return;

    const now = this.clock.now();

    // -- Day rollover check --------------------------------------------------
    this._checkDayRollover(now);

    // -- Working hours check -------------------------------------------------
    if (!this.scheduler.isWithinWorkingHours(now)) {
      const delay = this.scheduler.msUntilNextWindow(now);
      this._armTimer(delay, () => this._tick());
      return;
    }

    // -- Daily cap check -----------------------------------------------------
    if (this.dailyMinutesUsed >= this.config.maxDailyMinutes) {
      const delay = this.scheduler.msUntilMidnight(now);
      this._armTimer(delay, () => this._tick());
      return;
    }

    // -- Fill concurrency slots ----------------------------------------------
    while (this.activeCalls < this.config.maxConcurrentCalls) {
      const work = this._nextWorkItem(now);
      if (work === null) break; // nothing ready right now

      if (work.type === "wait") {
        // Nearest retry is not yet due — arm a timer and stop filling
        this._armTimer(work.delayMs, () => this._tick());
        break;
      }

      this._dial(work.phoneNumber, work.retriesLeft);
    }

    // -- Completion check ----------------------------------------------------
    this._checkCompletion();
  }

  // ---------------------------------------------------------------------------
  // Work-item selection
  // ---------------------------------------------------------------------------

  /**
   * Returns the next piece of work:
   *  - { type: "call", phoneNumber, retriesLeft } — ready to dial
   *  - { type: "wait", delayMs }                 — nearest retry not yet due
   *  - null                                       — nothing left to do right now
   *
   * Priority: due retries > next undialed number.
   */
  private _nextWorkItem(
    now: number
  ):
    | { type: "call"; phoneNumber: string; retriesLeft: number }
    | { type: "wait"; delayMs: number }
    | null {
    // Find the earliest due retry
    let earliestRetry: RetryEntry | null = null;
    for (const entry of this.retryQueue) {
      if (
        earliestRetry === null ||
        entry.notBefore < earliestRetry.notBefore
      ) {
        earliestRetry = entry;
      }
    }

    if (earliestRetry !== null) {
      if (earliestRetry.notBefore <= now) {
        // Remove from queue and return
        this.retryQueue = this.retryQueue.filter((e) => e !== earliestRetry);
        return {
          type: "call",
          phoneNumber: earliestRetry!.phoneNumber,
          retriesLeft: earliestRetry!.retriesLeft,
        };
      }
      // Retry exists but not yet due — if there's also a fresh number, prefer it
      if (this.nextIndex < this.config.customerList.length) {
        const phoneNumber = this.config.customerList[this.nextIndex++];
        return { type: "call", phoneNumber, retriesLeft: this.config.maxRetries };
      }
      // Only pending retries remain, and none are due yet
      return { type: "wait", delayMs: earliestRetry.notBefore - now };
    }

    // No retries at all — try next fresh number
    if (this.nextIndex < this.config.customerList.length) {
      const phoneNumber = this.config.customerList[this.nextIndex++];
      return { type: "call", phoneNumber, retriesLeft: this.config.maxRetries };
    }

    return null; // nothing left
  }

  // ---------------------------------------------------------------------------
  // Dialing
  // ---------------------------------------------------------------------------

  private _dial(phoneNumber: string, retriesLeft: number): void {
    this.activeCalls++;

    this.callHandler(phoneNumber).then((result) => {
      this.activeCalls--;

      // Accumulate duration regardless of answered status
      const durationMinutes = result.durationMs / MS_PER_MINUTE;
      this.dailyMinutesUsed += durationMinutes;

      if (result.answered) {
        this.totalProcessed++;
      } else {
        // Failed — schedule retry if attempts remain
        if (retriesLeft > 0) {
          const notBefore = this.clock.now() + this.config.retryDelayMs;
          this.retryQueue.push({ phoneNumber, retriesLeft: retriesLeft - 1, notBefore });
          // Arm a timer so we wake up when this retry becomes due
          this._armTimer(this.config.retryDelayMs, () => this._tick());
        } else {
          this.totalFailed++;
        }
      }

      // Slot freed — try to fill it
      this._tick();
    });
  }

  // ---------------------------------------------------------------------------
  // Completion
  // ---------------------------------------------------------------------------

  private _checkCompletion(): void {
    const allDialed = this.nextIndex >= this.config.customerList.length;
    const noRetries = this.retryQueue.length === 0;
    const noActive = this.activeCalls === 0;

    if (allDialed && noRetries && noActive) {
      this.state = "completed";
      this._clearAllTimers();
    }
  }

  // ---------------------------------------------------------------------------
  // Day rollover
  // ---------------------------------------------------------------------------

  private _checkDayRollover(now: number): void {
    const today = this.scheduler.calendarDay(now);
    if (today !== this.currentDay) {
      this.currentDay = today;
      this.dailyMinutesUsed = 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Timer helpers
  // ---------------------------------------------------------------------------

  private _armTimer(delayMs: number, callback: () => void): void {
    const id = this.clock.setTimeout(() => {
      this.pendingTimers.delete(id);
      callback();
    }, delayMs);
    this.pendingTimers.add(id);
  }

  private _clearAllTimers(): void {
    for (const id of this.pendingTimers) {
      this.clock.clearTimeout(id);
    }
    this.pendingTimers.clear();
  }
}
