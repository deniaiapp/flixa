import type { SteerMessage } from "./types";

/**
 * Messages sent to a thread's turn in progress, for the providers that run the agent loop
 * themselves: they wait here until the loop takes them between two of its steps.
 */
export class SteerInbox {
  private readonly turns = new Map<string, SteerMessage[]>();

  /** A turn begins: messages for the thread are accepted until `close`. */
  open(threadId: string): void {
    this.turns.set(threadId, []);
  }

  close(threadId: string): void {
    this.turns.delete(threadId);
  }

  /** Throws when the thread has no turn in progress. */
  add(threadId: string, message: SteerMessage): void {
    const waiting = this.turns.get(threadId);
    if (!waiting) {
      throw new Error("This thread has no turn in progress.");
    }
    waiting.push(message);
  }

  /** The messages that arrived since the last call, oldest first. */
  take(threadId: string): SteerMessage[] {
    return this.turns.get(threadId)?.splice(0) ?? [];
  }
}
