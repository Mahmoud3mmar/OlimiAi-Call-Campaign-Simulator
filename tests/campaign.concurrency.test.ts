/**
 * Concurrency tests — maxConcurrentCalls is respected.
 */
import { Campaign } from "../src/solution";
import { CallHandler } from "../interfaces";
import { SimulatedClock, driveUntil, flush } from "./helpers/SimulatedClock";
import { makeConfig } from "./helpers/factories";
import { NINE_AM_UTC, TWO_SECONDS_MS, ONE_SECOND_MS } from "./constants";

const NINE_AM = NINE_AM_UTC;

describe("Concurrency", () => {
  it("never exceeds maxConcurrentCalls", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let peak = 0;
    let active = 0;

    const handler: CallHandler = () => {
      active++;
      peak = Math.max(peak, active);
      return new Promise((resolve) => {
        clock.setTimeout(() => {
          active--;
          resolve({ answered: true, durationMs: TWO_SECONDS_MS });
        }, TWO_SECONDS_MS);
      });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2", "+3", "+4", "+5"],
        maxConcurrentCalls: 2,
      }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    expect(peak).toBe(2);
    expect(campaign.getStatus().activeCalls).toBe(0);
  });

  it("fills slots as calls complete", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const order: string[] = [];

    const handler: CallHandler = (num) => {
      order.push(num);
      return new Promise((resolve) => {
        clock.setTimeout(() => resolve({ answered: true, durationMs: ONE_SECOND_MS }), ONE_SECOND_MS);
      });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2", "+3"],
        maxConcurrentCalls: 1,
      }),
      handler,
      clock
    );

    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");

    // With concurrency=1, calls must be sequential in order
    expect(order).toEqual(["+1", "+2", "+3"]);
  });

  it("reports activeCalls correctly mid-flight", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let resolveCall!: () => void;

    const handler: CallHandler = () =>
      new Promise((resolve) => {
        resolveCall = () => resolve({ answered: true, durationMs: 0 });
      });

    const campaign = new Campaign(
      makeConfig({ customerList: ["+1"], maxConcurrentCalls: 1 }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    expect(campaign.getStatus().activeCalls).toBe(1);
    resolveCall();
    await flush();
    expect(campaign.getStatus().activeCalls).toBe(0);
  });
});
