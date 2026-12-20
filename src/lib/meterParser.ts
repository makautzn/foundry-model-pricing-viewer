import type {
  ContextTier,
  Direction,
  MeterRef,
  Offer,
  ParseResult,
  PriorityAvailabilityFile,
  PtuRate,
  RetailItem,
  Scope,
  TokenPrice,
} from './types';

/**
 * The Retail Prices API has no structured model / offer / region-scope fields for Foundry Models.
 * Everything is encoded in abbreviated meter and SKU names such as "5.6 sol ShortCo Inp Std DZ" or "4.1 mini pp Opt Gl".
 * This module decodes those names into normalized price records.
 */

const SKIPPED_PRODUCTS = new Set([
  'Azure OpenAI Media',
  'Azure Fal',
  'Azure BFL Flux Models',
  'Managed Compute',
  'Microsoft Decision Models',
  'FT Models',
]);

/** Tokens that mark meters which are not plain text-token prices (fine-tuning, tools, media, per-page, ...). */
const EXCLUDE_TOKENS = new Set([
  'ft', 'rft', 'hosting', 'training', 'grader', 'tool', 'tools', 'calls', 'search', 'interpreter', 'assistants',
  'ocr', 'doc', 'annot', 'rt', 'aud', 'audio', 'tts', 'transcribe', 'whisper', 'image', 'img', 'sora', 'video',
  'sessions', 'session',
]);

const SCOPE_TOKENS: Record<string, Scope> = {
  glbl: 'global', gl: 'global', glb: 'global', global: 'global', glob: 'global',
  dz: 'datazone', dzone: 'datazone', dzn: 'datazone', datazone: 'datazone',
  regnl: 'regional', regional: 'regional', regn: 'regional',
};
const INPUT_TOKENS = new Set(['inp', 'input', 'inpt', 'in']);
const OUTPUT_TOKENS = new Set(['outp', 'opt', 'out', 'output', 'outpt']);
const CACHED_TOKENS = new Set(['cd', 'cchd', 'cached', 'cache']);
const WRITE_TOKENS = new Set(['wr', 'write']);
const NOISE_TOKENS = new Set(['tokens', 'token', 'std', 'standard', '1m', '1k', 'unit']);

export function unitFactor(unitOfMeasure: string): number | null {
  const u = unitOfMeasure.trim().toUpperCase();
  if (u === '1M') return 1;
  if (u === '1K') return 1000;
  return null;
}

function meterRef(i: RetailItem): MeterRef {
  return {
    meterId: i.meterId,
    meterName: i.meterName,
    skuName: i.skuName,
    productName: i.productName,
    skuId: i.skuId,
    effectiveStartDate: i.effectiveStartDate,
    unitOfMeasure: i.unitOfMeasure,
    retailPrice: i.retailPrice,
    currencyCode: i.currencyCode,
    armRegionName: i.armRegionName,
  };
}

interface Decoded {
  modelTokens: string[];
  offer: Offer;
  scope: Scope | null;
  direction: Direction | null;
  context: ContextTier;
  excluded: boolean;
}

export function decodeSku(skuName: string): Decoded {
  const raw = skuName
    .replace(/\bData Zone\b/gi, 'DZ')
    // Glued tokens, e.g. "gpt 4o mini0718 BatchOutp DataZone"
    .replace(/\bBatch(?=(Inp|Inpt|Input|Outp|Outpt|Opt|Output)\b)/gi, 'Batch ')
    .replace(/\bmini(?=\d{4}\b)/gi, 'mini ')
    .split(/[\s\-_/]+/)
    .filter(Boolean);

  let offer: Offer = 'standard';
  let scope: Scope | null = null;
  let context: ContextTier = 'short';
  let inp = false;
  let out = false;
  let cached = false;
  let write = false;
  let write12h = false;
  let excluded = false;
  const leftover: string[] = [];

  for (const tok of raw) {
    const t = tok.toLowerCase();
    if (EXCLUDE_TOKENS.has(t)) { excluded = true; continue; }
    if (t in SCOPE_TOKENS) { scope = SCOPE_TOKENS[t]; continue; }
    if (t === 'batch') { offer = 'batch'; continue; }
    if (t === 'pp' || t === 'priority') { offer = 'priority'; continue; }
    if (t === 'flex' || t === 'fl') { offer = 'flex'; continue; }
    if (t === 'shortco' || t === 'shco' || t === 'sco') { context = 'short'; continue; }
    if (t === 'longco' || t === 'lgco' || t === 'lco' || t === 'loco') { context = 'long'; continue; }
    const cdwr = /^cdwr(\d+h)?$/.exec(t);
    if (cdwr) { cached = true; write = true; if (cdwr[1] === '12h') write12h = true; continue; }
    if (t === '12h' || t === '12hr') { write12h = true; continue; }
    if (t === '30m') { continue; }
    if (CACHED_TOKENS.has(t) || /^c+chd$/.test(t)) { cached = true; continue; }
    if (WRITE_TOKENS.has(t)) { write = true; continue; }
    if (INPUT_TOKENS.has(t)) { inp = true; continue; }
    if (OUTPUT_TOKENS.has(t)) { out = true; continue; }
    if (NOISE_TOKENS.has(t)) continue;
    leftover.push(tok);
  }

  // Grok marks long-context prices with a trailing "L".
  if (leftover.length > 1 && leftover[leftover.length - 1].toLowerCase() === 'l') {
    context = 'long';
    leftover.pop();
  }

  let direction: Direction | null = null;
  const embedding = leftover.some((t) => /^(embed|embedding|ada)/i.test(t));
  if (embedding && !cached && !out) inp = true;
  if (cached && write) direction = write12h ? 'cacheWrite12h' : 'cacheWrite30m';
  else if (cached) direction = 'cachedInput';
  else if (out) direction = 'output';
  else if (inp) direction = 'input';

  return { modelTokens: leftover, offer, scope, direction, context, excluded };
}

