/**
 * Test-wide constants.
 * Shared timestamps, durations, and limits used across test suites.
 */

// ---------------------------------------------------------------------------
// Timestamps
// ---------------------------------------------------------------------------

/** A fixed Monday at 09:00 UTC — inside the default working window. */
export const NINE_AM_UTC = new Date("2024-01-15T09:00:00.000Z").getTime();

/** Same day at 08:00 UTC — one hour before the default window opens. */
export const EIGHT_AM_UTC = new Date("2024-01-15T08:00:00.000Z").getTime();

/** Same day at 08:59 UTC — one minute before the default window opens. */
export const EIGHT_59_AM_UTC = new Date("2024-01-15T08:59:00.000Z").getTime();

/** Same day at 16:58 UTC — two minutes before the default window closes. */
export const FOUR_58_PM_UTC = new Date("2024-01-15T16:58:00.000Z").getTime();

/** Same day at 16:59 UTC — one minute before the default window closes. */
export const FOUR_59_PM_UTC = new Date("2024-01-15T16:59:00.000Z").getTime();

/** Same day at 17:00 UTC — exactly when the default window closes. */
export const FIVE_PM_UTC = new Date("2024-01-15T17:00:00.000Z").getTime();

/** Same day at 17:30 UTC — outside the default working window. */
export const FIVE_30_PM_UTC = new Date("2024-01-15T17:30:00.000Z").getTime();

/** Next day at 09:00 UTC — used for day-rollover tests. */
export const NINE_AM_UTC_NEXT_DAY = new Date("2024-01-16T09:00:00.000Z").getTime();

/** 09:00 New York (EST = UTC-5) expressed as UTC — 14:00 UTC in January. */
export const NINE_AM_NEW_YORK_AS_UTC = new Date("2024-01-15T14:00:00.000Z").getTime();

/** 08:00 New York (EST = UTC-5) expressed as UTC — 13:00 UTC in January. */
export const EIGHT_AM_NEW_YORK_AS_UTC = new Date("2024-01-15T13:00:00.000Z").getTime();

/** 23:55 Cairo (UTC+2) expressed as UTC — 21:55 UTC. Used for midnight-rollover tests. */
export const ELEVEN_55_PM_CAIRO_AS_UTC = new Date("2024-01-15T21:55:00.000Z").getTime();

/** 23:00 Cairo next day expressed as UTC — 21:00 UTC. */
export const ELEVEN_PM_CAIRO_NEXT_DAY_AS_UTC = new Date("2024-01-16T21:00:00.000Z").getTime();

// ---------------------------------------------------------------------------
// Durations (milliseconds)
// ---------------------------------------------------------------------------

/** A short call duration used in fast-completing tests. */
export const SHORT_CALL_MS = 100;

/** A medium call duration (500 ms simulated). */
export const MEDIUM_CALL_MS = 500;

/** A 1-second simulated call. */
export const ONE_SECOND_MS = 1_000;

/** A 2-second simulated call. */
export const TWO_SECONDS_MS = 2_000;

/** Five seconds — used as a short retry delay in tests. */
export const FIVE_SECONDS_MS = 5_000;

/** Ten seconds — used as a medium retry delay in tests. */
export const TEN_SECONDS_MS = 10_000;

/** One minute in milliseconds. */
export const ONE_MINUTE_MS = 60_000;

/** Five minutes in milliseconds. */
export const FIVE_MINUTES_MS = 5 * ONE_MINUTE_MS;

/** Ten minutes in milliseconds. */
export const TEN_MINUTES_MS = 10 * ONE_MINUTE_MS;

/** Thirty minutes in milliseconds. */
export const THIRTY_MINUTES_MS = 30 * ONE_MINUTE_MS;

/** Sixty minutes in milliseconds. */
export const SIXTY_MINUTES_MS = 60 * ONE_MINUTE_MS;

// ---------------------------------------------------------------------------
// Default config values (mirrors makeConfig defaults)
// ---------------------------------------------------------------------------

/** Default daily minute cap used in makeConfig. */
export const DEFAULT_DAILY_MINUTES = 120;

/** Default retry delay used in makeConfig (1 minute simulated). */
export const DEFAULT_RETRY_DELAY_MS = ONE_MINUTE_MS;

/** Default max retries used in makeConfig. */
export const DEFAULT_MAX_RETRIES = 2;

// ---------------------------------------------------------------------------
// Simulation limits
// ---------------------------------------------------------------------------

/** Maximum iterations for driveUntil — prevents infinite loops in tests. */
export const MAX_DRIVE_ITERATIONS = 10_000;

/** A large daily cap that effectively disables the cap in tests that don't care about it. */
export const UNCAPPED_DAILY_MINUTES = 9_999;
