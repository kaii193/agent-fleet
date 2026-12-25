import { costOf } from "./model-prices.ts";
import type { MessageUsage } from "./usage-reader.ts";

const SHARE_THAT_SHOWS_EARLIER_COST = 0.8;
const SMALLEST_BUDGET_USD = 0.01;

export function remainingBudgetUsd(maxBudgetUsd: number | null, spentUsd: number): number | null {
  return maxBudgetUsd === null ? null : Math.max(SMALLEST_BUDGET_USD, maxBudgetUsd - spentUsd);
}

export class RunCost {
  readonly #earlierUsd: number;
  readonly #messageCosts = new Map<string, number>();
  #meteredUsd = 0;
  #settledUsd: number;
  #meteredWhenSettledUsd = 0;

  constructor(earlierUsd: number) {
    this.#earlierUsd = earlierUsd;
    this.#settledUsd = earlierUsd;
  }

  addUsage(usage: MessageUsage): void {
    const cost = costOf(usage);
    this.#meteredUsd += cost - (this.#messageCosts.get(usage.messageId) ?? 0);
    this.#messageCosts.set(usage.messageId, cost);
  }

  settle(reportedUsd: number): void {
    this.#settledUsd = this.#includesEarlierCost(reportedUsd) ? Math.max(this.#earlierUsd, reportedUsd) : this.#earlierUsd + reportedUsd;
    this.#meteredWhenSettledUsd = this.#meteredUsd;
  }

  totalUsd(): number {
    return this.#settledUsd + this.#meteredUsd - this.#meteredWhenSettledUsd;
  }

  #includesEarlierCost(reportedUsd: number): boolean {
    const unmeteredUsd = reportedUsd - this.#meteredUsd;
    return this.#earlierUsd > 0 && unmeteredUsd >= this.#earlierUsd * SHARE_THAT_SHOWS_EARLIER_COST;
  }
}
