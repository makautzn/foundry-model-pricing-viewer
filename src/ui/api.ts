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

export interface AvailabilityResponse {
  fetchedAt: string;
  /** Display names by model key. */
  names: Record<string, string>;
  /** Per region: all priced models, the models published per token offer and deployment scope, and the scopes with a PTU hourly price. */
  regions: Record<string, { models: string[]; offers: Partial<Record<string, Partial<Record<string, string[]>>>>; ptu: string[] }>;
}

export async function fetchAvailability(): Promise<AvailabilityResponse> {
  const res = await fetch('/api/availability');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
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
