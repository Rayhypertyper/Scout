import type { Deal } from "../../src/deals/source.js";

export function visibleDeals(deals: readonly Deal[], query?: string, order?: string, now?: number): Deal[];
export function mountDeals(): void;
