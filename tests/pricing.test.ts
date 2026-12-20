import { describe, expect, it } from 'vitest';
import { decodeSku, modelIdentity, parseRetailItems } from '../src/lib/meterParser';
import {
  buildCatalog, computePayg, computePtu, findSizing, priceFor, ptuRequirement, roundPtus, workloadTpm, type Workload,
} from '../src/lib/pricing';
import type { ModelSizing, PriorityAvailabilityFile, PtuSizingFile, RetailItem } from '../src/lib/types';
import sizingJson from '../src/data/ptu-sizing.json';

const sizingFile = sizingJson as unknown as PtuSizingFile;

let n = 0;
const item = (skuName: string, price: number, unit = '1M', extra: Partial<RetailItem> = {}): RetailItem => ({
  currencyCode: 'USD', tierMinimumUnits: 0, retailPrice: price, unitPrice: price, armRegionName: 'westeurope', location: 'EU West',
  effectiveStartDate: '2026-04-01T00:00:00Z', meterId: `m-${n++}`, meterName: `${skuName} Tokens`, productId: 'p', skuId: 's',
  productName: 'Azure OpenAI GPT5', skuName, serviceName: 'Foundry Models', unitOfMeasure: unit, type: 'Consumption', ...extra,
});

const baseWorkload: Workload = {
  inputTpm: 200_000, outputTpm: 20_000, cacheRate: 0, avgToPeak: 1, hoursPerMonth: 730, context: 'short', discount: 0, reservation: 'none',
};

describe('meter name decoding', () => {
  it('decodes offer, scope, direction and context from abbreviated SKU names', () => {
    expect(decodeSku('5.6 sol ShortCo Inp Std DZ')).toMatchObject({ offer: 'standard', scope: 'datazone', direction: 'input', context: 'short' });
    expect(decodeSku('5.6 terra ShortCo Opt PP Gl')).toMatchObject({ offer: 'priority', scope: 'global', direction: 'output' });
    expect(decodeSku('GPT 5 Batch outpt Glbl')).toMatchObject({ offer: 'batch', scope: 'global', direction: 'output' });
    expect(decodeSku('6-sol LongCo Cd Wr Std DZ')).toMatchObject({ direction: 'cacheWrite30m', context: 'long' });
    expect(decodeSku('gpt 4.1 cached Inp regnl')).toMatchObject({ direction: 'cachedInput', scope: 'regional' });
    expect(decodeSku('4.7 Inp glbl L')).toMatchObject({ context: 'long', direction: 'input' });
    expect(decodeSku('gpt 4o mini0718 BatchOutp DataZone')).toMatchObject({
      modelTokens: ['gpt', '4o', 'mini', '0718'], offer: 'batch', scope: 'datazone', direction: 'output',
    });
  });

  it('flags fine-tuning meters as excluded', () => {
    expect(decodeSku('4.1 ft hosting Dz').excluded).toBe(true);
  });

  it('builds stable model identities per product family', () => {
    expect(modelIdentity('Azure OpenAI GPT5', ['56luna'])?.key).toBe('gpt-5.6-luna');
    expect(modelIdentity('Azure OpenAI GPT5', ['5', 'mini'])?.key).toBe('gpt-5-mini');
    expect(modelIdentity('Azure OpenAI', ['gpt', '4.1', 'mini'])?.key).toBe('gpt-4.1-mini');
    expect(modelIdentity('Azure Grok Models', ['4.7'])?.name).toBe('Grok 4.7');
    expect(modelIdentity('Azure Baseten Models', ['Kimi', 'K3.1', 'Pro'])?.name).toBe('Baseten Kimi K3.1 Pro');
    expect(modelIdentity('Azure Fireworks Models', ['FW', 'Kimi', 'K3.1', 'Pro', 'USA'])?.key).toBe('fireworks-kimi-k3.1-pro-us');
  });

  it('decodes the meter name, because the API reuses SKU names of other meters', () => {
    const astra = item('61 terra ShortCo Inp Flex Gl', 8, '1M', { productName: 'Azure OpenAI GPT6', meterName: '6.3 astra ShortCo Inp Std Gl 1M Tokens' });
    expect(parseRetailItems([astra]).prices[0]).toMatchObject({ modelKey: 'gpt-6.3-astra', offer: 'standard', scope: 'global', direction: 'input' });
    // A meter name without the model falls back to the SKU name.
    const mai = item('Cyber-2-Flash Input glbl', 1, '1M', { productName: 'MAI Models', meterName: '- 1M Tokens' });
    expect(parseRetailItems([mai]).prices[0]).toMatchObject({ modelKey: 'mai-cyber-2-flash', scope: 'global', direction: 'input' });
  });

  it('only keeps priority meters where Microsoft Learn lists the model in that region and deployment type', () => {
    const priority: PriorityAvailabilityFile = {
      source: 'test', scrapedAt: 'x',
      scopes: { global: { swedencentral: ['gpt-5.2'], eastus2: ['gpt-5.2'] }, datazone: { eastus2: ['gpt-5.2'] } },
    };
    const sku = (scope: string, model = '5.2') => `${model} Inp PP ${scope}`;
    const keep = (s: string, region: string) => parseRetailItems([item(s, 1, '1M', { armRegionName: region })], priority).prices.length;
    expect(keep(sku('Dz'), 'swedencentral')).toBe(0); // EU data zone: not supported
    expect(keep(sku('Dz'), 'eastus2')).toBe(1);
    expect(keep(sku('Gl'), 'swedencentral')).toBe(1);
    expect(keep(sku('Gl', '5.1'), 'swedencentral')).toBe(0); // model not listed
    expect(keep(sku('Rg'), 'eastus2')).toBe(0); // regional priority: not supported
    expect(parseRetailItems([item(sku('Dz'), 1, '1M', { armRegionName: 'swedencentral' })]).prices).toHaveLength(1); // no table, no filter
  });

  it('normalizes 1K prices to per-million and splits out PTU rates', () => {
    const r = parseRetailItems([
      item('gpt 4.1 Inp glbl', 0.002, '1K', { productName: 'Azure OpenAI' }),
      item('Provisioned Managed Global', 1, '1/Hour', { productName: 'Azure OpenAI' }),
      item('Provisioned Managed Global', 2652, '1/Hour', { type: 'Reservation', reservationTerm: '1 Year' }),
    ]);
    expect(r.prices[0].pricePerMillion).toBeCloseTo(2);
    expect(r.ptuRates.global?.hourly?.price).toBe(1);
    expect(r.ptuRates.global?.reservation1y?.price).toBe(2652);
  });
});

