# Call Campaign Simulator

A TypeScript simulation of an outbound call campaign engine with scheduling constraints, concurrency limits, retry logic, and daily usage caps.

---

## Prerequisites

- Node.js 18+
- npm 9+

---

## Setup

```bash
npm install
```

---

## Build

```bash
npm run build
# Compiled output lands in dist/
```

---

## Run the demo

```bash
npm start
# or: node dist/src/demo.js
```

The demo simulates 10 phone numbers, 3 concurrent calls, a 60-minute daily cap, and a 5-second retry delay (simulated). Every 3rd call fails and is retried. The simulated clock is advanced programmatically so the whole scenario completes instantly.

---

## Run the tests

```bash
npm test
```

Uses [Jest](https://jestjs.io/) with `ts-jest`. 50 tests across 9 suites covering lifecycle, concurrency, retries, working hours, daily cap, timezone, status invariants, pause/resume, and edge cases. No build step needed — `ts-jest` compiles on the fly.

---

## Project structure

```
interfaces.ts                    # Provided contract — do not modify
src/
  constants.ts                   # Application-wide named constants (no magic numbers)
  campaign.ts                    # Core Campaign class (ICampaign implementation)
  scheduler.ts                   # Timezone-aware working-hours / midnight logic
  clock.ts                       # RealClock — production IClock backed by Date.now()
  solution.ts                    # Required entry point: export { Campaign }
  demo.ts                        # Self-contained runnable demo with SimulatedClock
tests/
  constants.ts                   # Shared test constants — timestamps, durations, limits
  helpers/
    SimulatedClock.ts            # Deterministic test clock: tick() / advance() / driveUntil()
    factories.ts                 # Config and CallHandler factories
  campaign.lifecycle.test.ts     # State machine transitions
  campaign.concurrency.test.ts   # maxConcurrentCalls enforcement
  campaign.retries.test.ts       # Retry count, delay, and exhaustion
  campaign.workinghours.test.ts  # startTime / endTime window enforcement
  campaign.dailycap.test.ts      # Daily minute cap and midnight reset
  campaign.timezone.test.ts      # IANA timezone and DST handling
  campaign.pause.test.ts         # Pause / resume behaviour
  campaign.status.test.ts        # getStatus() invariants across lifecycle
  campaign.edgecases.test.ts     # Ambiguous and conflicting constraint scenarios
```

---

## Using in tests

```typescript
import { Campaign } from "./src/solution";

// Inject your own IClock and CallHandler
const campaign = new Campaign(config, callHandler, simulatedClock);
campaign.start();
```

---

## Assumptions

| Topic | Assumption |
|---|---|
| `answered: false` counts as a failed call | A call that connects but is not answered is treated as a failure eligible for retry. |
| Call duration always counts toward the daily cap | Duration is accumulated regardless of `answered` status, since the line was occupied. |
| Daily cap is a soft guard on *starting* new calls | We do not abort an in-flight call if the cap is crossed mid-call. |
| Retry priority vs. fresh numbers | Due retries are dispatched before fresh numbers. If a retry is not yet due but a fresh number is available, the fresh number is dialed first. |
| `maxConcurrentCalls = 0` | Treated as a misconfiguration; the campaign never dials and will never complete. |
| Empty `customerList` | Campaign transitions immediately to `completed` on `start()`. |
| `start()` called twice | Second call is a no-op. |
| `resume()` while not paused | No-op. |
| `pause()` while idle or completed | No-op. |
| Invalid timezone string | Falls back to UTC and continues normally. |
| DST transitions | Luxon wall-clock arithmetic ensures the working window always starts/ends at the configured HH:mm local time, even when the UTC offset changes. |
