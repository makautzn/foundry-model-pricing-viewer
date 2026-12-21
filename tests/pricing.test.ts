import { describe, expect, it } from 'vitest';
import {
  chartOptions, costBreakdown, costVsLoad, costVsVolume, listUnitPrices, pricePerMillion, ptuTerms, type ChartInput, type ChartOptionDef,
} from '../src/lib/chartData';
import { decodeSku, modelIdentity, parseRetailItems } from '../src/lib/meterParser';
import {
  buildCatalog, computePayg, computePtu, findSizing, priceFor, ptuRequirement, roundPtus, workloadTpm, type PaygResult, type PtuResult, type Workload,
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
  inputTpm: 200_000, outputTpm: 20_000, cacheRate: 0, cacheWriteRate: 0, cacheTtl: '30m', avgToPeak: 1, hoursPerMonth: 730, context: 'short', discount: 0, reservation: 'none',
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

  it('weights cache writes by retention, as the external calculator does for gpt-6.2-sol', () => {
    const sizing = findSizing('gpt-6.2-sol', sizingFile) as ModelSizing;
    const w: Workload = { ...baseWorkload, inputTpm: 1_000_000, outputTpm: 200_000, cacheRate: 0.5, cacheWriteRate: 0.5 };
    const r30 = ptuRequirement(sizing, w);
    expect(r30.normalizedTpm).toBeCloseTo(500_000 * 0.05 + 500_000 * 1.25 + 200_000 * 5); // 1,650,000
    expect(roundPtus(r30.rawPtus, sizing.globalDzMin, sizing.globalDzIncrement)).toBe(560);
    expect(r30.steps[0]).toContain('cache writes (30 min) 500.000 × 1,25');
    expect(ptuRequirement(sizing, { ...w, cacheTtl: '12h' }).normalizedTpm).toBeCloseTo(25_000 + 500_000 * 2.5 + 1_000_000);
  });

  it('caps cache reads plus writes at 100% of input', () => {
    const sizing = findSizing('gpt-6.2-sol', sizingFile) as ModelSizing;
    const r = ptuRequirement(sizing, { ...baseWorkload, inputTpm: 1_000_000, outputTpm: 200_000, cacheRate: 0.7, cacheWriteRate: 0.5 });
    expect(r.normalizedTpm).toBeCloseTo(700_000 * 0.05 + 300_000 * 1.25 + 1_000_000);
    expect(r.warnings).toEqual(['Cache reads and writes exceed 100% of input; cache writes counted as 30%.']);
  });

  it('ignores cache writes for ratio-based models', () => {
    const sizing = findSizing('gpt-5.2', sizingFile) as ModelSizing;
    expect(ptuRequirement(sizing, { ...baseWorkload, cacheWriteRate: 0.5 }).normalizedTpm).toBe(360_000);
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

  it('bills cache writes at the cache-write price and falls back to the input price', () => {
    const wCatalog = buildCatalog([...items, item('5 Cd Wr Gl', 1.5)]);
    const wModel = wCatalog.byKey.get('gpt-5')!;
    expect(wModel.hasCacheWrites).toBe(true);
    expect(model.hasCacheWrites).toBe(false);
    const w: Workload = { ...baseWorkload, inputTpm: 1000, outputTpm: 100, cacheRate: 0.2, cacheWriteRate: 0.3 };
    const tok = (tpm: number) => (tpm * 730 * 60) / 1e6;
    const std = computePayg(wModel, 'standard', 'global', w);
    expect(std.lines.map((l) => [l.kind, l.label])).toEqual([
      ['input', 'Input (uncached)'], ['cachedInput', 'Input (cached)'], ['cacheWrite', 'Cache writes (30 min)'], ['output', 'Output'],
    ]);
    expect(std.listMonthly).toBeCloseTo(tok(500) * 1.25 + tok(200) * 0.125 + tok(300) * 1.5 + tok(100) * 10, 6);
    expect(std.warnings).toEqual([]);
    const batch = computePayg(wModel, 'batch', 'global', w);
    expect(batch.lines.find((l) => l.kind === 'cacheWrite')?.unitPricePerMillion).toBe(0.625);
    expect(batch.warnings).toContain('No 30 min cache-write price published; cache writes billed at the input price.');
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

describe('chart data', () => {
  const catalog = buildCatalog([
    item('5 Inp Gl', 1.25), item('5 Opt Gl', 10), item('5 cd Inp Gl', 0.125),
    item('GPT 5 Batch Inp Glbl', 0.625), item('GPT 5 Batch outpt Glbl', 5),
    item('Provisioned Managed Global', 1, '1/Hour', { productName: 'Azure OpenAI' }),
    item('Provisioned Managed Global', 260, '1/Hour', { type: 'Reservation', reservationTerm: '1 Month' }),
    item('Provisioned Managed Global', 2652, '1/Hour', { type: 'Reservation', reservationTerm: '1 Year' }),
  ]);
  const model = catalog.byKey.get('gpt-5')!;
  const defs: ChartOptionDef[] = [
    { id: 'standard-global', kind: 'payg', offer: 'standard', scope: 'global' },
    { id: 'standard-regional', kind: 'payg', offer: 'standard', scope: 'regional' },
    { id: 'provisioned-global', kind: 'ptu', scope: 'global' },
    { id: 'batch-global', kind: 'payg', offer: 'batch', scope: 'global' },
  ];
  const chartInput = (w: Workload): ChartInput => {
    const results = new Map(defs.map((d) => [d.id, d.kind === 'ptu'
      ? computePtu(model, d.scope, w, sizingFile, catalog.ptuRates)
      : computePayg(model, d.offer!, d.scope, w)]));
    return { model, workload: w, sizing: sizingFile, ptuRates: catalog.ptuRates, options: chartOptions(defs, results) };
  };
  // 200K input + 20K output TPM, always on: 80 PTU; Standard list 19.710 $, Batch list 9.855 $, PTU 1 year 80 × 2.652 $ ÷ 12.
  const w: Workload = { ...baseWorkload, discount: 0.2, reservation: '1y' };

  it('ranks your price per 1M tokens on the same token volume for every option', () => {
    const input = chartInput(w);
    expect(input.options.map((o) => o.id)).toEqual(['standard-global', 'provisioned-global', 'batch-global']); // Regional is not published
    const { tokensPerMonth, rows } = pricePerMillion(input);
    expect(tokensPerMonth).toBe(220_000 * 730 * 60);
    expect(rows.map((r) => r.option.id)).toEqual(['batch-global', 'standard-global', 'provisioned-global']);
    const std = input.options[0].result as PaygResult;
    expect(rows[1].perMillion).toBeCloseTo(std.effectivePerMillionTokens!, 9);
    expect(rows[2].perMillion).toBeCloseTo((80 * 221) / (tokensPerMonth / 1e6), 9);
    // Batch is asynchronous, so Standard is the cheapest real-time option, as in the tree.
    expect(rows.map((r) => r.cheapest)).toEqual([false, true, false]);
    expect(pricePerMillion(chartInput({ ...w, avgToPeak: 0 })).rows).toEqual([]);
  });

  it('draws pay-as-you-go linear in the average load and Provisioned flat, with the break-even the bubble shows', () => {
    const input = chartInput(w);
    const load = costVsLoad(input, 'global');
    expect(load.lines.map((l) => l.key)).toEqual(['standard-global', 'provisioned-global:hourly', 'provisioned-global:1m', 'provisioned-global:1y', 'batch-global']);
    const std = load.lines[0];
    expect(std.base + std.slope * 0.5).toBeCloseTo(computePayg(model, 'standard', 'global', { ...w, avgToPeak: 0.5 }).monthly, 6);
    expect(load.lines.slice(1, 4).map((l) => [l.base, l.slope, l.selected])).toEqual([
      [expect.closeTo(80 * 730 * 0.8, 6), 0, false], [80 * 260, 0, false], [80 * 221, 0, true],
    ]);
    const ptu = input.options[1].result as PtuResult;
    expect(load.breakEvens.find((b) => b.pricing === '1y')!.load).toBeCloseTo(ptu.breakEvenAvgToPeak!, 9);
    expect(load.maxMonthly).toBeCloseTo(80 * 730 * 0.8, 6);
  });

  it('steps Provisioned with the minimum deployment and increment as the peak volume grows', () => {
    const chart = costVsVolume(chartInput({ ...w, discount: 0 }), 'global', 120)!;
    expect(chart.minTpm).toBeCloseTo(2_200);
    expect(chart.maxTpm).toBeCloseTo(22_000_000);
    const std = chart.lines.find((l) => l.key === 'standard-global')!;
    for (const p of std.points) expect(p.monthly / p.tpm).toBeCloseTo(19_710 / 220_000, 9);
    const hourly = chart.lines.find((l) => l.key === 'provisioned-global:hourly')!;
    expect(hourly.points[0].ptus).toBe(15);
    for (const p of hourly.points) {
      expect(p.ptus! % 5).toBe(0);
      expect(p.monthly).toBeCloseTo(p.ptus! * 730, 6);
    }
    // 1-year PTU costs less per TPM than Standard at scale, so it stays cheaper from some volume on.
    const yearly = chart.lines.find((l) => l.key === 'provisioned-global:1y')!;
    const cross = chart.crossings.find((c) => c.pricing === '1y')!;
    const i = yearly.points.findIndex((p) => p.tpm === cross.tpm);
    expect(yearly.points.slice(i).every((p, j) => p.monthly <= std.points[i + j].monthly)).toBe(true);
    expect(yearly.points[i - 1].monthly).toBeGreaterThan(std.points[i - 1].monthly);
    expect(costVsVolume(chartInput({ ...w, inputTpm: 0, outputTpm: 0 }), 'global')).toBeNull();
    // With an odd sample count the middle sample is the current peak, so hovering "now" shows what the tree shows.
    const ptuNow = chartInput(w).options[1].result as PtuResult;
    const odd = costVsVolume(chartInput(w), 'global', 121)!;
    expect(odd.lines.find((l) => l.key === 'provisioned-global:1y')!.points[60]).toEqual({ tpm: 220_000, ptus: ptuNow.ptus, monthly: ptuNow.monthly });
  });

  it('splits prices into token types and discount, compares PTU terms and lists unit prices', () => {
    const hourlyInput = chartInput({ ...w, cacheRate: 0.5, reservation: 'none' });
    for (const row of costBreakdown(hourlyInput)) {
      const parts = row.segments.reduce((s, x) => s + x.value, 0);
      expect(parts).toBeCloseTo(row.monthly, 6);
      expect(parts + row.discount).toBeCloseTo(row.list, 6);
      expect(row.discount).toBeCloseTo(row.list * 0.2, 6); // hourly PTU gets the discount too
    }
    expect(costBreakdown(hourlyInput)[0].segments.map((s) => s.kind)).toEqual(['input', 'cachedInput', 'output']);
    const reserved = costBreakdown(chartInput(w)).find((r) => r.option.offer === 'provisioned')!;
    expect(reserved.discount).toBe(0); // reservations stay at list price

    const [terms] = ptuTerms(chartInput(w));
    expect(terms.ptus).toBe(80);
    expect(terms.terms.map((t) => t.savings)).toEqual([null, expect.closeTo(1 - 20_800 / 46_720, 9), expect.closeTo(1 - 17_680 / 46_720, 9)]);
    expect(terms.terms.map((t) => t.selected)).toEqual([false, false, true]);

    expect(listUnitPrices(chartInput(w)).map((r) => [r.option.id, r.input, r.cachedInput, r.output])).toEqual([
      ['standard-global', 1.25, 0.125, 10],
      ['batch-global', 0.625, null, 5],
    ]);
  });

  it('marks a reservation that is not published and leaves it out of the volume chart', () => {
    const noMonth = buildCatalog([
      item('5 Inp Gl', 1.25), item('5 Opt Gl', 10),
      item('Provisioned Managed Global', 1, '1/Hour', { productName: 'Azure OpenAI' }),
      item('Provisioned Managed Global', 2652, '1/Hour', { type: 'Reservation', reservationTerm: '1 Year' }),
    ]);
    const m = noMonth.byKey.get('gpt-5')!;
    const wm: Workload = { ...w, reservation: '1m' };
    const results = new Map<string, PaygResult | PtuResult>([
      ['standard-global', computePayg(m, 'standard', 'global', wm)],
      ['provisioned-global', computePtu(m, 'global', wm, sizingFile, noMonth.ptuRates)],
    ]);
    const input: ChartInput = { model: m, workload: wm, sizing: sizingFile, ptuRates: noMonth.ptuRates, options: chartOptions(defs, results) };
    // [pricing, published, has a saving, selected]: the tree falls back to hourly, so the chart outlines hourly.
    expect(ptuTerms(input)[0].terms.map((t) => [t.pricing, t.monthly !== null, t.savings !== null, t.selected])).toEqual([
      ['hourly', true, false, true], ['1m', false, false, false], ['1y', true, true, false],
    ]);
    expect(costVsVolume(input, 'global', 21)!.lines.map((l) => l.key)).toEqual(['standard-global', 'provisioned-global:hourly', 'provisioned-global:1y']);
  });
});