describe('PTU sizing (Microsoft Learn worked example, gpt-5.2)', () => {
  const sizing = findSizing('gpt-5.2', sizingFile) as ModelSizing;

  it('uses the scraped sizing parameters', () => {
    expect(sizing).toMatchObject({ inputTpmPerPtu: 3400, outputToInputRatio: 8, globalDzMin: 15, globalDzIncrement: 5 });
  });

  it('computes 105.88 raw PTUs → 110 deployed without cache', () => {
    const r = ptuRequirement(sizing, baseWorkload);
    expect(r.normalizedTpm).toBe(360_000);
    expect(r.rawPtus).toBeCloseTo(105.88, 2);
    expect(roundPtus(r.rawPtus, sizing.globalDzMin, sizing.globalDzIncrement)).toBe(110);
  });

  it('computes 76.47 raw PTUs → 80 deployed with 50% cache', () => {
    const r = ptuRequirement(sizing, { ...baseWorkload, cacheRate: 0.5 });
    expect(r.rawPtus).toBeCloseTo(76.47, 2);
    expect(roundPtus(r.rawPtus, sizing.globalDzMin, sizing.globalDzIncrement)).toBe(80);
  });

  it('applies the minimum deployment size', () => {
    expect(roundPtus(2, 15, 5)).toBe(15);
    expect(roundPtus(15, 15, 5)).toBe(15);
  });

  it('derives TPM from RPM and request size', () => {
    expect(workloadTpm('rpm', { tpm: 0, inputShare: 0, rpm: 1000, promptTokens: 200, responseTokens: 20 })).toEqual({ inputTpm: 200_000, outputTpm: 20_000 });
  });
});

describe('normalized-token sizing (GPT-6 and newer)', () => {
  it('weights output 5x and cached input 0.1x for gpt-6-sol', () => {
    const sizing = findSizing('gpt-6-sol', sizingFile) as ModelSizing;
    const r = ptuRequirement(sizing, { ...baseWorkload, inputTpm: 100_000, outputTpm: 10_000, cacheRate: 0.5 });
    expect(r.normalizedTpm).toBeCloseTo(50_000 + 5_000 + 50_000);
  });
});