/**
 * The meter name describes the meter itself; the SKU name can belong to another meter. The Retail API publishes
 * some new meters under a reused SKU name, e.g. the GPT-6.3 Astra Standard meter "6.3 astra ShortCo Inp Std Gl
 * 1M Tokens" has the SKU name "61 terra ShortCo Inp Flex Gl" and Fireworks meters have SKU names like
 * "Fireworks Model bd". So the meter name is decoded first, and the SKU name only when the meter name does not
 * describe a token price on its own (e.g. "- 1M Tokens").
 */
export function decodeMeter(item: Pick<RetailItem, 'meterName' | 'skuName'>): Decoded {
  const fromMeter = decodeSku(item.meterName);
  if (fromMeter.excluded || (fromMeter.modelTokens.length > 0 && fromMeter.direction && fromMeter.scope)) return fromMeter;
  return decodeSku(item.skuName);
}

const OPENAI_NUMERIC_PRODUCTS = new Set(['Azure OpenAI GPT5', 'Azure OpenAI GPT6', 'Azure OpenAI PP FT GPT4s']);

/** Returns display name + stable lower-case key for a model, or null if the tokens do not describe a model. */
export function modelIdentity(productName: string, tokensIn: string[]): { key: string; name: string; dashed: boolean } | null {
  let tokens = [...tokensIn];
  if (tokens.length === 0) return null;

  // "56luna" -> "5.6 luna", "6sol" -> "6 sol", and a bare "54" after "gpt" -> "5.4"
  tokens = tokens.flatMap((t, idx) => {
    const m = /^(\d)(\d)?(luna|sol|terra|astra)$/i.exec(t);
    if (m) return [m[2] ? `${m[1]}.${m[2]}` : m[1], m[3]];
    if (/^[56]\d$/.test(t) && (idx === 0 || tokens[idx - 1].toLowerCase() === 'gpt')) return [`${t[0]}.${t[1]}`];
    // US data zone meters are written "US DZ" and "USA DZ"; keep one spelling so they share a model.
    if (/^usa$/i.test(t)) return ['US'];
    return [t];
  });
  if (tokens[0].toLowerCase() === 'fw') tokens[0] = 'Fireworks';

  const first = tokens[0].toLowerCase();
  let dashed = productName.startsWith('Azure OpenAI');
  if (OPENAI_NUMERIC_PRODUCTS.has(productName) && /^\d/.test(first)) tokens.unshift('gpt');
  else if (productName === 'Azure Grok Models' && /^\d/.test(first)) tokens.unshift('Grok');
  else if (productName === 'Azure Deepseek Models' && /^(v\d|r\d)/.test(first)) tokens.unshift('DeepSeek');
  else if (productName === 'Azure Mistral Models' && ['large', 'medium', 'small'].includes(first)) tokens.unshift('Mistral');
  else if (productName === 'Azure Kimi' && /^k\d/.test(first)) tokens.unshift('Kimi');
  else if (productName === 'MAI Models' && first !== 'mai') tokens.unshift('MAI');
  else if (productName === 'Azure Baseten Models') {
    // Baseten hosts models that other providers sell too (e.g. Kimi K3.1 Pro on Fireworks) at other prices,
    // so the provider is part of the name, as "FW" meters become "Fireworks …".
    if (/^(v\d|r\d)/.test(first)) tokens.unshift('DeepSeek');
    else if (first === 'ds') tokens[0] = 'DeepSeek';
    tokens.unshift('Baseten');
  }

  if (tokens[0].toLowerCase() === 'gpt') dashed = true;
  const name = tokens.join(dashed ? '-' : ' ');
  const key = tokens.join('-').toLowerCase();
  if (!/[a-z0-9]/i.test(key)) return null;
  return { key, name, dashed };
}

