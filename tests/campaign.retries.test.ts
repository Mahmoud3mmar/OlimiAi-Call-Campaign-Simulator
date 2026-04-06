/**
 * Retry tests — failed calls are retried up to maxRetries times.
 */
import { Campaign } from "../src/solution";
import { CallHandler, CallResult } from "../interfaces";
import { SimulatedClock, driveUntil, flush } from "./helpers/SimulatedClock";
import { makeConfig, alwaysFails, fromResults } from "./helpers/factories";
import {
  NINE_AM_UTC,
  SHORT_CALL_MS,
  MEDIUM_CALL_MS,
  ONE_SECOND_MS,
  FIVE_SECONDS_MS,
  TEN_SECONDS_MS,
} from "./constants";

const NINE_AM = NINE_AM_UTC;

describe("Retries", () => {
  it("retries a failed call up to maxRetries times", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let callCount = 0;

    const handler: CallHandler = () => {
      callCount++;
      return Promise.resolve({ answered: false, durationMs: SHORT_CALL_MS });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1"],
        maxRetries: 2,
        retryDelayMs: ONE_SECOND_MS,
      }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    // 1 original + 2 retries = 3 total calls
    expect(callCount).toBe(3);
    expect(campaign.getStatus().totalFailed).toBe(1);
    expect(campaign.getStatus().totalProcessed).toBe(0);
  });

  it("counts as processed when a retry eventually succeeds", async () => {
    const clock = new SimulatedClock(NINE_AM);

    // Fail twice, succeed on third attempt
    const results: CallResult[] = [
      { answered: false, durationMs: SHORT_CALL_MS },
      { answered: false, durationMs: SHORT_CALL_MS },
      { answered: true, durationMs: MEDIUM_CALL_MS },
    ];

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1"],
        maxRetries: 2,
        retryDelayMs: ONE_SECOND_MS,
      }),
      fromResults(results),
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(campaign.getStatus().totalProcessed).toBe(1);
    expect(campaign.getStatus().totalFailed).toBe(0);
  });

  it("respects retryDelayMs before re-dialing", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const callTimes: number[] = [];

    const handler: CallHandler = () => {
      callTimes.push(clock.now());
      return Promise.resolve({ answered: false, durationMs: 0 });
    };

    const RETRY_DELAY = FIVE_SECONDS_MS;

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1"],
        maxRetries: 1,
        retryDelayMs: RETRY_DELAY,
      }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(callTimes).toHaveLength(2);
    expect(callTimes[1] - callTimes[0]).toBeGreaterThanOrEqual(RETRY_DELAY);
  });

  it("pendingRetries reflects scheduled retries", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let firstCallDone = false;

    const handler: CallHandler = () => {
      return new Promise((resolve) => {
        clock.setTimeout(() => {
          firstCallDone = true;
          resolve({ answered: false, durationMs: SHORT_CALL_MS });
        }, SHORT_CALL_MS);
      });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1"],
        maxRetries: 1,
        retryDelayMs: TEN_SECONDS_MS,
      }),
      handler,
      clock
    );

    campaign.start();

    // Advance past the call duration so it fails and schedules a retry
    clock.advance(SHORT_CALL_MS * 2);
    await flush();

    expect(firstCallDone).toBe(true);
    expect(campaign.getStatus().pendingRetries).toBe(1);
  });

  it("does not retry when maxRetries is 0", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let callCount = 0;

    const handler: CallHandler = () => {
      callCount++;
      return Promise.resolve({ answered: false, durationMs: SHORT_CALL_MS });
    };

    const campaign = new Campaign(
      makeConfig({ customerList: ["+1"], maxRetries: 0 }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(callCount).toBe(1);
    expect(campaign.getStatus().totalFailed).toBe(1);
  });
});
