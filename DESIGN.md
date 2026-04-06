# Design Document — Call Campaign Simulator

## Architecture

The solution is organised into three focused modules:

### `Scheduler` (`src/scheduler.ts`)

A pure, stateless utility that answers two questions:
- Is timestamp `T` inside the working window?
- How many milliseconds until the next window / midnight?

It wraps [Luxon](https://moment.github.io/luxon/) for IANA timezone support and wall-clock arithmetic. It never touches `IClock` — it only converts raw millisecond timestamps, making it trivially unit-testable without any clock injection.

### `Campaign` (`src/campaign.ts`)

Implements `ICampaign`. It is a **state machine** with four states:

```
idle ──start()──► running ◄──resume()──► paused
                     │
                  (all done)
                     ▼
                 completed
```

All scheduling is driven by a single re-entrant method `_tick()`. Every event that could unblock work — a call completing, a timer firing, `resume()` being called — ends with a call to `_tick()`. This avoids scattered scheduling logic and makes the flow easy to reason about.

### Constants (`src/constants.ts`, `tests/constants.ts`)

All numeric literals are extracted into named constants. `src/constants.ts` holds production values (`MS_PER_MINUTE`, `DEFAULT_MAX_RETRIES`, `DEFAULT_RETRY_DELAY_MS`, `DEFAULT_TIMEZONE`). `tests/constants.ts` holds test-only values — named timestamps, durations, and simulation limits — so no magic numbers appear anywhere in source or test files.

---

## Scheduling flow (`_tick`)

```
_tick()
  ├─ state !== "running"?       → return
  ├─ day rollover?              → reset dailyMinutesUsed
  ├─ outside working hours?     → arm timer for next window, return
  ├─ daily cap exhausted?       → arm timer for midnight, return
  └─ loop while slots available:
       ├─ due retry?            → dial(retry)
       ├─ fresh number?         → dial(fresh)
       ├─ retry not yet due,
          no fresh numbers?     → arm timer for retry, break
       └─ nothing left?         → break
  └─ check completion
```

---

## Retry logic

Each failed call produces a `RetryEntry` with:
- `phoneNumber` — the number to retry
- `retriesLeft` — decremented on each failure (starts at `maxRetries`)
- `notBefore` — `clock.now() + retryDelayMs` at the time of failure

On each `_tick()`, the earliest due retry is selected first. If no retry is due but a fresh number exists, the fresh number is dialed (keeping concurrency slots productive). If only not-yet-due retries remain, a timer is armed for the earliest one.

---

## Daily cap

`dailyMinutesUsed` accumulates call duration (in minutes, via `MS_PER_MINUTE`) for the current calendar day. The "current day" is tracked as a `"YYYY-MM-DD"` string in the campaign timezone, checked lazily on every `_tick()`. When the day string changes, the counter resets to zero.

A midnight timer is also armed when the cap is hit, so the campaign wakes up automatically at the start of the next day.

The cap is a guard on *starting* new calls. An in-flight call that pushes usage over the cap is not aborted — aborting mid-call would be a worse user experience than a small overage.

---

## Timezone handling

`Scheduler` accepts an IANA timezone string and uses Luxon's `DateTime.setZone()` to interpret all timestamps in that zone. If the string is invalid or unrecognised, it falls back to `DEFAULT_TIMEZONE` (UTC) and continues normally.

**DST transitions** are handled correctly because Luxon's `.set({ hour, minute })` and `.plus({ days: 1 })` operate on wall-clock time, not UTC offsets. On a "spring forward" day, the working window is one hour shorter in UTC terms — which is the correct behaviour (the campaign respects local business hours).

---

## Test architecture

Tests use [Jest](https://jestjs.io/) with `ts-jest`. The test layer is structured around three shared building blocks:

**`tests/helpers/SimulatedClock.ts`** — a deterministic `IClock` implementation with:
- `tick()` — fires the single next timer
- `tickAll()` — fires all pending timers in order
- `advance(ms)` — fires all timers within a time window
- `driveUntil(predicate)` — ticks and flushes microtasks until a condition is met

**`tests/helpers/factories.ts`** — concise config and handler factories (`makeConfig`, `alwaysAnswers`, `alwaysFails`, `fromResults`, `trackingHandler`) so each test only specifies what it cares about.

**`tests/constants.ts`** — all timestamps, durations, and limits as named exports. No raw numbers appear in test files.

The 50 tests are split across 9 suites, each with a single responsibility:

| Suite | What it covers |
|---|---|
| `campaign.lifecycle` | State machine transitions, no-op guards, empty list |
| `campaign.concurrency` | Peak active calls, slot filling, mid-flight reporting |
| `campaign.retries` | Retry count, eventual success, delay enforcement, `pendingRetries` |
| `campaign.workinghours` | Window enforcement, auto-resume next day |
| `campaign.dailycap` | Cap enforcement, midnight reset, duration accumulation |
| `campaign.timezone` | IANA timezone interpretation, invalid timezone fallback, midnight in local tz |
| `campaign.pause` | No new calls while paused, active calls finish, resume restores flow |
| `campaign.status` | `getStatus()` invariants, ordering, day-rollover reset |
| `campaign.edgecases` | `maxConcurrentCalls=0`, retry-outside-hours, mixed outcomes, large lists |

---

## Edge cases considered

| Case | Handling |
|---|---|
| Campaign starts outside working hours | `_tick()` immediately arms a timer for the next window; no calls are made. |
| Daily cap already hit at start of day | Timer armed for midnight; campaign resumes next day. |
| Retry due during pause | Timer fires, `_tick()` is called, but bails immediately because state is `"paused"`. The retry remains in the queue and is dispatched on `resume()`. |
| Call completes after pause | `activeCalls` is decremented, `_tick()` is called, bails on paused state. |
| All retries exhausted | Number counted in `totalFailed`; never re-queued. |
| `maxConcurrentCalls = 1` | Fully sequential — each call must complete before the next starts. |
| `maxConcurrentCalls = 0` | Campaign never dials; stays in `running` state indefinitely (treated as misconfiguration). |
| Empty customer list | `_nextWorkItem()` returns `null` immediately; `_checkCompletion()` transitions to `"completed"`. |
| Retry delay spans midnight | The retry timer fires after midnight; `_checkDayRollover()` resets the cap before the retry is dispatched. |
| Retry due outside working hours | Retry timer fires, `_tick()` checks working hours, arms a new timer for the next window, and dispatches the retry then. |
| `totalProcessed + totalFailed` invariant | Always equals `customerList.length` on completion, regardless of retry patterns. |

---

## IClock contract

`Campaign` never calls `Date.now()`, `setTimeout()`, or `setInterval()` directly. All time operations go through the injected `IClock`. This makes the entire scheduling logic deterministic and testable with a simulated clock that can jump forward in time instantly.

`RealClock` in `src/clock.ts` is a thin wrapper for production use. Tests provide their own `SimulatedClock`.

---

## What I would add with more time

- **Metrics events** — an `EventEmitter` interface so callers can observe call outcomes without polling `getStatus()`.
- **Graceful shutdown** — a `stop()` method that cancels pending retries and waits for active calls to finish.
- **Jitter on retries** — small random delay added to `retryDelayMs` to avoid thundering-herd when many numbers fail simultaneously.
- **Per-number call history** — expose which numbers succeeded, failed, or are pending for observability.
