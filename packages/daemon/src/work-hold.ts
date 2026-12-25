export const WORK_HOLD_LEASE_MS = 30_000;

export class WorkHold {
  private readonly onReleased: () => void;
  private readonly leaseMs: number;
  private lease: ReturnType<typeof setTimeout> | null = null;

  constructor(onReleased: () => void, leaseMs = WORK_HOLD_LEASE_MS) {
    this.onReleased = onReleased;
    this.leaseMs = leaseMs;
  }

  isHeld(): boolean {
    return this.lease !== null;
  }

  renew(): void {
    if (this.lease) clearTimeout(this.lease);
    this.lease = setTimeout(() => this.release(), this.leaseMs);
    this.lease.unref();
  }

  release(): void {
    if (!this.lease) return;
    clearTimeout(this.lease);
    this.lease = null;
    this.onReleased();
  }
}