const SCOPE_FROM_PTU_NAME: [RegExp, Scope][] = [
  [/data\s*zone/i, 'datazone'],
  [/global/i, 'global'],
  [/regional/i, 'regional'],
];

function scopeFromPtuName(name: string): Scope | null {
  for (const [re, s] of SCOPE_FROM_PTU_NAME) if (re.test(name)) return s;
  return null;
}

// The Retail API lists priority meters in every region, but Microsoft Learn ("Enable priority processing")
// publishes which model is available per region for Global and Data Zone standard; regional is unsupported.
// `priority` is that table (scraped by `npm run refresh:priority`); without it nothing is filtered.
function priorityAllowed(priority: PriorityAvailabilityFile | undefined, scope: Scope, region: string, modelKey: string): boolean {
  if (!priority || Object.keys(priority.scopes).length === 0) return true;
  const models = priority.scopes[scope]?.[region];
  return !!models && (models.includes(modelKey) || models.includes(modelKey.replace(/-\d{4,8}$/, '')));
}

export function parseRetailItems(items: RetailItem[], priority?: PriorityAvailabilityFile): ParseResult {
  const prices = new Map<string, TokenPrice & { tier: number }>();
  const ptuRates: Partial<Record<Scope, PtuRate>> = {};
  const unmatched: ParseResult['unmatched'] = [];
  let skipped = 0;

  for (const item of items) {
    // Provisioned throughput: rates are per deployment type and shared by all models.
    if (/^Provisioned Managed/i.test(item.skuName) && item.unitOfMeasure.toLowerCase().includes('hour')) {
      const scope = scopeFromPtuName(item.skuName);
      if (!scope) continue;
      const rate = (ptuRates[scope] ??= { scope });
      const ref = meterRef(item);
      if (item.type === 'Reservation') {
        if (item.reservationTerm === '1 Month') rate.reservation1m ??= { price: item.retailPrice, meter: ref };
        if (item.reservationTerm === '1 Year') rate.reservation1y ??= { price: item.retailPrice, meter: ref };
      } else if (item.type === 'Consumption') {
        // Prefer the Azure OpenAI product; every product carries the same rate.
        if (!rate.hourly || item.productName === 'Azure OpenAI') rate.hourly = { price: item.retailPrice, meter: ref };
      }
      continue;
    }

    if (item.type !== 'Consumption' || SKIPPED_PRODUCTS.has(item.productName)) { skipped++; continue; }
    const factor = unitFactor(item.unitOfMeasure);
    if (factor === null) { skipped++; continue; }

    const d = decodeMeter(item);
    if (d.excluded) { skipped++; continue; }
    if (!d.direction || !d.scope) {
      unmatched.push({ skuName: item.skuName, productName: item.productName, reason: !d.direction ? 'no token direction' : 'no deployment scope' });
      continue;
    }
    const id = modelIdentity(item.productName, d.modelTokens);
    if (!id) {
      unmatched.push({ skuName: item.skuName, productName: item.productName, reason: 'no model name' });
      continue;
    }
    if (d.offer === 'priority' && !priorityAllowed(priority, d.scope, item.armRegionName, id.key)) { skipped++; continue; }

    const k = [id.key, d.offer, d.scope, d.direction, d.context].join('|');
    const existing = prices.get(k);
    if (existing && existing.tier <= item.tierMinimumUnits) continue;
    prices.set(k, {
      modelKey: id.key,
      modelName: id.name,
      offer: d.offer,
      scope: d.scope,
      direction: d.direction,
      context: d.context,
      pricePerMillion: item.retailPrice * factor,
      meter: meterRef(item),
      tier: item.tierMinimumUnits,
    });
  }

  return {
    prices: [...prices.values()].map(({ tier: _tier, ...p }) => p),
    ptuRates,
    unmatched,
    skippedCount: skipped,
  };
}
