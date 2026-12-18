import type { RetailItem } from '../lib/types';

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

export const REGIONS: [string, string][] = [
  ['westeurope', 'West Europe'], ['northeurope', 'North Europe'], ['swedencentral', 'Sweden Central'],
  ['francecentral', 'France Central'], ['germanywestcentral', 'Germany West Central'], ['switzerlandnorth', 'Switzerland North'],
  ['uksouth', 'UK South'], ['norwayeast', 'Norway East'], ['italynorth', 'Italy North'], ['polandcentral', 'Poland Central'],
  ['spaincentral', 'Spain Central'], ['eastus', 'East US'], ['eastus2', 'East US 2'], ['centralus', 'Central US'],
  ['northcentralus', 'North Central US'], ['southcentralus', 'South Central US'], ['westus', 'West US'], ['westus2', 'West US 2'],
  ['westus3', 'West US 3'], ['canadacentral', 'Canada Central'], ['canadaeast', 'Canada East'], ['brazilsouth', 'Brazil South'],
  ['australiaeast', 'Australia East'], ['japaneast', 'Japan East'], ['koreacentral', 'Korea Central'],
  ['southeastasia', 'Southeast Asia'], ['eastasia', 'East Asia'], ['centralindia', 'Central India'],
  ['southafricanorth', 'South Africa North'], ['uaenorth', 'UAE North'],
];

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK', 'PLN', 'INR'];
