/**
 * Edge case tests — ambiguous or conflicting constraints.
 */
import { Campaign } from "../src/solution";
import { CallHandler } from "../interfaces";
import { SimulatedClock, driveUntil, flush } from "./helpers/SimulatedClock";
import { makeConfig, alwaysAnswers, alwaysFails, trackingHandler } from "./helpers/factories";
import {
  NINE_AM_UTC,
  FOUR_58_PM_UTC,
  NINE_AM_UTC_NEXT_DAY,
  SHORT_CALL_MS,
  ONE_SECOND_MS,
  FIVE_SECONDS_MS,
  TEN_MINUTES_MS,
  THIRTY_MINUTES_MS,
  ONE_MINUTE_MS,
  UNCAPPED_DAILY_MINUTES,
} from "./constants";

const NINE_AM = NINE_AM_UTC;

describe("Edge cases", () => {
  it("handles a single number that always fails — ends in totalFailed=1", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(
      makeConfig({ customerList: ["+1"], maxRetries: 2, retryDelayMs: SHORT_CALL_MS * 2 }),
      alwaysFails(SHORT_CALL_MS / 2),
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(campaign.getStatus().totalFailed).toBe(1);
    expect(campaign.getStatus().totalProcessed).toBe(0);
    expect(campaign.getStatus().pendingRetries).toBe(0);
  });

  it("retry scheduled during pause fires correctly after resume", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let callCount = 0;

    const handler: CallHandler = () => {
      callCount++;
      return Promise.resolve({ answered: false, durationMs: SHORT_CALL_MS });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1"],
        maxRetries: 1,
        retryDelayMs: FIVE_SECONDS_MS,
      }),
      handler,
      clock
    );

    campaign.start();
    await flush(); // first call fires immediately

    clock.advance(SHORT_CALL_MS * 2); // first call completes, retry scheduled
    await flush();

    campaign.pause();

    // Advance past retry delay while paused
    clock.advance(FIVE_SECONDS_MS + ONE_SECOND_MS);
    await flush();

    expect(callCount).toBe(1); // retry should NOT have fired while paused

    campaign.resume();
    await flush();

    // After resume, tick should dispatch the overdue retry
    clock.advance(SHORT_CALL_MS);
    await flush();

    expect(callCount).toBe(2);
  });

  it("processes all numbers in a large list", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const LARGE_LIST_SIZE = 50;
    const list = Array.from({ length: LARGE_LIST_SIZE }, (_, i) => `+${i}`);

    const campaign = new Campaign(
      makeConfig({
        customerList: list,
        maxConcurrentCalls: 5,
        maxDailyMinutes: UNCAPPED_DAILY_MINUTES,
        maxRetries: 0,
      }),
      alwaysAnswers(SHORT_CALL_MS),
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed", LARGE_LIST_SIZE * 1_000);

    expect(campaign.getStatus().totalProcessed).toBe(LARGE_LIST_SIZE);
    expect(campaign.getStatus().state).toBe("completed");
  });

  it("duration of unanswered calls still counts toward daily cap", async () => {
    const clock = new SimulatedClock(NINE_AM);

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1"],
        maxRetries: 0,
        maxDailyMinutes: UNCAPPED_DAILY_MINUTES,
      }),
      alwaysFails(THIRTY_MINUTES_MS),
      clock
    );

    campaign.start();
    clock.advance(THIRTY_MINUTES_MS + ONE_MINUTE_MS);
    await flush();

    expect(campaign.getStatus().dailyMinutesUsed).toBeCloseTo(30, 1);
  });

  it("campaign with maxConcurrentCalls=3 and 3 numbers completes in one batch", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const startTimes: number[] = [];

    const handler: CallHandler = (_num) => {
      startTimes.push(clock.now());
      return new Promise((resolve) => {
        clock.setTimeout(() => resolve({ answered: true, durationMs: ONE_SECOND_MS }), ONE_SECOND_MS);
      });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2", "+3"],
        maxConcurrentCalls: 3,
      }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    // All 3 should start at the same simulated time
    expect(startTimes).toHaveLength(3);
    expect(new Set(startTimes).size).toBe(1); // all same timestamp
  });

  it("maxConcurrentCalls=0 — campaign never dials and stays running", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const { handler, calls } = trackingHandler();

    const campaign = new Campaign(
      makeConfig({ maxConcurrentCalls: 0 }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    expect(calls).toHaveLength(0);
    // State stays running — it can never complete with 0 slots
    expect(campaign.getStatus().state).toBe("running");
  });

  it("retry due outside working hours is dispatched when window reopens", async () => {
    const clock = new SimulatedClock(FOUR_58_PM_UTC);
    let callCount = 0;

    const handler: CallHandler = () => {
      callCount++;
      return Promise.resolve({ answered: false, durationMs: THIRTY_MINUTES_MS });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1"],
        maxConcurrentCalls: 1,
        retryDelayMs: TEN_MINUTES_MS,
        maxRetries: 1,
      }),
      handler,
      clock
    );

    campaign.start();
    await flush(); // first call starts at 16:58

    // Advance 1 minute — call completes, retry scheduled for 17:08 (outside window)
    clock.advance(ONE_MINUTE_MS);
    await flush();

    expect(callCount).toBe(1);

    // Jump to next day 09:00 — retry is long overdue, window is open
    clock.advance(NINE_AM_UTC_NEXT_DAY - clock.now());
    await flush();

    clock.advance(ONE_SECOND_MS);
    await flush();

    expect(callCount).toBe(2);
  });

  it("multiple numbers with mixed outcomes — correct totals", async () => {
    const clock = new SimulatedClock(NINE_AM);
    // 4 numbers: +1 answers, +2 fails all retries, +3 answers, +4 fails all retries
    let i = 0;
    const outcomes = [true, false, true, false];

    const handler: CallHandler = () => {
      const answered = outcomes[i++ % outcomes.length];
      return Promise.resolve({ answered, durationMs: SHORT_CALL_MS });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2", "+3", "+4"],
        maxRetries: 0,
        maxConcurrentCalls: 1,
      }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(campaign.getStatus().totalProcessed).toBe(2);
    expect(campaign.getStatus().totalFailed).toBe(2);
  });
});
