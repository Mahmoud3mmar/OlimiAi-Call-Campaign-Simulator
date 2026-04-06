/**
 * Scheduler — timezone-aware working-hours and daily-cap logic.
 *
 * Responsibilities:
 *  - Parse "HH:mm" start/end times in a given IANA timezone (defaults to UTC).
 *  - Determine whether the current moment is inside the working window.
 *  - Calculate how many ms until the next working window opens.
 *  - Determine the ms until midnight (for daily-cap reset) in the campaign timezone.
 *
 * The scheduler never touches the clock directly; it receives timestamps as
 * plain numbers so it stays pure and trivially testable.
 */

import { DateTime } from "luxon";
import { DEFAULT_TIMEZONE } from "./constants";

export class Scheduler {
  private readonly tz: string;
  private readonly startHour: number;
  private readonly startMinute: number;
  private readonly endHour: number;
  private readonly endMinute: number;

  constructor(startTime: string, endTime: string, timezone?: string) {
    // Validate and fall back to UTC for unknown/invalid zones
    const candidate = timezone ?? DEFAULT_TIMEZONE;
    this.tz = DateTime.now().setZone(candidate).isValid ? candidate : DEFAULT_TIMEZONE;

    [this.startHour, this.startMinute] = Scheduler.parseHHmm(startTime);
    [this.endHour, this.endMinute] = Scheduler.parseHHmm(endTime);
  }

  /** True when `nowMs` falls inside [startTime, endTime) in the campaign timezone. */
  isWithinWorkingHours(nowMs: number): boolean {
    const dt = DateTime.fromMillis(nowMs, { zone: this.tz });
    const startMinutes = this.startHour * 60 + this.startMinute;
    const endMinutes = this.endHour * 60 + this.endMinute;
    const currentMinutes = dt.hour * 60 + dt.minute;
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }

  /**
   * Returns the number of milliseconds from `nowMs` until the next working
   * window opens. Returns 0 if already inside the window.
   *
   * Handles DST: uses Luxon's wall-clock arithmetic so the window is always
   * anchored to the configured HH:mm regardless of offset changes.
   */
  msUntilNextWindow(nowMs: number): number {
    if (this.isWithinWorkingHours(nowMs)) return 0;

    const dt = DateTime.fromMillis(nowMs, { zone: this.tz });

    // Try today's start time first
    let candidate = dt.set({
      hour: this.startHour,
      minute: this.startMinute,
      second: 0,
      millisecond: 0,
    });

    // If today's window has already passed, move to tomorrow
    if (candidate.toMillis() <= nowMs) {
      candidate = candidate.plus({ days: 1 });
    }

    return candidate.toMillis() - nowMs;
  }

  /**
   * Returns ms from `nowMs` until midnight in the campaign timezone.
   * Used to schedule the daily-cap reset.
   */
  msUntilMidnight(nowMs: number): number {
    const dt = DateTime.fromMillis(nowMs, { zone: this.tz });
    const midnight = dt.plus({ days: 1 }).startOf("day");
    return midnight.toMillis() - nowMs;
  }

  /**
   * Returns the calendar-day string "YYYY-MM-DD" in the campaign timezone.
   * Used to detect day rollovers for the daily-cap reset.
   */
  calendarDay(nowMs: number): string {
    return DateTime.fromMillis(nowMs, { zone: this.tz }).toISODate() ?? "";
  }

  private static parseHHmm(value: string): [number, number] {
    const parts = value.split(":").map(Number);
    if (parts.length !== 2 || parts.some(isNaN)) {
      throw new Error(`Invalid time format "${value}". Expected "HH:mm".`);
    }
    return [parts[0], parts[1]];
  }
}
