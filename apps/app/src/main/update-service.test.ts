import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../shared/types";
import type { AgentUpdates } from "./agent-updates";
import type { AppUpdater } from "./app-update";
import { UpdateService } from "./update-service";

const HOUR = 60 * 60_000;

function service() {
  const app = vi.fn(async () => undefined);
  const agents = vi.fn(async () => undefined);
  const made = new UpdateService(
    { check: app } as unknown as AppUpdater,
    { check: agents } as unknown as AgentUpdates,
  );
  return { made, app, agents };
}

describe("UpdateService", () => {
  it("asks nobody by itself with the default settings", () => {
    vi.useFakeTimers();
    const { made, app, agents } = service();
    made.follow(DEFAULT_SETTINGS);
    vi.advanceTimersByTime(72 * HOUR);
    expect(app).not.toHaveBeenCalled();
    expect(agents).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("checks what is turned on at once and then daily, until it is turned off", () => {
    vi.useFakeTimers();
    const { made, app, agents } = service();
    const on = { autoCheckAppUpdates: true, autoCheckAgentUpdates: false };
    made.follow(on);
    // Another setting was saved: no reason to ask again.
    made.follow(on);
    expect(app).toHaveBeenCalledTimes(1);
    expect(app).toHaveBeenCalledWith(true);
    vi.advanceTimersByTime(23 * HOUR);
    expect(app).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2 * HOUR);
    expect(app).toHaveBeenCalledTimes(2);
    expect(agents).not.toHaveBeenCalled();
    made.follow({ ...on, autoCheckAppUpdates: false });
    vi.advanceTimersByTime(72 * HOUR);
    expect(app).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
