/** Figures for the My orders list (D-107): pure, over the customer views the list already holds. */

interface Figures {
  totalMinor: number;
  outstandingMinor: number;
  ready: boolean;
  served?: boolean;
}

/** Today's total, what a person confirmed as paid (a claim counts for nothing), and what is left to pay. */
export function runningTotal(orders: readonly Figures[]): { total: number; paid: number; left: number } {
  let total = 0;
  let left = 0;
  for (const o of orders) {
    total += o.totalMinor;
    left += o.outstandingMinor;
  }
  return { total, paid: total - left, left };
}

/** Orders ready to collect: every line ready and not yet handed over. */
export const readyCount = (orders: readonly Figures[]): number =>
  orders.filter((o) => o.ready && o.served !== true).length;
