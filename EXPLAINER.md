n# Call Campaign Simulator — Full Explainer

This document explains every part of the project in plain language: what it does, why each decision was made, how every file fits together, and how every flow works end to end.

---

## Table of Contents

1. [What the project is](#1-what-the-project-is)
2. [The contract — interfaces.ts](#2-the-contract--interfacests)
3. [Project structure at a glance](#3-project-structure-at-a-glance)
4. [Source files explained](#4-source-files-explained)
   - [constants.ts](#41-srcconstantsts)
   - [scheduler.ts](#42-srcschedulerts)
   - [campaign.ts](#43-srccampaignts)
   - [clock.ts](#44-srcclockts)
   - [solution.ts](#45-srcsolutiont)
   - [demo.ts](#46-srcdemots)
5. [Core flows in detail](#5-core-flows-in-detail)
   - [Starting a campaign](#51-starting-a-campaign)
   - [The tick loop](#52-the-tick-loop)
   - [Placing a call](#53-placing-a-call)
   - [Retries](#54-retries)
   - [Working hours enforcement](#55-working-hours-enforcement)
   - [Daily minute cap](#56-daily-minute-cap)
   - [Pause and resume](#57-pause-and-resume)
   - [Completion](#58-completion)
6. [Timezone handling](#6-timezone-handling)
7. [Why IClock — the clock abstraction](#7-why-iclock--the-clock-abstraction)
8. [Constants strategy — no magic numbers](#8-constants-strategy--no-magic-numbers)
9. [Test layer explained](#9-test-layer-explained)
   - [SimulatedClock](#91-simulatedclock)
   - [factories.ts](#92-factoriests)
   - [tests/constants.ts](#93-testsconstantsts)
10. [Test suites — what each one proves](#10-test-suites--what-each-one-proves)
11. [Edge cases and why they matter](#11-edge-cases-and-why-they-matter)
12. [Design decisions and trade-offs](#12-design-decisions-and-trade-offs)

---

## 1. What the project is

A **call campaign simulator** is a system that takes a list of phone numbers and calls them one by one (or several at a time), subject to a set of business rules:

- Only call during configured working hours (e.g. 09:00–17:00).
- Never run more than N calls at the same time.
- Never exceed a daily total of X minutes of call time.
- If a call fails (not answered), retry it up to a cot honour and must not be modified. Understanding it is the foundation for understanding everything else.

### IClock

```typescript
interface IClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
}
```

This is an abstraction over time. Instead of calling `Date.now()` or the global `setTimeout` directly, the campaign always goes through this interface. The reason: tests can inject a fake clock that jumps forward in time instantly, making time-dependent logic fully deterministic and fast. Production code uses `RealClock` which delegates to the real browser/Node APIs.

### CallResult and CallHandler

```typescript
interface CallResult {
  answered: boolean;
  durationMs: number;
}
type CallHandler = (phoneNumber: string) => Promise<CallResult>;
```

A `CallHandler` is a function that simulates placing a call. It receives a phone number and returns a Promise that resolves when the call ends, carrying whether it was answered and how long it lasted. Tests inject handlers that return whatever outcome they need.

### CampaignConfig

The full set of parameters that configure a campaign:

| Field | What it controls |
|---|---|
| `customerList` | The ordered list of phone numbers to call |
| `startTime` / `endTime` | Working window in `HH:mm` format |
| `maxConcurrentCalls` | How many calls can be in-flight simultaneously |
| `maxDailyMinutes` | Total call minutes allowed per calendar day |
| `maxRetries` | How many extra attempts after a failure (default 2) |
| `retryDelayMs` | How long to wait before retrying (default 1 hour) |
| `timezone` | IANA timezone for interpreting times (optional, defaults to UTC) |

### CampaignStatus

A snapshot of the campaign at any moment:

| Field | Meaning |
|---|---|
| `state` | `"idle"`, `"running"`, `"paused"`, or `"completed"` |
| `totalProcessed` | Numbers successfully answered |
| `totalFailed` | Numbers that exhausted all retries without success |
| `activeCalls` | Calls currently in-flight |
| `pendingRetries` | Retries scheduled but not yet dispatched |
| `dailyMinutesUsed` | Minutes consumed today |

### ICampaign

The four public methods the `Campaign` class must implement: `start()`, `pause()`, `resume()`, `getStatus()`.

---

## 3. Project structure at a glance

```
interfaces.ts                    ← The contract. Never modified.
src/
  constants.ts                   ← All named numeric/string constants
  scheduler.ts                   ← Pure timezone-aware time logic
  campaign.ts                    ← The Campaign state machine
  clock.ts                       ← RealClock for production use
  solution.ts                    ← Entry point: re-exports Campaign
  demo.ts                        ← Runnable end-to-end simulation
tests/
  constants.ts                   ← All test timestamps, durations, limits
  helpers/
    SimulatedClock.ts            ← Deterministic fake clock for tests
    factories.ts                 ← Config and handler builder functions
  campaign.lifecycle.test.ts
  campaign.concurrency.test.ts
  campaign.retries.test.ts
  campaign.workinghours.test.ts
  campaign.dailycap.test.ts
  campaign.timezone.test.ts
  campaign.pause.test.ts
  campaign.status.test.ts
  campaign.edgecases.test.ts
```

The separation between `src/` and `tests/` is clean. Nothing in `src/` knows about tests. Nothing in `tests/` contains business logic — it only exercises the public API.

---

## 4. Source files explained

### 4.1 src/constants.ts

```typescript
export const MS_PER_MINUTE = 60_000;
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_RETRY_DELAY_MS = 3_600_000;
export const DEFAULT_TIMEZONE = "UTC";
```

Every number that appears in the production code lives here with a name that explains what it means. This prevents "magic numbers" — raw literals scattered through the code that force a reader to guess their meaning. When a value needs to change (e.g. the default retry delay), there is exactly one place to change it.

`MS_PER_MINUTE` is used in `campaign.ts` to convert call duration from milliseconds to minutes when accumulating `dailyMinutesUsed`. Without the constant, the code would read `result.durationMs / 60_000` — the `60_000` is meaningful but silent. With the constant it reads `result.durationMs / MS_PER_MINUTE` — self-documenting.

### 4.2 src/scheduler.ts

`Scheduler` is a **pure, stateless utility class**. It has no mutable state after construction and never touches the clock. It receives raw millisecond timestamps as plain numbers and answers two questions:

1. Is this timestamp inside the working window?
2. How many milliseconds until the next window / midnight?

It uses [Luxon](https://moment.github.io/luxon/) for all date/time arithmetic. Luxon was chosen over the built-in `Date` because it has first-class IANA timezone support and immutable, wall-clock-aware arithmetic — critical for DST correctness.

**Constructor:**
```typescript
constructor(startTime: string, endTime: string, timezone?: string)
```
- Parses `"HH:mm"` strings into hour/minute integers.
- Validates the timezone string by attempting `DateTime.now().setZone(candidate)`. If Luxon reports the result as invalid, it falls back to `DEFAULT_TIMEZONE` ("UTC"). This means an invalid timezone never crashes the campaign — it silently degrades to UTC.

**`isWithinWorkingHours(nowMs)`:**
Converts the timestamp to a `DateTime` in the campaign timezone, extracts the hour and minute, converts both the current time and the window boundaries to "minutes since midnight", and checks if the current value falls in `[start, end)`. The half-open interval means a call at exactly `endTime` is not allowed.

**`msUntilNextWindow(nowMs)`:**
If already inside the window, returns 0. Otherwise, constructs a `DateTime` for today's `startTime` in the campaign timezone. If that moment has already passed (i.e. we're after the window today), it adds one day using Luxon's `.plus({ days: 1 })` — which is wall-clock arithmetic, so it correctly handles DST. Returns the difference in milliseconds.

**`msUntilMidnight(nowMs)`:**
Constructs the start of the next calendar day in the campaign timezone using `.plus({ days: 1 }).startOf("day")`. Returns the difference. This is used to schedule the daily-cap reset timer.

**`calendarDay(nowMs)`:**
Returns a `"YYYY-MM-DD"` string in the campaign timezone. Used by `Campaign` to detect when the calendar day has changed and reset `dailyMinutesUsed`.

**Why keep Scheduler separate from Campaign?**
Because it has no dependencies on state, timers, or call logic. It can be tested in complete isolation by passing raw numbers. It also makes `Campaign` easier to read — all the date math is hidden behind a clean interface.

### 4.3 src/campaign.ts

This is the heart of the project. `Campaign` implements `ICampaign` and is a **state machine** with four states:

```
idle ──start()──► running ◄──resume()──► paused
                     │
               (all work done)
                     ▼
                 completed
```

**Private state fields:**

| Field | Type | Purpose |
|---|---|---|
| `state` | `CampaignState` | Current lifecycle state |
| `nextIndex` | `number` | Index of the next undialed number in `customerList` |
| `retryQueue` | `RetryEntry[]` | Numbers waiting for a retry, each with a `notBefore` timestamp |
| `activeCalls` | `number` | Count of currently in-flight calls |
| `totalProcessed` | `number` | Successfully answered numbers |
| `totalFailed` | `number` | Numbers that exhausted all retries |
| `dailyMinutesUsed` | `number` | Accumulated call minutes today |
| `currentDay` | `string` | `"YYYY-MM-DD"` of the last known calendar day |
| `pendingTimers` | `Set<number>` | IDs of all armed timers, so they can be cancelled on pause |

**Constructor:**
Applies defaults for `maxRetries` and `retryDelayMs` using the nullish coalescing operator (`??`), so callers that omit them get the spec-defined defaults. Creates a `Scheduler` instance from the config's time fields.

**`start()`:**
Guards against being called twice (`if (this.state !== "idle") return`). Sets state to `"running"`, records the current calendar day, then calls `_tick()` to begin work immediately.

**`pause()`:**
Guards against being called when not running. Sets state to `"paused"` and calls `_clearAllTimers()` — this cancels every pending wake-up timer (next-window timer, midnight timer, retry timer). Active calls are NOT cancelled; they are allowed to finish naturally. When they do, `_tick()` will be called but will bail immediately because state is `"paused"`.

**`resume()`:**
Guards against being called when not paused. Sets state to `"running"` and calls `_tick()` to immediately re-evaluate what work can be done.

**`getStatus()`:**
Returns a plain object snapshot. It reads directly from the private fields — no computation, no side effects. Safe to call at any time from any state.

### 4.4 src/clock.ts

`RealClock` is a thin wrapper that satisfies `IClock` using the real Node.js/browser APIs:

```typescript
now()           → Date.now()
setTimeout()    → global setTimeout (cast to number)
clearTimeout()  → global clearTimeout
```

It exists so that production code (like `demo.ts`) can construct a `Campaign` with a real clock without any special setup. Tests never use this class — they always inject `SimulatedClock`.

### 4.5 src/solution.ts

```typescript
export { Campaign } from "./campaign";
```

This is the required entry point specified by the task. Tests import `Campaign` from `"./src/solution"`. Having this indirection means the internal file structure can change without breaking the import contract.

### 4.6 src/demo.ts

A self-contained runnable simulation. It defines its own minimal `SimulatedClock` (simpler than the test version — no `advance()` or `driveUntil()`), creates a `Campaign` with 10 numbers, and drives it by calling `clock.tick()` in a loop, yielding to the microtask queue with `await Promise.resolve()` after each tick so that Promise `.then()` callbacks (call completions) can run before the next timer fires.

All configuration values in the demo are named constants (`DEMO_MAX_CONCURRENT`, `DEMO_RETRY_DELAY_MS`, etc.) rather than inline literals, keeping the code readable and the numbers traceable.

The demo outputs the final `CampaignStatus` and the total simulated time elapsed in minutes.

---

## 5. Core flows in detail

### 5.1 Starting a campaign

```
campaign.start()
  │
  ├─ guard: state must be "idle" → else return
  ├─ state = "running"
  ├─ currentDay = scheduler.calendarDay(clock.now())
  └─ _tick()
```

Recording `currentDay` at start time is important: it seeds the day-rollover detection. Without it, the first call to `_checkDayRollover()` would compare against an empty string and always think a new day had started, incorrectly resetting `dailyMinutesUsed` to 0.

### 5.2 The tick loop

`_tick()` is the single scheduling method. It is re-entrant — it can be called from multiple places and always does the right thing based on current state. Here is the full decision tree:

```
_tick()
  │
  ├─ 1. state !== "running"?
  │      └─ return immediately (paused or completed)
  │
  ├─ 2. _checkDayRollover(now)
  │      └─ if calendar day changed → dailyMinutesUsed = 0
  │
  ├─ 3. isWithinWorkingHours(now)?
  │      └─ NO → arm timer for msUntilNextWindow(now), return
  │
  ├─ 4. dailyMinutesUsed >= maxDailyMinutes?
  │      └─ YES → arm timer for msUntilMidnight(now), return
  │
  └─ 5. while activeCalls < maxConcurrentCalls:
           │
           ├─ _nextWorkItem(now) returns null?
           │      └─ break (nothing to do)
           │
           ├─ _nextWorkItem returns { type: "wait", delayMs }?
           │      └─ arm timer for delayMs, break
           │
           └─ _nextWorkItem returns { type: "call", phoneNumber, retriesLeft }?
                  └─ _dial(phoneNumber, retriesLeft)
                     (activeCalls++ happens inside _dial)
        │
        └─ _checkCompletion()
```

Every path that cannot do work right now arms a timer to wake up at the earliest moment when work might be possible again. This means the campaign is always either actively dialing or sleeping until the next opportunity — it never polls.

### 5.3 Placing a call

```typescript
private _dial(phoneNumber: string, retriesLeft: number): void {
  this.activeCalls++;

  this.callHandler(phoneNumber).then((result) => {
    this.activeCalls--;
    this.dailyMinutesUsed += result.durationMs / MS_PER_MINUTE;

    if (result.answered) {
      this.totalProcessed++;
    } else if (retriesLeft > 0) {
      const notBefore = this.clock.now() + this.config.retryDelayMs;
      this.retryQueue.push({ phoneNumber, retriesLeft: retriesLeft - 1, notBefore });
      this._armTimer(this.config.retryDelayMs, () => this._tick());
    } else {
      this.totalFailed++;
    }

    this._tick(); // slot freed — try to fill it
  });
}
```

Key points:
- `activeCalls` is incremented synchronously before the async call starts, so the concurrency limit is enforced immediately.
- Duration is accumulated regardless of `answered` — an unanswered call still occupied the line.
- `retriesLeft` is passed by value through the call chain. Each retry decrements it by 1. When it reaches 0, the number is permanently failed.
- The `.then()` callback always ends with `_tick()`, which re-evaluates what to do next with the freed slot.

### 5.4 Retries

When a call fails and `retriesLeft > 0`, a `RetryEntry` is pushed onto `retryQueue`:

```typescript
interface RetryEntry {
  phoneNumber: string;
  retriesLeft: number;  // how many more attempts remain after this retry
  notBefore: number;    // clock.now() + retryDelayMs — earliest dispatch time
}
```

A timer is also armed for `retryDelayMs` so `_tick()` is called when the retry becomes due.

Inside `_nextWorkItem()`, the retry queue is scanned for the earliest `notBefore`. If that entry's `notBefore <= now`, it is removed from the queue and returned as the next call. If it is not yet due but a fresh number exists, the fresh number is returned instead (keeping slots productive). If only not-yet-due retries remain, a `{ type: "wait" }` result is returned and a timer is armed.

This means retries never block fresh numbers from being dialed, but they do take priority over fresh numbers once they become due.

### 5.5 Working hours enforcement

On every `_tick()`, after the day-rollover check, the scheduler is asked:

```typescript
if (!this.scheduler.isWithinWorkingHours(now)) {
  const delay = this.scheduler.msUntilNextWindow(now);
  this._armTimer(delay, () => this._tick());
  return;
}
```

If outside the window, a single timer is armed for exactly when the next window opens, and `_tick()` returns without dialing anything. When the timer fires, `_tick()` is called again and the check passes.

This means the campaign is completely dormant outside working hours — no polling, no busy-waiting.

### 5.6 Daily minute cap

After the working-hours check:

```typescript
if (this.dailyMinutesUsed >= this.config.maxDailyMinutes) {
  const delay = this.scheduler.msUntilMidnight(now);
  this._armTimer(delay, () => this._tick());
  return;
}
```

If the cap is hit, a timer is armed for midnight in the campaign timezone. At midnight, `_checkDayRollover()` detects the new calendar day, resets `dailyMinutesUsed` to 0, and the cap check passes.

The cap is a guard on *starting* new calls. A call that is already in-flight when the cap is crossed is not aborted. This is intentional — aborting a live call mid-conversation would be a worse experience than a small overage.

### 5.7 Pause and resume

**Pausing:**
```typescript
pause(): void {
  if (this.state !== "running") return;
  this.state = "paused";
  this._clearAllTimers();
}
```

All pending timers (next-window, midnight, retry) are cancelled. Active calls are not touched — they continue to completion. When they complete, their `.then()` callback calls `_tick()`, which immediately returns because `state !== "running"`.

**Resuming:**
```typescript
resume(): void {
  if (this.state !== "paused") return;
  this.state = "running";
  this._tick();
}
```

`_tick()` is called immediately. It re-evaluates the full decision tree: checks working hours, checks the cap, dispatches any overdue retries, fills concurrency slots.

**What happens to retries scheduled before a pause?**
The retry entry stays in `retryQueue`. The timer that was armed for it was cancelled by `_clearAllTimers()`. When `resume()` calls `_tick()`, `_nextWorkItem()` finds the retry entry. If `notBefore <= now` (the delay has already passed), it is dispatched immediately. If not, a new timer is armed for the remaining delay.

### 5.8 Completion

After filling concurrency slots, `_checkCompletion()` is called:

```typescript
private _checkCompletion(): void {
  const allDialed = this.nextIndex >= this.config.customerList.length;
  const noRetries = this.retryQueue.length === 0;
  const noActive = this.activeCalls === 0;

  if (allDialed && noRetries && noActive) {
    this.state = "completed";
    this._clearAllTimers();
  }
}
```

All three conditions must be true simultaneously:
- Every number has been dialed at least once (`allDialed`).
- No numbers are waiting for a retry (`noRetries`).
- No calls are currently in-flight (`noActive`).

When completed, all remaining timers are cancelled (there should be none, but this is a safety measure).

---

## 6. Timezone handling

The `timezone` field in `CampaignConfig` is an IANA timezone string like `"America/New_York"` or `"Africa/Cairo"`. When provided, it changes three things:

1. `startTime` and `endTime` are interpreted as local times in that timezone, not UTC.
2. The daily minute cap resets at midnight in that timezone, not UTC midnight.
3. The calendar day used for rollover detection is the local date in that timezone.

**Why this matters in production:**
If a campaign is configured for 09:00–17:00 and the server runs in UTC but the customers are in New York (UTC-5), without timezone support the campaign would call from 09:00–17:00 UTC, which is 04:00–12:00 New York time — waking people up at 4am. With timezone support, the campaign correctly calls from 14:00–22:00 UTC (09:00–17:00 New York time).

**How it works technically:**
`Scheduler` uses Luxon's `DateTime.fromMillis(nowMs, { zone: this.tz })` to convert any UTC timestamp into the local time in the campaign timezone. All comparisons (is it within working hours? what day is it?) are done against this local representation.

**DST transitions:**
When clocks "spring forward" (e.g. 02:00 becomes 03:00), the working window on that day is one hour shorter in UTC terms. Luxon's `.set({ hour, minute })` and `.plus({ days: 1 })` operate on wall-clock time, so the window always starts and ends at the configured local time regardless of the UTC offset. This is the correct behaviour — the campaign respects local business hours.

**Invalid timezone strings:**
In the `Scheduler` constructor:
```typescript
const candidate = timezone ?? DEFAULT_TIMEZONE;
this.tz = DateTime.now().setZone(candidate).isValid ? candidate : DEFAULT_TIMEZONE;
```
If Luxon cannot parse the timezone string, `isValid` is false and the scheduler falls back to UTC. The campaign continues normally. This is a deliberate soft failure — crashing on a bad timezone string would be worse than silently using UTC.

---

## 7. Why IClock — the clock abstraction

The `IClock` interface is the most important architectural decision in the project. Here is why it exists.

**The problem with real time in tests:**
If `Campaign` called `Date.now()` and `setTimeout()` directly, testing it would require:
- Waiting real seconds/minutes/hours for timers to fire.
- Tests that are slow, flaky, and dependent on system time.
- No way to test "what happens at midnight" without waiting until midnight.

**The solution — dependency injection:**
By accepting an `IClock` in the constructor, `Campaign` delegates all time operations to whatever object is passed in. In production, that is `RealClock`. In tests, that is `SimulatedClock`, which can jump forward in time instantly.

**The rule:**
`Campaign` never calls `Date.now()`, `setTimeout()`, or `setInterval()` directly. Every time-related operation goes through `this.clock`. This is enforced by code review and verified by the fact that the test suite passes with a completely fake clock.

---

## 8. Constants strategy — no magic numbers

A "magic number" is a raw numeric literal in code whose meaning is not obvious from context. For example:

```typescript
// Bad — what does 60_000 mean here?
this.dailyMinutesUsed += result.durationMs / 60_000;

// Good — the name explains the meaning
this.dailyMinutesUsed += result.durationMs / MS_PER_MINUTE;
```

The project has two constants files:

**`src/constants.ts`** — production constants used in `campaign.ts`, `scheduler.ts`, and `demo.ts`:
- `MS_PER_MINUTE = 60_000` — milliseconds in one minute
- `DEFAULT_MAX_RETRIES = 2` — spec-defined default
- `DEFAULT_RETRY_DELAY_MS = 3_600_000` — spec-defined default (1 hour)
- `DEFAULT_TIMEZONE = "UTC"` — fallback timezone

**`tests/constants.ts`** — test-only constants used across all test suites:
- Named timestamps (`NINE_AM_UTC`, `EIGHT_AM_UTC`, `FOUR_58_PM_UTC`, etc.) — fixed UTC millisecond values for specific moments, with names that explain what they represent in the test context.
- Named durations (`SHORT_CALL_MS = 100`, `ONE_MINUTE_MS = 60_000`, `THIRTY_MINUTES_MS`, etc.) — so test code reads like prose.
- Config defaults (`DEFAULT_DAILY_MINUTES`, `DEFAULT_MAX_RETRIES`, `DEFAULT_RETRY_DELAY_MS`) — mirrors the factory defaults so tests that override one value don't need to know the others.
- Simulation limits (`MAX_DRIVE_ITERATIONS = 10_000`, `UNCAPPED_DAILY_MINUTES = 9_999`) — safety valves and "don't care" values with clear names.

The benefit: when a test reads `clock.advance(THIRTY_MINUTES_MS)`, you immediately know what it means. When it reads `clock.advance(1_800_000)`, you have to calculate.

---

## 9. Test layer explained

### 9.1 SimulatedClock

`tests/helpers/SimulatedClock.ts` implements `IClock` with a deterministic, in-memory timer queue.

**Internal structure:**
```typescript
private _now: number;           // current simulated timestamp
private _timers: Map<number, Timer>; // id → { fireAt, callback }
```

**`now()`** — returns `_now`. No side effects.

**`setTimeout(callback, delayMs)`** — stores `{ fireAt: _now + delayMs, callback }` in the map and returns the ID. Does not fire anything yet.

**`clearTimeout(id)`** — removes the timer from the map. If the campaign cancels a timer (e.g. on pause), it simply disappears.

**`tick()`** — finds the timer with the smallest `fireAt`, advances `_now` to that timestamp, removes the timer, and fires its callback. Returns `false` if no timers exist. This is the fundamental "advance time by one event" operation.

**`tickAll()`** — calls `tick()` in a loop until no timers remain. Useful for draining all pending work in one call.

**`advance(ms)`** — fires all timers whose `fireAt <= _now + ms` in chronological order, then sets `_now` to `_now + ms`. This simulates "let N milliseconds pass" and fires everything that would have fired in that window.

**`flush()`** — a standalone exported function: `() => Promise.resolve()`. Yielding to the microtask queue is necessary because `Campaign._dial()` uses `.then()` on the call handler's Promise. When a timer fires and resolves a Promise, the `.then()` callback is queued as a microtask. If we immediately call `tick()` again without yielding, the `.then()` hasn't run yet and the campaign's state hasn't updated. `await flush()` gives the microtask queue a chance to drain.

**`driveUntil(clock, predicate, maxIter)`** — the highest-level helper. It loops: check predicate → tick → flush → repeat. Used in tests that need to run the campaign to completion without manually managing the tick loop. `maxIter` (defaulting to `MAX_DRIVE_ITERATIONS`) prevents infinite loops if a test has a bug that prevents completion.

**Why not just use Jest's fake timers?**
Jest's fake timers work by patching the global `setTimeout`. Since `Campaign` uses `IClock` (not the global), Jest's fake timers would have no effect. The `SimulatedClock` is the correct approach for this architecture.

### 9.2 factories.ts

Factory functions that create test fixtures with sensible defaults, allowing each test to specify only what it cares about.

**`makeConfig(overrides?)`** — returns a `CampaignConfig` with:
- 3 phone numbers (`+1000`, `+1001`, `+1002`)
- Working hours 09:00–17:00 UTC
- `maxConcurrentCalls: 1`
- `maxDailyMinutes: DEFAULT_DAILY_MINUTES` (120)
- `maxRetries: DEFAULT_MAX_RETRIES` (2)
- `retryDelayMs: DEFAULT_RETRY_DELAY_MS` (1 minute)
- `timezone: "UTC"`

Any field can be overridden: `makeConfig({ maxConcurrentCalls: 3, customerList: ["+1", "+2"] })`.

**`alwaysAnswers(durationMs?)`** — a `CallHandler` that always resolves with `{ answered: true, durationMs }`. Default duration is `ONE_SECOND_MS`. Used when the test doesn't care about failures.

**`alwaysFails(durationMs?)`** — a `CallHandler` that always resolves with `{ answered: false, durationMs }`. Default duration is `MEDIUM_CALL_MS`. Used for retry and failure tests.

**`fromResults(results)`** — a `CallHandler` backed by a pre-defined array of `CallResult` objects. Returns them in order. Throws if called more times than results provided. Used when a test needs a specific sequence (e.g. fail twice then succeed).

**`trackingHandler(result?)`** — returns both a `CallHandler` and a `calls` array. Every time the handler is called, the phone number is pushed to `calls`. Used to verify call ordering and count.

### 9.3 tests/constants.ts

All timestamps are pre-computed as millisecond values using `new Date("...").getTime()`. This means the computation happens once at module load time, not inside each test. The names encode the meaning:

- `NINE_AM_UTC` — 09:00 on 2024-01-15 in UTC. The "standard" test start time, inside the default working window.
- `EIGHT_AM_UTC` — 08:00 same day. Before the window.
- `FIVE_30_PM_UTC` — 17:30 same day. After the window.
- `NINE_AM_NEW_YORK_AS_UTC` — 14:00 UTC, which is 09:00 in New York (EST = UTC-5) in January. Used for timezone tests.
- `ELEVEN_55_PM_CAIRO_AS_UTC` — 21:55 UTC, which is 23:55 in Cairo (UTC+2). Used for midnight-rollover timezone tests.

Duration constants follow a naming convention: `SHORT_CALL_MS` (100ms), `MEDIUM_CALL_MS` (500ms), `ONE_SECOND_MS`, `ONE_MINUTE_MS`, `TEN_MINUTES_MS`, etc. Tests that need a "fast" call use `SHORT_CALL_MS` so the simulation completes quickly. Tests that need to measure time accumulation use longer durations.

---

## 10. Test suites — what each one proves

### campaign.lifecycle.test.ts (9 tests)

Verifies the state machine transitions and their guards.

- **starts in idle state** — a freshly constructed campaign has not started yet.
- **transitions to running after start()** — `start()` moves to `"running"`.
- **transitions to paused after pause()** — `pause()` moves to `"paused"`.
- **transitions back to running after resume()** — `resume()` moves back to `"running"`.
- **transitions to completed when all numbers are processed** — drives the campaign to completion and checks the final state.
- **start() is a no-op if already running** — calling `start()` twice does not reset the campaign.
- **pause() is a no-op when idle** — calling `pause()` before `start()` does nothing.
- **resume() is a no-op when not paused** — calling `resume()` while running does nothing.
- **completes immediately for an empty customer list** — a campaign with zero numbers transitions to `"completed"` as soon as `start()` is called.

### campaign.concurrency.test.ts (3 tests)

Verifies that `maxConcurrentCalls` is strictly enforced.

- **never exceeds maxConcurrentCalls** — tracks the peak number of simultaneous active calls across a 5-number campaign with `maxConcurrentCalls: 2`. Asserts peak equals exactly 2.
- **fills slots as calls complete** — with `maxConcurrentCalls: 1`, verifies that numbers are called in order and each call starts only after the previous one finishes.
- **reports activeCalls correctly mid-flight** — manually controls when a call resolves and checks that `activeCalls` is 1 while in-flight and 0 after resolution.

### campaign.retries.test.ts (5 tests)

Verifies retry count, delay, and exhaustion behaviour.

- **retries a failed call up to maxRetries times** — with `maxRetries: 2`, a single always-failing number should be called exactly 3 times (1 original + 2 retries), then counted as `totalFailed`.
- **counts as processed when a retry eventually succeeds** — uses `fromResults` to fail twice then succeed. Verifies `totalProcessed: 1, totalFailed: 0`.
- **respects retryDelayMs before re-dialing** — records the timestamp of each call and verifies the gap between them is at least `retryDelayMs`.
- **pendingRetries reflects scheduled retries** — advances the clock past a call's duration, then checks that `pendingRetries` is 1 before the retry delay has elapsed.
- **does not retry when maxRetries is 0** — a failed call with `maxRetries: 0` is called exactly once and immediately counted as failed.

### campaign.workinghours.test.ts (5 tests)

Verifies that calls are only placed inside the configured time window.

- **does not dial before startTime** — starts at 08:00, verifies no calls are made.
- **does not dial after endTime** — starts at 17:30, verifies no calls are made.
- **starts dialing when clock enters the working window** — starts at 08:59, advances 1 minute to 09:00, verifies calls begin.
- **stops initiating new calls after endTime during a run** — starts at 16:59, advances 2 minutes crossing 17:00, verifies no call was initiated at or after 17:00.
- **resumes automatically the next day** — starts at 17:30, jumps to next day 09:00, verifies calls resume.

### campaign.dailycap.test.ts (3 tests)

Verifies the daily minute cap and its reset.

- **stops initiating calls when daily cap is reached** — each call takes 10 minutes, cap is 15 minutes. After 2 calls (20 minutes total), no more calls should start.
- **resets the daily cap at midnight and resumes** — each call takes 60 minutes, cap is 60. After the first call, advances to next day 09:00 and verifies the second call starts.
- **dailyMinutesUsed reflects accumulated call time** — verifies the reported value matches the actual call duration.

### campaign.timezone.test.ts (4 tests)

Verifies IANA timezone support.

- **respects America/New_York timezone** — clock is set to 14:00 UTC (= 09:00 New York in January). Verifies calls start immediately.
- **does not dial before working hours in the configured timezone** — clock is set to 13:00 UTC (= 08:00 New York). Verifies no calls.
- **falls back to UTC for an invalid timezone string** — passes `"Not/AReal_Zone"`, verifies no exception and that the campaign works in UTC.
- **daily cap resets at midnight in the campaign timezone** — uses `Africa/Cairo` (UTC+2). Sets clock to 23:55 Cairo, runs a 60-minute call that crosses midnight, verifies the cap resets and the second call runs the next day.

### campaign.pause.test.ts (4 tests)

Verifies pause/resume behaviour in detail.

- **no new calls are initiated while paused** — pauses after the first call starts, advances time, verifies only 1 call was ever made.
- **resumes dialing after resume()** — pauses, advances, resumes, verifies the second call starts.
- **active calls complete normally while paused** — verifies that a call in-flight when `pause()` is called still resolves and `activeCalls` drops to 0.
- **completes after resume when all work was done during pause** — the only call finishes while paused; on `resume()` the campaign should immediately transition to `"completed"`.

### campaign.status.test.ts (8 tests)

Verifies `getStatus()` invariants across the full lifecycle.

- **totalProcessed + totalFailed equals customerList length on completion** — the fundamental accounting invariant: every number ends up in exactly one bucket.
- **activeCalls is 0 when completed** — no in-flight calls remain after completion.
- **pendingRetries is 0 when completed** — no scheduled retries remain after completion.
- **state is completed after all numbers fail all retries** — all-failure scenario still reaches `"completed"`.
- **getStatus() is callable at any lifecycle stage without throwing** — verifies the method is safe to call from idle, running, paused, and completed states.
- **dailyMinutesUsed accumulates across multiple calls** — 3 calls × 10 minutes = 30 minutes total.
- **pause() on a completed campaign is a no-op** — calling `pause()` after completion does not change state.
- **numbers are called in customerList order** — with `maxConcurrentCalls: 1`, the call order matches the list order exactly.
- **dailyMinutesUsed resets to 0 after day rollover** — advances past midnight and verifies the counter resets.

### campaign.edgecases.test.ts (8 tests)

Verifies ambiguous, conflicting, or unusual scenarios.

- **handles a single number that always fails** — exhausts all retries, ends in `totalFailed: 1`.
- **retry scheduled during pause fires correctly after resume** — pauses after a failure, advances past the retry delay, resumes, verifies the retry is dispatched.
- **processes all numbers in a large list** — 50 numbers with `maxConcurrentCalls: 5`, verifies all 50 are processed.
- **duration of unanswered calls still counts toward daily cap** — a 30-minute unanswered call should add 30 minutes to `dailyMinutesUsed`.
- **campaign with maxConcurrentCalls=3 and 3 numbers completes in one batch** — all 3 calls start at the same simulated timestamp.
- **maxConcurrentCalls=0 — campaign never dials and stays running** — a misconfigured campaign with 0 slots never dials and never completes.
- **retry due outside working hours is dispatched when window reopens** — a retry scheduled for 17:08 (after the 17:00 window closes) is correctly deferred to the next day's 09:00 window.
- **multiple numbers with mixed outcomes — correct totals** — alternating success/failure with `maxRetries: 0` produces correct `totalProcessed` and `totalFailed` counts.

---

## 11. Edge cases and why they matter

### Retry due outside working hours

**Scenario:** A call fails at 16:58. The retry delay is 10 minutes, so the retry is scheduled for 17:08. But the working window closes at 17:00.

**What happens:** The retry timer fires at 17:08. `_tick()` is called. The working-hours check fails (17:08 is outside the window). A new timer is armed for the next day's 09:00. The retry entry stays in `retryQueue`. At 09:00 the next day, `_tick()` is called again, the working-hours check passes, and `_nextWorkItem()` finds the overdue retry and dispatches it.

**Why it matters:** Without this handling, the retry would either be silently dropped or would call outside working hours — both are wrong.

### Retry delay spans midnight

**Scenario:** A call fails at 23:50. The retry delay is 20 minutes, so the retry is scheduled for 00:10 the next day. The daily cap was hit today.

**What happens:** At 00:10, the retry timer fires. `_tick()` is called. `_checkDayRollover()` detects the new calendar day and resets `dailyMinutesUsed` to 0. The cap check passes. The retry is dispatched.

**Why it matters:** Without the day-rollover check at the start of every `_tick()`, the cap would not reset and the retry would be blocked until the midnight timer fired — but the midnight timer was already cancelled when the cap was hit.

### maxConcurrentCalls = 0

**Scenario:** A campaign is configured with `maxConcurrentCalls: 0`.

**What happens:** The `while (activeCalls < maxConcurrentCalls)` loop never executes (0 < 0 is false). `_checkCompletion()` is called but `activeCalls === 0` is true while `allDialed` is false, so it does not complete. The campaign stays in `"running"` state indefinitely.

**Why it matters:** This is a misconfiguration. The campaign does not crash — it simply never makes progress. The test documents this behaviour so it is understood and expected.

### Empty customer list

**Scenario:** `customerList: []`.

**What happens:** `start()` calls `_tick()`. The working-hours and cap checks pass. The `while` loop calls `_nextWorkItem()`, which finds `nextIndex (0) >= customerList.length (0)` and returns `null`. The loop breaks. `_checkCompletion()` finds `allDialed: true, noRetries: true, noActive: true` and transitions to `"completed"`.

**Why it matters:** A campaign with no numbers should complete immediately, not hang.

### Call completes after pause

**Scenario:** A call is in-flight when `pause()` is called.

**What happens:** `pause()` sets state to `"paused"` and cancels all pending timers. The in-flight call's Promise is not affected — it will still resolve when the `CallHandler` resolves it. When it does, the `.then()` callback runs: `activeCalls--`, duration is accumulated, and `_tick()` is called. `_tick()` immediately returns because `state !== "running"`. The slot is freed but no new call is started.

**Why it matters:** Pausing should not abort active calls — that would be rude to the person on the other end of the line.

### DST transition

**Scenario:** The campaign timezone is `"America/New_York"`. On the day clocks spring forward, 02:00 becomes 03:00, so there are only 23 hours in that day.

**What happens:** `Scheduler.msUntilNextWindow()` uses Luxon's `.set({ hour: 9, minute: 0 })` to find today's 09:00 in New York. Luxon handles the DST gap correctly — if 09:00 doesn't exist (which it doesn't during the spring-forward gap, but 09:00 is after the gap so it's fine), Luxon adjusts. The working window on that day is still 09:00–17:00 local time, just one hour shorter in UTC terms.

**Why it matters:** A naive implementation using UTC arithmetic would compute the wrong window boundaries on DST transition days, potentially calling outside business hours.

---

## 12. Design decisions and trade-offs

### Single `_tick()` method vs. multiple schedulers

**Decision:** All scheduling logic lives in one re-entrant `_tick()` method.

**Why:** Having a single entry point for "what should I do next?" makes the flow easy to trace. Every event (call complete, timer fire, resume) ends with `_tick()`. There is no risk of two different code paths making conflicting decisions about what to dial next.

**Trade-off:** `_tick()` is called frequently (after every call completion). This is fine because it is synchronous and fast — it just reads state and either arms a timer or calls `_dial()`.

### Retry queue as a flat array vs. a priority queue

**Decision:** `retryQueue` is a plain array. The earliest entry is found by a linear scan.

**Why:** In practice, `maxRetries` is small (2 by default) and `customerList` is at most a few hundred numbers. The retry queue will rarely have more than a handful of entries. A linear scan over 10 entries is negligible.

**Trade-off:** For very large lists with many concurrent failures, a min-heap would be more efficient. This is a reasonable trade-off for the scale described in the task.

### Soft daily cap (no mid-call abort)

**Decision:** The daily cap prevents starting new calls but does not abort in-flight calls.

**Why:** Aborting a live call mid-conversation is a worse user experience than a small overage. The cap is a business constraint on total usage, not a hard technical limit.

**Trade-off:** `dailyMinutesUsed` can exceed `maxDailyMinutes` by up to one call's duration. This is documented as an assumption.

### Luxon over date-fns-tz

**Decision:** Luxon was chosen for timezone handling.

**Why:** Luxon has a cleaner API for the specific operations needed: `DateTime.fromMillis()` with a zone, `.set()` for wall-clock time manipulation, `.plus({ days: 1 })` for DST-safe day arithmetic, and `.startOf("day")` for midnight calculation. It is also immutable, which prevents accidental mutation bugs.

**Trade-off:** Luxon adds ~70KB to the bundle. For a server-side Node.js application this is irrelevant.

### No EventEmitter / observable pattern

**Decision:** The campaign exposes only `getStatus()` for observability — no events or callbacks.

**Why:** The task specified `getStatus()` as the observation mechanism. Adding an event system would be over-engineering for the stated requirements.

**Trade-off:** Callers must poll `getStatus()` to observe progress. In a real system, an event-based approach would be preferable.
