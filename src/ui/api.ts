import type { RetailItem } from '../lib/types';
import options from '../data/options.json';

export interface PricesResponse {
  fetchedAt: string;
  region: string;
  currency: string;
  source: string;
  apiVersion: string;
  fromCache: boolean;
  items: RetailItem[];
}

export async function fetchPrices(region: string, currency: string, refresh = false): Promise<PricesResponse> {
  const res = await fetch(`/api/prices?region=${encodeURIComponent(region)}&currency=${encodeURIComponent(currency)}${refresh ? '&refresh=1' : ''}`);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error ?? msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json();
}

// Shared with the server (server/retail.mjs), which only accepts these regions and currencies.
export const REGIONS = options.regions as [string, string][];
export const CURRENCIES = options.currencies as string[];
