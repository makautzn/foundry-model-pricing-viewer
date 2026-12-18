// Dev helper: decode a saved Retail Prices snapshot and report parser coverage.
// Usage: npx tsx scripts/diagnose-meters.ts [path-to-json-array]
import { readFileSync } from 'node:fs';
import { parseRetailItems } from '../src/lib/meterParser';
import priority from '../src/data/priority-availability.json';
import type { PriorityAvailabilityFile, RetailItem } from '../src/lib/types';

const file = process.argv[2];
if (!file) throw new Error('pass a snapshot json path');
const items = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as RetailItem[];
const r = parseRetailItems(items, priority as unknown as PriorityAvailabilityFile);
console.log('prices', r.prices.length, 'unmatched', r.unmatched.length, 'skipped', r.skippedCount);
console.log('ptu', JSON.stringify(Object.fromEntries(Object.entries(r.ptuRates).map(([k, v]) => [k, [v.hourly?.price, v.reservation1m?.price, v.reservation1y?.price]]))));
const models = new Map<string, Set<string>>();
for (const p of r.prices) {
  const s = models.get(p.modelKey) ?? new Set();
  s.add(`${p.offer[0]}${p.scope[0]}${p.scope === 'datazone' ? 'z' : ''}:${p.direction[0]}${p.direction === 'cachedInput' ? 'c' : ''}${p.context === 'long' ? 'L' : ''}`);
  models.set(p.modelKey, s);
}
for (const [k, s] of [...models].sort()) console.log(k.padEnd(34), [...s].sort().join(' '));
console.log('--- unmatched');
for (const u of r.unmatched) console.log(u.productName, '|', u.skuName, '|', u.reason);
