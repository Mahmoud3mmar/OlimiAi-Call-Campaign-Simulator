/**
 * Lifecycle tests — state transitions: idle, running, paused, completed.
 */
import { Campaign } from "../src/solution";
import { SimulatedClock, driveUntil, flush } from "./helpers/SimulatedClock";
import { makeConfig, alwaysAnswers, trackingHandler } from "./helpers/factories";
import { NINE_AM_UTC, SHORT_CALL_MS } from "./constants";

const NINE_AM = NINE_AM_UTC;

describe("Campaign lifecycle", () => {
  it("starts in idle state", () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(), clock);
    expect(campaign.getStatus().state).toBe("idle");
  });

  it("transitions to running after start()", () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(), clock);
    campaign.start();
    expect(campaign.getStatus().state).toBe("running");
  });

  it("transitions to paused after pause()", () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(), clock);
    campaign.start();
    campaign.pause();
    expect(campaign.getStatus().state).toBe("paused");
  });

  it("transitions back to running after resume()", () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(), clock);
    campaign.start();
    campaign.pause();
    campaign.resume();
    expect(campaign.getStatus().state).toBe("running");
  });

  it("transitions to completed when all numbers are processed", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(SHORT_CALL_MS), clock);
    campaign.start();
    await driveUntil(clock, () => campaign.getStatus().state === "completed");
    expect(campaign.getStatus().state).toBe("completed");
  });

  it("start() is a no-op if already running", () => {
    const clock = new SimulatedClock(NINE_AM);
    const { handler } = trackingHandler();
    const campaign = new Campaign(makeConfig(), handler, clock);
    campaign.start();
    campaign.start(); // second call — should not reset
    expect(campaign.getStatus().state).toBe("running");
  });

  it("pause() is a no-op when idle", () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(), clock);
    campaign.pause();
    expect(campaign.getStatus().state).toBe("idle");
  });

  it("resume() is a no-op when not paused", () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(makeConfig(), alwaysAnswers(), clock);
    campaign.start();
    campaign.resume(); // not paused — should be no-op
    expect(campaign.getStatus().state).toBe("running");
  });

  it("completes immediately for an empty customer list", async () => {
    const clock = new SimulatedClock(NINE_AM);
    const campaign = new Campaign(
      makeConfig({ customerList: [] }),
      alwaysAnswers(),
      clock
    );
    campaign.start();
    await flush();
    expect(campaign.getStatus().state).toBe("completed");
  });
});
