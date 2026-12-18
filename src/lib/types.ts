export type Offer = 'standard' | 'priority' | 'batch' | 'flex';
export type Scope = 'global' | 'datazone' | 'regional';
export type Direction = 'input' | 'output' | 'cachedInput' | 'cacheWrite30m' | 'cacheWrite12h';
export type ContextTier = 'short' | 'long';

/** One item as returned by https://prices.azure.com/api/retail/prices */
export interface RetailItem {
  currencyCode: string;
  tierMinimumUnits: number;
  retailPrice: number;
  unitPrice: number;
  armRegionName: string;
  location: string;
  effectiveStartDate: string;
  meterId: string;
  meterName: string;
  productId: string;
  skuId: string;
  productName: string;
  skuName: string;
  serviceName: string;
  unitOfMeasure: string;
  type: string;
  reservationTerm?: string;
  isPrimaryMeterRegion?: boolean;
  armSkuName?: string;
}

export interface MeterRef {
  meterId: string;
  meterName: string;
  skuName: string;
  productName: string;
  skuId: string;
  effectiveStartDate: string;
  unitOfMeasure: string;
  retailPrice: number;
  currencyCode: string;
  armRegionName: string;
}

/** A normalized token price (list price per 1M tokens). */
export interface TokenPrice {
  modelKey: string;
  modelName: string;
  offer: Offer;
  scope: Scope;
  direction: Direction;
  context: ContextTier;
  pricePerMillion: number;
  meter: MeterRef;
}

export interface PtuRate {
  scope: Scope;
  /** Hourly PAYG list price per PTU. */
  hourly?: { price: number; meter: MeterRef };
  /** Reservation prices are the total per PTU for the whole term (1 month / 1 year). */
  reservation1m?: { price: number; meter: MeterRef };
  reservation1y?: { price: number; meter: MeterRef };
}

export interface ParseResult {
  prices: TokenPrice[];
  ptuRates: Partial<Record<Scope, PtuRate>>;
  /** Meters that looked like token meters but could not be classified. */
  unmatched: { skuName: string; productName: string; reason: string }[];
  /** Meters intentionally ignored (fine-tuning, tools, media, ...). */
  skippedCount: number;
}

export interface NormalizedWeights {
  shortInput: number;
  shortCachedInput: number;
  shortCacheWrite30m: number;
  shortCacheWrite12h: number;
  shortOutput: number;
  longInput: number;
  longCachedInput: number;
  longCacheWrite30m: number;
  longCacheWrite12h: number;
  longOutput: number;
}

export interface ModelSizing {
  /** Model name as published on Learn, e.g. "gpt-5.2". */
  model: string;
  version?: string;
  inputTpmPerPtu: number;
  /** Output-to-input ratio; null for models that use normalized-token sizing. */
  outputToInputRatio: number | null;
  globalDzMin: number;
  globalDzIncrement: number;
  regionalMin: number | null;
  regionalIncrement: number | null;
  method: 'ratio' | 'normalized' | 'unsupported';
  /** Normalized token weights (GPT-6 and newer). */
  weights?: NormalizedWeights;
  note?: string;
}

export interface PriorityAvailabilityFile {
  source: string;
  scrapedAt: string;
  pageUpdatedAt?: string | null;
  /** deployment scope -> region -> model names with priority processing */
  scopes: Partial<Record<string, Record<string, string[]>>>;
}

export interface PtuSizingFile {
  source: string;
  scrapedAt: string;
  pageUpdatedAt?: string;
  models: ModelSizing[];
}
