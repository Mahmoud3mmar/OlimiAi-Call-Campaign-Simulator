/**
 * Daily minute cap tests.
 */
import { Campaign } from "../src/solution";
import { CallHandler } from "../interfaces";
import { SimulatedClock, flush } from "./helpers/SimulatedClock";
import { makeConfig } from "./helpers/factories";
import {
  NINE_AM_UTC,
  NINE_AM_UTC_NEXT_DAY,
  ONE_MINUTE_MS,
  FIVE_MINUTES_MS,
  TEN_MINUTES_MS,
  SIXTY_MINUTES_MS,
  FIVE_SECONDS_MS,
  UNCAPPED_DAILY_MINUTES,
} from "./constants";

const NINE_AM = NINE_AM_UTC;

describe("Daily minute cap", () => {
  it("stops initiating calls when daily cap is reached", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let callCount = 0;

    // Each call takes 10 minutes; cap is 15 minutes → only 1 call fits
    const handler: CallHandler = () => {
      callCount++;
      return new Promise((resolve) => {
        clock.setTimeout(
          () => resolve({ answered: true, durationMs: TEN_MINUTES_MS }),
          TEN_MINUTES_MS
        );
      });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2", "+3"],
        maxConcurrentCalls: 1,
        maxDailyMinutes: 15,
      }),
      handler,
      clock
    );

    campaign.start();

    // Advance 12 minutes — first call completes, cap now at 10 min
    clock.advance(12 * ONE_MINUTE_MS);
    await flush();

    // Second call starts (10 min), but after it completes total = 20 > 15
    clock.advance(12 * ONE_MINUTE_MS);
    await flush();

    // Cap should now be hit — no more calls until midnight
    const countAfterCap = callCount;
    clock.advance(ONE_MINUTE_MS); // 1 more minute — should not trigger a new call
    await flush();

    expect(callCount).toBe(countAfterCap);
    expect(campaign.getStatus().dailyMinutesUsed).toBeGreaterThanOrEqual(15);
  });

  it("resets the daily cap at midnight and resumes", async () => {
    const clock = new SimulatedClock(NINE_AM);
    let callCount = 0;

    // Each call takes 60 minutes; cap is 60 → exactly 1 call per day
    const handler: CallHandler = () => {
      callCount++;
      return new Promise((resolve) => {
        clock.setTimeout(
          () => resolve({ answered: true, durationMs: SIXTY_MINUTES_MS }),
          SIXTY_MINUTES_MS
        );
      });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2"],
        maxConcurrentCalls: 1,
        maxDailyMinutes: 60,
      }),
      handler,
      clock
    );

    campaign.start();

    // Advance 61 minutes — first call completes, cap hit
    clock.advance(61 * ONE_MINUTE_MS);
    await flush();

    expect(callCount).toBe(1);

    // Advance to next day 09:00
    clock.advance(NINE_AM_UTC_NEXT_DAY - clock.now());
    await flush();

    // Cap reset — second call should now be placed
    clock.advance(FIVE_SECONDS_MS);
    await flush();

    expect(callCount).toBe(2);
  });

  it("dailyMinutesUsed reflects accumulated call time", async () => {
    const clock = new SimulatedClock(NINE_AM);

    const handler: CallHandler = () =>
      new Promise((resolve) => {
        clock.setTimeout(
          () => resolve({ answered: true, durationMs: FIVE_MINUTES_MS }),
          FIVE_MINUTES_MS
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
    clock.advance(6 * ONE_MINUTE_MS);
    await flush();

    expect(campaign.getStatus().dailyMinutesUsed).toBeCloseTo(5, 1);
  });
});
