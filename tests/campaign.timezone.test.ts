/**
 * Timezone tests — startTime/endTime interpreted in the campaign timezone.
 */
import { Campaign } from "../src/solution";
import { SimulatedClock, flush } from "./helpers/SimulatedClock";
import { makeConfig, trackingHandler } from "./helpers/factories";
import {
  NINE_AM_NEW_YORK_AS_UTC,
  EIGHT_AM_NEW_YORK_AS_UTC,
  NINE_AM_UTC,
  ELEVEN_55_PM_CAIRO_AS_UTC,
  ELEVEN_PM_CAIRO_NEXT_DAY_AS_UTC,
  SIXTY_MINUTES_MS,
  FIVE_SECONDS_MS,
  SHORT_CALL_MS,
  ONE_MINUTE_MS,
} from "./constants";

const at = (iso: string) => new Date(iso).getTime();

describe("Timezone awareness", () => {
  it("respects America/New_York timezone (UTC-5 in winter)", async () => {
    const clock = new SimulatedClock(NINE_AM_NEW_YORK_AS_UTC);
    const { handler, calls } = trackingHandler({ answered: true, durationMs: SHORT_CALL_MS });

    const campaign = new Campaign(
      makeConfig({ timezone: "America/New_York" }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    // Should dial — it's 09:00 in New York
    expect(calls.length).toBeGreaterThan(0);
  });

  it("does not dial before working hours in the configured timezone", async () => {
    const clock = new SimulatedClock(EIGHT_AM_NEW_YORK_AS_UTC);
    const { handler, calls } = trackingHandler();

    const campaign = new Campaign(
      makeConfig({ timezone: "America/New_York" }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    expect(calls).toHaveLength(0);
  });

  it("falls back to UTC for an invalid timezone string", async () => {
    const clock = new SimulatedClock(NINE_AM_UTC);
    const { handler, calls } = trackingHandler({ answered: true, durationMs: SHORT_CALL_MS });

    const campaign = new Campaign(
      makeConfig({ timezone: "Not/AReal_Zone" }),
      handler,
      clock
    );

    // Should not throw — falls back to UTC and dials at 09:00 UTC
    expect(() => campaign.start()).not.toThrow();
    await flush();
    expect(calls.length).toBeGreaterThan(0);
  });

  it("daily cap resets at midnight in the campaign timezone", async () => {
    const clock = new SimulatedClock(ELEVEN_55_PM_CAIRO_AS_UTC);
    let callCount = 0;

    const handler = () => {
      callCount++;
      return new Promise<{ answered: boolean; durationMs: number }>((resolve) => {
        clock.setTimeout(
          () => resolve({ answered: true, durationMs: SIXTY_MINUTES_MS }),
          SIXTY_MINUTES_MS
        );
      });
    };

    const campaign = new Campaign(
      makeConfig({
        customerList: ["+1", "+2"],
        startTime: "23:00",
        endTime: "23:59",
        maxConcurrentCalls: 1,
        maxDailyMinutes: 60,
        timezone: "Africa/Cairo",
      }),
      handler,
      clock
    );

    campaign.start();
    await flush();

    // Advance 65 minutes — call completes, cap hit, crosses midnight in Cairo
    clock.advance(65 * ONE_MINUTE_MS);
    await flush();

    expect(callCount).toBe(1);

    // Advance to 23:00 Cairo next day to enter working window again
    clock.advance(ELEVEN_PM_CAIRO_NEXT_DAY_AS_UTC - clock.now());
    await flush();

    clock.advance(FIVE_SECONDS_MS);
    await flush();

    expect(callCount).toBe(2);
  });
});
