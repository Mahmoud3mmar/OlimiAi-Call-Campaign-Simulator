/**
 * Status / invariant tests.
 *
 * Verifies that getStatus() always returns a consistent snapshot and that
 * key invariants hold throughout the campaign lifecycle.
 */
import { Campaign } from "../src/solution";
import { CallHandler } from "../interfaces";
import { SimulatedClock, driveUntil } from "./helpers/SimulatedClock";
import { makeConfig, alwaysAnswers, alwaysFails, trackingHandler } from "./helpers/factories";
import {
  NINE_AM_UTC,
  SHORT_CALL_MS,
  MEDIUM_CALL_MS,
  TEN_MINUTES_MS,
  ONE_MINUTE_MS,
  UNCAPPED_DAILY_MINUTES,
} from "./constants";

const NINE_AM = NINE_AM_UTC;

describe("getStatus() invariants", () => {
  it("totalProcessed + totalFailed equals customerList length on completion", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const list = ["+1", "+2", "+3", "+4", "+5"];
    let i = 0;

    const handler: CallHandler = () => {
      const answered = i++ % 2 === 0;
      return Promise.resolve({ answered, durationMs: SHORT_CALL_MS });
    };

    const campaign = new Campaign(
      makeConfig({ customerList: list, maxRetries: 0 }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    const { totalProcessed, totalFailed } = campaign.getStatus();
    expect(totalProcessed + totalFailed).toBe(list.length);
  });

  it("activeCalls is 0 when completed", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(SHORT_CALL_MS), clock);
    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");
    expect(campaign.getStatus().activeCalls).toBe(0);
  });

  it("pendingRetries is 0 when completed", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(
      makeConfig({ customerList: ["+1"], maxRetries: 2, retryDelayMs: MEDIUM_CALL_MS }),
      alwaysFails(SHORT_CALL_MS),
      clock
    );
    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");
    expect(campaign.getStatus().pendingRetries).toBe(0);
  });

  it("state is completed after all numbers fail all retries", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(
      makeConfig({ customerList: ["+1", "+2"], maxRetries: 1, retryDelayMs: MEDIUM_CALL_MS }),
      alwaysFails(SHORT_CALL_MS),
      clock
    );
    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    const status = campaign.getStatus();
    expect(status.state).toBe("completed");
    expect(status.totalFailed).toBe(2);
    expect(status.totalProcessed).toBe(0);
  });

  it("getStatus() is callable at any lifecycle stage without throwing", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(SHORT_CALL_MS), clock);

    expect(() => campaign.getStatus()).not.toThrow(); // idle
    campaign.start();
    expect(() => campaign.getStatus()).not.toThrow(); // running
    campaign.pause();
    expect(() => campaign.getStatus()).not.toThrow(); // paused
    campaign.resume();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");
    expect(() => campaign.getStatus()).not.toThrow(); // completed
  });

  it("dailyMinutesUsed accumulates across multiple calls", async () => {
    const clock = new SimulatedClock(NINE_AM);

    // 3 calls × 10 minutes each = 30 minutes
    const handler: CallHandler = () =>
      new Promise((resolve) => {
        clock.setTimeout(
          () => resolve({ answered: true, durationMs: TEN_MINUTES_MS }),
          TEN_MINUTES_MS
        );
      });

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2", "+3"],
        maxConcurrentCalls: 1,
        maxDailyMinutes: UNCAPPED_DAILY_MINUTES,
      }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(campaign.getStatus().dailyMinutesUsed).toBeCloseTo(30, 1);
  });

  it("pause() on a completed campaign is a no-op", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(
      makeConfig({ customerList: ["+1"] }),
      alwaysAnswers(SHORT_CALL_MS),
      clock
    );
    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    campaign.pause();
    expect(campaign.getStatus().state).toBe("completed");
  });

  it("numbers are called in customerList order", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const { handler, calls } = trackingHandler({ answered: true, durationMs: SHORT_CALL_MS });

    const list = ["+A", "+B", "+C", "+D"];
    const campaign = new Campaign(
      makeConfig({ customerList: list, maxConcurrentCalls: 1 }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(calls).toEqual(list);
  });

  it("dailyMinutesUsed resets to 0 after day rollover", async () => {
    const clock = new SimulatedClock(NINE_AM);

    const handler: CallHandler = () =>
      new Promise((resolve) => {
        clock.setTimeout(
          () => resolve({ answered: true, durationMs: TEN_MINUTES_MS }),
          TEN_MINUTES_MS
        );
      });

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2"],
        maxConcurrentCalls: 1,
        maxDailyMinutes: UNCAPPED_DAILY_MINUTES,
      }),
      handler,
      clock
    );

    campaign.start();
    // Advance 11 minutes — first call completes
    clock.advance(11 * ONE_MINUTE_MS);

    // Jump to next day — triggers day rollover on next tick
    const midnight = new Date("2024-01-16T00:00:00.000Z").getTime();
    clock.advance(midnight - clock.now() + ONE_MINUTE_MS);

    expect(campaign.getStatus().dailyMinutesUsed).toBe(0);
  });
});
