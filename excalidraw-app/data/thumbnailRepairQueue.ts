/** Only visible cards enqueue work; cancellation removes queued closures immediately. */
export class ThumbnailRepairQueue {
  private pending = new Set<() => Promise<void>>();
  private cancelScheduledDrain: (() => void) | null = null;
  private active = false;

  schedule(run: () => Promise<void>) {
    this.pending.add(run);
    this.scheduleDrain();
    return () => {
      this.pending.delete(run);
      if (!this.active && this.pending.size === 0) {
        this.cancelScheduledDrain?.();
        this.cancelScheduledDrain = null;
      }
    };
  }

  private scheduleDrain() {
    if (this.active || this.cancelScheduledDrain) {
      return;
    }
    const idleWindow = globalThis as typeof globalThis & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (idleWindow.requestIdleCallback && idleWindow.cancelIdleCallback) {
      const handle = idleWindow.requestIdleCallback(
        () => {
          this.cancelScheduledDrain = null;
          void this.drain();
        },
        { timeout: 1_000 },
      );
      this.cancelScheduledDrain = () => idleWindow.cancelIdleCallback!(handle);
      return;
    }
    const timeout = setTimeout(() => {
      this.cancelScheduledDrain = null;
      void this.drain();
    }, 0);
    this.cancelScheduledDrain = () => clearTimeout(timeout);
  }

  private async drain() {
    if (this.active) {
      return;
    }
    this.active = true;
    try {
      while (this.pending.size) {
        const run = this.pending.values().next().value!;
        this.pending.delete(run);
        try {
          await run();
        } catch {
          // A failed card must not prevent other visible cards from rendering.
        }
      }
    } finally {
      this.active = false;
    }
  }
}
