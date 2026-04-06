import { CampaignConfig, CallHandler, CallResult } from "../../interfaces";
import {
  DEFAULT_DAILY_MINUTES,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  ONE_SECOND_MS,
  MEDIUM_CALL_MS,
} from "../constants";

/** Minimal valid config — override only what the test cares about. */
export function makeConfig(overrides: Partial<CampaignConfig> = {}): CampaignConfig {
  return {
    customerList: ["+1000", "+1001", "+1002"],
    startTime: "09:00",
    endTime: "17:00",
    maxConcurrentCalls: 1,
    maxDailyMinutes: DEFAULT_DAILY_MINUTES,
    maxRetries: DEFAULT_MAX_RETRIES,
    retryDelayMs: DEFAULT_RETRY_DELAY_MS,
    timezone: "UTC",
    ...overrides,
  };
}

/** A call handler where every call is answered after `durationMs`. */
export function alwaysAnswers(durationMs = ONE_SECOND_MS): CallHandler {
  return () => Promise.resolve({ answered: true, durationMs });
}

/** A call handler where every call fails (not answered) after `durationMs`. */
export function alwaysFails(durationMs = MEDIUM_CALL_MS): CallHandler {
  return () => Promise.resolve({ answered: false, durationMs });
}

/**
 * A call handler backed by a queue of pre-defined results.
 * Throws if called more times than results provided.
 */
export function fromResults(results: CallResult[]): CallHandler {
  let i = 0;
  return () => {
    if (i >= results.length) throw new Error("CallHandler called more times than expected");
    return Promise.resolve(results[i++]);
  };
}

/** Tracks which numbers were called and in what order. */
export function trackingHandler(
  result: CallResult = { answered: true, durationMs: ONE_SECOND_MS }
): { handler: CallHandler; calls: string[] } {
  const calls: string[] = [];
  const handler: CallHandler = (num) => {
    calls.push(num);
    return Promise.resolve(result);
  };
  return { handler, calls };
}
