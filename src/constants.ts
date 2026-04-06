/**
 * Application-wide constants.
 * All magic numbers used in campaign logic live here.
 */

/** Milliseconds in one minute — used to convert call duration to minutes. */
export const MS_PER_MINUTE = 60_000;

/** Default maximum retry attempts per failed call (per interface spec). */
export const DEFAULT_MAX_RETRIES = 2;

/** Default delay before retrying a failed call in ms (1 hour, per interface spec). */
export const DEFAULT_RETRY_DELAY_MS = 3_600_000;

/** Fallback timezone when none is provided or the provided value is invalid. */
export const DEFAULT_TIMEZONE = "UTC";
