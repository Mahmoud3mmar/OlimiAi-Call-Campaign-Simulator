/**
 * Pause / Resume tests.
 */
import { Campaign } from "../src/solution";
import { CallHandler } from "../interfaces";
import { SimulatedClock, flush, driveUntil } from "./helpers/SimulatedClock";
import { makeConfig, alwaysAnswers } from "./helpers/factories";
import {
  NINE_AM_UTC,
  MEDIUM_CALL_MS,
  ONE_SECOND_MS,
  FIVE_SECONDS_MS,
} from "./constants";

const NINE_AM = NINE_AM_UTC;

describe("Pause / Resume", () => {
  it("no new calls are initiated while paused", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const calls: string[] = [];

    const handler: CallHandler = (num) => {
      calls.push(num);
      return new Promise((resolve) => {
        clock.setTimeout(() => resolve({ answered: true, durationMs: MEDIUM_CALL_MS }), MEDIUM_CALL_MS);
      });
    };

    const campaign = new Campaign(
      makeConfig({ customerList: ["+1", "+2", "+3"], maxConcurrentCalls: 1 }),
      handler,
      clock
    );

    campaign.start();
    await flush(); // +1 starts

    campaign.pause();

    // Advance time — +1 finishes, but no new call should start
    clock.advance(ONE_SECOND_MS);
    await flush();

    expect(calls).toHaveLength(1);
    expect(campaign.getStatus().state).toBe("paused");
  });

  it("resumes dialing after resume()", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const calls: string[] = [];

    const handler: CallHandler = (num) => {
      calls.push(num);
      return new Promise((resolve) => {
        clock.setTimeout(() => resolve({ answered: true, durationMs: MEDIUM_CALL_MS }), MEDIUM_CALL_MS);
      });
    };

    const campaign = new Campaign(
      makeConfig({ customerList: ["+1", "+2"], maxConcurrentCalls: 1 }),
      handler,
      clock
    );

    campaign.start();
    await flush();
    campaign.pause();

    clock.advance(ONE_SECOND_MS);
    await flush();

    expect(calls).toHaveLength(1); // only +1 called so far

    campaign.resume();
    await flush();

    clock.advance(ONE_SECOND_MS);
    await flush();

    expect(calls).toHaveLength(2); // +2 now called
  });

  it("active calls complete normally while paused", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let resolved = false;

    const handler: CallHandler = () =>
      new Promise((resolve) => {
        clock.setTimeout(() => {
          resolved = true;
          resolve({ answered: true, durationMs: ONE_SECOND_MS });
        }, ONE_SECOND_MS);
      });

    const campaign = new Campaign(
      makeConfig({ customerList: ["+1"], maxConcurrentCalls: 1 }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    campaign.pause();
    expect(campaign.getStatus().activeCalls).toBe(1); // still in flight

    clock.advance(FIVE_SECONDS_MS);
    await flush();

    expect(resolved).toBe(true);
    expect(campaign.getStatus().activeCalls).toBe(0);
  });

  it("completes after resume when all work was done during pause", async () => {
    const clock = new SimulatedClock(NINE_AM);

    const campaign = new Campaign(
      makeConfig({ customerList: ["+1"], maxConcurrentCalls: 1 }),
      alwaysAnswers(MEDIUM_CALL_MS),
      clock
    );

    campaign.start();
    await flush();
    campaign.pause();

    clock.advance(ONE_SECOND_MS);
    await flush();

    // Call finished while paused — campaign should complete on resume
    campaign.resume();
    await flush();

    expect(campaign.getStatus().state).toBe("completed");
  });
});
