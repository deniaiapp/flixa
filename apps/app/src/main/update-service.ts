import type { Settings, UpdatesState } from "../shared/types";
import type { AgentUpdates } from "./agent-updates";
import type { AppUpdater } from "./app-update";

/** How long the app's own checks are apart. */
const CHECK_EVERY_MS = 24 * 60 * 60_000;
/** How often it looks whether one is due: a timer of a day does not count sleep. */
const TICK_MS = 60 * 60_000;

type AutoCheckSettings = Pick<Settings, "autoCheckAppUpdates" | "autoCheckAgentUpdates">;

/**
 * The updates of the app and of the agents together, and the checks the app makes by itself:
 * at startup and once a day, each only while its setting is on (both are off by default).
 * It only ever checks by itself; installing takes a click.
 */
export class UpdateService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private settings: AutoCheckSettings = {
    autoCheckAppUpdates: false,
    autoCheckAgentUpdates: false,
  };
  private readonly checkedAt = { app: -Infinity, agents: -Infinity };

  constructor(
    readonly app: AppUpdater,
    readonly agents: AgentUpdates,
    private readonly now: () => number = Date.now,
  ) {}

  state(): UpdatesState {
    return { app: this.app.state(), agents: this.agents.state() };
  }

  /** Follow the settings: called at startup and after each saved change. */
  follow(settings: AutoCheckSettings): void {
    this.settings = {
      autoCheckAppUpdates: settings.autoCheckAppUpdates,
      autoCheckAgentUpdates: settings.autoCheckAgentUpdates,
    };
    const on = this.settings.autoCheckAppUpdates || this.settings.autoCheckAgentUpdates;
    if (on && !this.timer) {
      this.timer = setInterval(() => this.checkDue(), TICK_MS);
      this.timer.unref();
    } else if (!on) {
      this.dispose();
    }
    this.checkDue();
  }

  private checkDue(): void {
    const now = this.now();
    if (this.settings.autoCheckAppUpdates && now - this.checkedAt.app >= CHECK_EVERY_MS) {
      this.checkedAt.app = now;
      void this.app.check(true);
    }
    if (this.settings.autoCheckAgentUpdates && now - this.checkedAt.agents >= CHECK_EVERY_MS) {
      this.checkedAt.agents = now;
      void this.agents.check().catch(() => undefined);
    }
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
