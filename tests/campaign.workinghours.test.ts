/**
 * Working hours tests — calls only placed between startTime and endTime.
 */
import { Campaign } from "../src/solution";
import { SimulatedClock, driveUntil, flush } from "./helpers/SimulatedClock";
import { makeConfig, alwaysAnswers, trackingHandler } from "./helpers/factories";
import {
  EIGHT_AM_UTC,
  EIGHT_59_AM_UTC,
  FOUR_59_PM_UTC,
  FIVE_PM_UTC,
  FIVE_30_PM_UTC,
  NINE_AM_UTC,
  NINE_AM_UTC_NEXT_DAY,
  ONE_MINUTE_MS,
  SHORT_CALL_MS,
  MEDIUM_CALL_MS,
} from "./constants";

const at = (iso: string) => new Date(iso).getTime();

describe("Working hours", () => {
  it("does not dial before startTime", async () => {
    const clock = new SimulatedClock(EIGHT_AM_UTC);
    const { handler, calls } = trackingHandler();

    const campaign = new Campaign(makeConfig(), handler, clock);
    campaign.start();
    await flush();

    expect(calls).toHaveLength(0);
    expect(campaign.getStatus().activeCalls).toBe(0);
  });

  it("does not dial after endTime", async () => {
    const clock = new SimulatedClock(FIVE_30_PM_UTC);
    const { handler, calls } = trackingHandler();

    const campaign = new Campaign(makeConfig(), handler, clock);
    campaign.start();
    await flush();

    expect(calls).toHaveLength(0);
  });

  it("starts dialing when clock enters the working window", async () => {
    const clock = new SimulatedClock(EIGHT_59_AM_UTC);
    const { handler, calls } = trackingHandler({ answered: true, durationMs: SHORT_CALL_MS });

    const campaign = new Campaign(makeConfig(), handler, clock);
    campaign.start();
    await flush();

    expect(calls).toHaveLength(0); // not yet

    clock.advance(ONE_MINUTE_MS);
    await flush();

    expect(calls.length).toBeGreaterThan(0);
  });

  it("stops initiating new calls after endTime during a run", async () => {
    const clock = new SimulatedClock(FOUR_59_PM_UTC);
    const callTimes: number[] = [];

    const handler = () => {
      callTimes.push(clock.now());
      return new Promise<{ answered: boolean; durationMs: number }>((resolve) => {
        clock.setTimeout(() => resolve({ answered: true, durationMs: MEDIUM_CALL_MS }), MEDIUM_CALL_MS);
      });
    };

    const campaign = new Campaign(
      makeConfig({ customerList: ["+1", "+2", "+3"], maxConcurrentCalls: 1 }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    // Advance 2 minutes — crosses 17:00 boundary
    clock.advance(2 * ONE_MINUTE_MS);
    await flush();

    // Only calls started before 17:00 should have been initiated
    const afterEnd = callTimes.filter((t) => t >= FIVE_PM_UTC);
    expect(afterEnd).toHaveLength(0);
  });

  it("resumes automatically the next day", async () => {
    const clock = new SimulatedClock(FIVE_30_PM_UTC);
    const { handler, calls } = trackingHandler({ answered: true, durationMs: SHORT_CALL_MS });

    const campaign = new Campaign(makeConfig(), handler, clock);
    campaign.start();
    await flush();
    expect(calls).toHaveLength(0);

    clock.advance(NINE_AM_UTC_NEXT_DAY - clock.now());
    await flush();

    expect(calls.length).toBeGreaterThan(0);
  });
});