describe('costs', () => {
  const items: RetailItem[] = [
    item('5 Inp Gl', 1.25), item('5 Opt Gl', 10), item('5 cd Inp Gl', 0.125),
    item('GPT 5 Batch Inp Glbl', 0.625), item('GPT 5 Batch outpt Glbl', 5),
    item('Provisioned Managed Global', 1, '1/Hour', { productName: 'Azure OpenAI' }),
    item('Provisioned Managed Global', 260, '1/Hour', { type: 'Reservation', reservationTerm: '1 Month' }),
  ];
  const catalog = buildCatalog(items);
  const model = catalog.byKey.get('gpt-5')!;

  it('prices pay-as-you-go with cache and the negotiated discount', () => {
    const w: Workload = { ...baseWorkload, inputTpm: 1000, outputTpm: 100, cacheRate: 0.5, discount: 0.1 };
    const r = computePayg(model, 'standard', 'global', w);
    const minutes = 730 * 60;
    const expected = ((500 * minutes) / 1e6) * 1.25 + ((500 * minutes) / 1e6) * 0.125 + ((100 * minutes) / 1e6) * 10;
    expect(r.available).toBe(true);
    expect(r.listMonthly).toBeCloseTo(expected, 6);
    expect(r.monthly).toBeCloseTo(expected * 0.9, 6);
    expect(computePayg(model, 'batch', 'global', w).monthly).toBeCloseTo(computePayg(model, 'batch', 'global', w).listMonthly * 0.9, 6);
  });

  it('reports unavailable combinations', () => {
    expect(computePayg(model, 'standard', 'regional', baseWorkload).available).toBe(false);
    expect(priceFor(model, 'batch', 'global', 'input', 'short')?.pricePerMillion).toBe(0.625);
  });

  it('prices PTU hourly and with a monthly reservation, with break-even vs Standard', () => {
    const hourly = computePtu(model, 'global', baseWorkload, sizingFile, catalog.ptuRates);
    expect(hourly.available).toBe(true);
    expect(hourly.ptus).toBe(80); // (200,000 + 8 × 20,000) ÷ 4,750 = 75.79 → 80
    expect(hourly.listMonthly).toBeCloseTo(80 * 1 * 730);
    const reserved = computePtu(model, 'global', { ...baseWorkload, reservation: '1m', discount: 0.1 }, sizingFile, catalog.ptuRates);
    expect(reserved.selectedPricing).toBe('1m');
    expect(reserved.listMonthly).toBe(80 * 260);
    expect(reserved.monthly).toBe(80 * 260); // the negotiated discount does not apply to reservations
    const std = computePayg(model, 'standard', 'global', { ...baseWorkload, discount: 0.1 });
    expect(std.monthly).toBeCloseTo(std.listMonthly * 0.9); // but it does apply to pay-as-you-go
    expect(reserved.breakEvenAvgToPeak).toBeCloseTo(reserved.monthly / std.monthly, 6);
  });

  it('applies the negotiated discount to hourly PTU but not to reservations', () => {
    const hourly = computePtu(model, 'global', { ...baseWorkload, discount: 0.1 }, sizingFile, catalog.ptuRates);
    expect(hourly.selectedPricing).toBe('hourly');
    expect(hourly.monthly).toBeCloseTo(80 * 730 * 0.9);
    // 1-year reservation is not published in this fixture, so it falls back to hourly pricing and the discount applies again.
    const fallback = computePtu(model, 'global', { ...baseWorkload, reservation: '1y', discount: 0.1 }, sizingFile, catalog.ptuRates);
    expect(fallback.selectedPricing).toBe('hourly');
    expect(fallback.monthly).toBeCloseTo(80 * 730 * 0.9);
  });

  it('explains why PTU is unavailable when there is no sizing', () => {
    const other = buildCatalog([item('Zzz Inp Gl', 1, '1M', { productName: 'Azure Kimi' })]).models[0];
    expect(computePtu(other, 'global', baseWorkload, sizingFile, catalog.ptuRates).available).toBe(false);
  });
});
