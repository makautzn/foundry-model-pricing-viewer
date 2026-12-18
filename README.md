# Foundry Model Pricing Viewer

A local single-page app that shows what a Microsoft Foundry GenAI model costs per month across every deployment type, laid out like the "Foundry Model Offerings" graphic:

```
Foundry Models
├─ Standard             → Global · Data Zones · Regional  (+ Priority Processing under Global / Data Zones)
├─ Priority Processing  → Global · Data Zones
├─ Provisioned          → Global · Data Zones · Regional
└─ Batch                → Global · Data Zones
```

Only official sources are used: the [Azure Retail Prices REST API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices) and the Microsoft Learn page [Determine PTU sizing for a workload](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/provisioned-throughput-sizing).

## Features

- **Full-screen tree** of all deployment types with the monthly price on every leaf. The cheapest real-time option is highlighted; boxes with no published meter are greyed out and dashed.
- **Hover price bubble** per deployment type: token volumes and rates, PTU sizing steps, reservations, list price, negotiated discount, your price, blended price per 1M tokens and the source meters.
- **Configuration pane** (click **Foundry Models**): model, region, currency, workload as tokens per minute or requests per minute, input share, prompt cache rate, average load vs. peak, hours per month, PTU reservation (hourly / 1 month / 1 year) and the negotiated Azure discount.
- **Light and dark theme**, defaulting to your OS setting and remembered in the browser.
- Settings are persisted in `localStorage`. Numbers use German formatting (`18.396 $`, dot as thousands separator).

## Quick start

Requirements: Node.js 20 or newer.

```powershell
npm install
npm run dev      # http://localhost:5173 (Vite dev middleware + price proxy)
```

Or run the production build:

```powershell
npm run build
npm start        # serves ./dist + price proxy on http://localhost:5173 (set PORT to change)
```

Other scripts:

| Script | Purpose |
| --- | --- |
| `npm test` | Unit tests (meter parser, PTU sizing, cost engine) |
| `npm run typecheck` | TypeScript check |
| `npm run refresh:ptu` | Re-scrape the PTU sizing table from Microsoft Learn into `src/data/ptu-sizing.json` |
| `npm run diag` | List Retail Prices meters the parser cannot classify |

## Data sources

| Data | Source | How |
| --- | --- | --- |
| Token, PTU and reservation prices | Azure Retail Prices REST API (`serviceName eq 'Foundry Models'`, `api-version=2023-01-01-preview`) | Fetched by the local Node proxy in `server/`, cached for 24 h in `.cache/`. The API sends no CORS headers, so a browser cannot call it directly. |
| PTU sizing per model (input TPM per PTU, output-to-input ratio, minimum and increment, normalized-token weights for GPT-6 and newer) | Microsoft Learn: Determine PTU sizing for a workload | Scraped into `src/data/ptu-sizing.json`. There is no API for this table, so re-run `npm run refresh:ptu` when the page changes. |

The proxy exposes `GET /api/prices?region=<armRegionName>&currency=<code>[&refresh=1]`.

## How prices are computed

- **Pay-as-you-go** (Standard, Priority, Batch): `input × (1 − cache) × input price + input × cache × cached-input price + output × output price`. Volume is peak workload × "average load vs. peak" × hours per month (default 730).
- **Provisioned**: PTUs are sized for peak load with the Learn formulas: `normalized TPM = input × (1 − cache) + ratio × output`, then `PTUs = normalized TPM ÷ input TPM per PTU`, rounded up to the model's increment and minimum. GPT-6 and newer use the normalized-token weights instead. Cost is PTUs × hourly rate × hours, or the 1-month / 1-year reservation price per PTU. The bubble also shows the average-load break-even versus Standard of the same scope.
- **Negotiated discount** is a flat percentage applied to every deployment type. It does not replace your EA / MCA price sheet.

Example from the Learn page: GPT-5.2 with 100K TPM, 80 % input and no cache needs 75 PTUs on Data Zones (70.6 rounded up to the increment of 5).

## Project layout

```
server/        retail.mjs (paged Retail Prices fetch, cache, retry), server.mjs (static + /api/prices)
scripts/       scrape-ptu.mjs (Learn scraper), diagnose-meters.ts
src/lib/       meterParser.ts (meter names → model/offer/scope/price), pricing.ts (cost engine), types.ts
src/ui/        tree, bubble, format and DOM helpers, API client
src/data/      ptu-sizing.json (scraped sizing table)
src/main.ts    state, configuration pane, theme, layout
tests/         pricing.test.ts
```

## Things to know

- The Retail Prices API has no model / offer / scope fields for Foundry Models. They are encoded in abbreviated meter names (for example `5.6 sol ShortCo Inp Std DZ`), which `src/lib/meterParser.ts` decodes. Meters it cannot classify are listed under **Notes & data diagnostics**. Fine-tuning, hosting, tool, image, audio and per-page meters are ignored on purpose.
- PTU rates are per deployment type, not per model; the model only changes the number of PTUs. PTU is shown only for models with published sizing parameters.
- Prices are retail list prices; non-USD values are indicative. Cache-write tokens are not modeled. Validate PTU counts with a benchmark, as the Learn page recommends.
- The extra Priority Processing leaves under Standard and the New / Coming Soon / SLA badges follow the graphic. Actual availability comes from the published meters (greyed out means no meter).
- Batch is asynchronous, so it is never highlighted as cheapest. The Batch Global bubble also shows the Flex tier price where published.
- The region dropdown is a curated list of common Azure regions.
