# Foundry Model Pricing Viewer

A local single-page app that shows what a Microsoft Foundry GenAI model costs per month across every deployment type, laid out like the "Foundry Model Offerings" graphic:

```
Foundry Models
├─ Standard             → Global · Data Zones · Regional
├─ Priority Processing  → Global · Data Zones
├─ Provisioned          → Global · Data Zones · Regional
└─ Batch                → Global · Data Zones
```

Only official sources are used: the [Azure Retail Prices REST API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices) and the Microsoft Learn page [Determine PTU sizing for a workload](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/provisioned-throughput-sizing).

## Features

- **Full-screen tree** of all deployment types with the monthly price on every leaf. The cheapest real-time option is highlighted; boxes with no published meter are greyed out and dashed. Leaves show the applied discount (for example `/mo · −20%`). With a PTU reservation selected, Provisioned leaves add a line with the term (`1-month res.` / `1-year res.`), or `no res. price` where the Retail API publishes no reservation for that deployment type and the hourly price is used.
- **Fits the window**: tree, charts and configuration fill the window without page scrolling. Box and font sizes follow the space the tree has, and long prices (tens of millions, yen) shrink to fit their box. Windows narrower than 1,200 px show the configuration below the tree and the page scrolls; on phones the charts also move below the tree.
- **Offer and deployment-type filter**: click an offer (Standard, Priority Processing, Provisioned, Batch) to clear the current model and region and restrict both dropdowns to what is published for that offer. Click a deployment type (Global, Data Zones, Regional) to narrow further to that offer and deployment type (this also clears model and region). The two lists narrow each other (picking a region shows only its models, picking a model shows only the regions that offer it). Click a deployment type again to release just that level, or the offer again to release everything and restore the previous selection; the lists update each time. Workload and discount stay untouched.
- **Hover price bubble** per deployment type: token volumes and rates, PTU sizing steps, reservations, list price, negotiated discount, your price, blended price per 1M tokens and the source meters.
- **Configuration pane** (always visible on the right): model, region, currency, workload as tokens per minute or requests per minute, input share, prompt cache rate (cache reads), cache writes and cache retention (30 minutes / 12 hours; shown only for GPT-6 and newer, which publish cache-write prices), average load vs. peak, hours per month, PTU reservation (hourly / 1 month / 1 year) and the negotiated Azure discount. Changes update the tree and the charts immediately. An empty number field counts as 0 (and shows 0 once you leave it).
- **Charts** in the full-width row below the deployment types, collapsible (open by default), with six tabs. They are drawn to fill the space left below the tree; when that space is wide and short, the caption, legend and note sit beside the chart. They cover every deployment type that is published for the selected model and region, including Batch (marked as asynchronous):
  - **Per 1M tokens**: your monthly price ÷ the tokens processed a month, so pay-as-you-go and Provisioned compare on the same volume. Green marks the lowest real-time price, as in the tree.
  - **By load**: monthly cost from 0 to 100 % average load. Pay-as-you-go grows linearly, Provisioned (hourly, 1-month and 1-year) stays flat. Markers show the break-even load against Standard; the note also names PTU pricings that would need more than 100 %.
  - **By volume**: monthly cost from 1/100 to 100 × your peak TPM, on log scales. Provisioned steps with the model's minimum PTUs and increment. The note shows from which peak each PTU pricing stays below Standard.
  - **Breakdown**: what each monthly price is made of (input, cached input, cache writes, output or PTUs). Your discount is shown as a hatched segment, so the whole bar is the list price.
  - **PTU terms**: hourly vs. 1-month vs. 1-year reservation for the same PTUs, with the saving against hourly. The pricing the tree uses is outlined.
  - **List prices**: retail input, cached-input, cache-write (for the selected retention, where published) and output price per 1M tokens of every pay-as-you-go deployment type, plus the PTU-hour rates.

  **By load** and **By volume** show one deployment type scope at a time (Global, Data Zones or Regional). Hovering (or keyboard-focusing) a bar, line or legend entry shows the exact values and outlines the matching box in the tree. The open state, tab and scope are remembered.
- **Section tooltips**: hover (or keyboard-focus) the numbered headers 1–4 of the configuration pane to see how that section influences the final price.
- **Offer tooltips**: hover (or keyboard-focus) an offer box (Standard, Priority Processing, Provisioned, Batch) for a short explanation of the offer (billing, latency, availability, typical use) with links to the official Microsoft Learn documentation. The tooltip stays open while you move the pointer onto it, Tab moves from the offer box into its links, and clicking the box (to filter) closes it so the deployment types below stay clickable.
- **Light and dark theme**, defaulting to your OS setting and remembered in the browser.
- Settings are persisted in `localStorage`. Numbers use German formatting (`18.396 $`, dot as thousands separator).

## Quick start

Requirements: Node.js 24 (or 22.18+), because the server imports the TypeScript meter parser directly.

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
| `npm run refresh:priority` | Re-scrape the priority-processing region/model availability from Microsoft Learn into `src/data/priority-availability.json` |
| `npm run refresh` | Both of the above |
| `npm run diag` | List Retail Prices meters the parser cannot classify |
| `npm run validate:calculator` | Cross-check the Azure OpenAI prices against the [Azure Pricing Calculator](https://azure.microsoft.com/pricing/calculator/) (see below); exits with code 1 on a difference |

## Data sources

| Data | Source | How |
| --- | --- | --- |
| Token, PTU and reservation prices | Azure Retail Prices REST API (`serviceName eq 'Foundry Models'`, `api-version=2023-01-01-preview`) | Fetched by the local Node proxy in `server/`, cached for 24 h in `.cache/`. The API sends no CORS headers, so a browser cannot call it directly. |
| PTU sizing per model (input TPM per PTU, output-to-input ratio, minimum and increment, normalized-token weights for GPT-6 and newer) | Microsoft Learn: Determine PTU sizing for a workload | Scraped into `src/data/ptu-sizing.json`. There is no API for this table, so re-run `npm run refresh:ptu` when the page changes. |
| Priority processing availability (model × region, for Global and Data Zone standard) | Microsoft Learn: Enable priority processing for Microsoft Foundry Models | Scraped into `src/data/priority-availability.json`; re-run `npm run refresh:priority` when the page changes. |

The proxy exposes `GET /api/prices?region=<armRegionName>&currency=<code>[&refresh=1]` and `GET /api/availability`, which crawls the Foundry Models meters of all regions once (about 10 s, cached for 24 h) and returns which models each offer and deployment type covers per region (plus which PTU scopes have an hourly rate).

### Validation against the Azure Pricing Calculator

`npm run validate:calculator` is a development check; the app never uses the calculator. It loads the price sheet that the calculator's "Azure OpenAI" product renders (`azure.microsoft.com/api/v3/pricing/openai-service/calculator`, the request the calculator page makes; it is not a documented API). It decodes the Retail Prices API meters with the app's own parser and compares every viewer region for:
- each language model, deployment type (Global, Data Zone, Regional, Batch, Priority Processing, Flex) and token type, including legacy GPT-3.5/GPT-4, o3 deep research and gpt-oss-120b;
- embeddings;
- the PTU hourly, 1-month and 1-year rates per deployment type.

Prices per 1,000 tokens are converted to per million. Realtime, audio and image entries are not compared. The report also lists models that only one side has.

The calculator's price sheet keeps a few GPT-5.6 prices under misleading keys. The script maps them the way the calculator UI shows them (checked in the calculator for GPT-5.6 sol, terra and luna):
- `<model>-short-context-global` / `<model>-long-context-global` hold the Flex tier.
- `<model>-long-context-area` holds Priority Processing Data Zone.
- The Standard prices are under `<model>-short-global` / `<model>-long-area`.

The script also reports the calculator's unused `gpt-5-priority-area` entry. The calculator UI offers no Priority Processing for GPT-5; the entry repeats the Standard Data Zone price, while the Retail meters `5 pp … Dz` are twice as high. It does not fail the check.

## How prices are computed

- **Pay-as-you-go** (Standard, Priority, Batch): `input × (1 − cache − writes) × input price + input × cache × cached-input price + input × writes × cache-write price + output × output price`. Cache writes (share and 30-minute or 12-hour retention) only apply to models that publish cache-write prices (GPT-6 and newer); reads and writes together are capped at 100 % of input. Volume is peak workload × "average load vs. peak" × hours per month (default 730).
- **Provisioned**: PTUs are sized for peak load with the Learn formulas: `normalized TPM = input × (1 − cache) + ratio × output`, then `PTUs = normalized TPM ÷ input TPM per PTU`, rounded up to the model's increment and minimum. GPT-6 and newer use the normalized-token weights instead: uncached input × 1, cached input × 0.05 or 0.1, cache writes × 1.25 (30 minutes) or 2.5 (12 hours), output × 5 (long context: input × 2, cache weights doubled, output × 7.5). Cost is PTUs × hourly rate × hours, or the 1-month / 1-year reservation price per PTU. The bubble also shows the average-load break-even versus Standard of the same scope.
- **Negotiated discount** is a flat percentage applied to all pay-as-you-go prices (Standard, Priority Processing, Batch) and to hourly PTU prices. PTU reservations (1 month / 1 year) are shown at list price; if a reservation is not published for a deployment type, the hourly price is used and the discount applies. The Provisioned break-even compares against Standard at your discounted price. It does not replace your EA / MCA price sheet.
- **Charts** reuse the same engine. **By load** keeps the PTU count sized for your peak and scales only the pay-as-you-go volume. **By volume** scales input and output TPM together (same input share) and re-sizes the PTUs for every point.

Example from the Learn page: GPT-5.2 with 100K TPM, 80 % input and no cache needs 75 PTUs on Data Zones (70.6 rounded up to the increment of 5).

## Project layout

```
server/        retail.mjs (paged Retail Prices fetch, cache, retry), server.mjs (static + /api/prices)
scripts/       scrape-ptu.mjs (Learn scraper), diagnose-meters.ts
src/lib/       meterParser.ts (meter names → model/offer/scope/price), pricing.ts (cost engine), chartData.ts (chart series from the engine), types.ts
src/ui/        tree, bubble, charts (charts.ts, svg.ts), format and DOM helpers, API client
src/data/      ptu-sizing.json (scraped sizing table), priority-availability.json (scraped priority availability)
src/main.ts    state, configuration pane, theme, layout
tests/         pricing.test.ts
```

## Deploy to Azure Container Apps

The repo includes an [azd](https://learn.microsoft.com/azure/developer/azure-developer-cli/) setup (`azure.yaml`, `Dockerfile`, `infra/`) that publishes the app as a public website without authentication:

- Resource group with a Container Apps environment, one container app (external HTTPS ingress, 1–3 replicas), Azure Container Registry (managed-identity pull, admin user disabled) and Log Analytics.
- The image is built remotely in ACR, so Docker is not required locally.
- The container runs as a non-root user and serves the SPA plus the `/api/prices` proxy on port 8080, with a `/healthz` endpoint, security headers and a CSP.
- The proxy only accepts the regions and currencies from `src/data/options.json`, caches per region and currency for 24 h, and limits manual refreshes to once every 15 minutes (`MIN_REFRESH_MS`).

```powershell
azd auth login
azd env new foundry-pricing
azd env set AZURE_SUBSCRIPTION_ID <subscription-id>
azd env set AZURE_LOCATION westeurope
azd up           # provision + build + deploy, prints the public URL (WEB_URL)
```

Environment variables read by the server: `PORT`, `HOST`, `CACHE_DIR`, `MIN_REFRESH_MS`. The first request for a region and currency after a restart fetches about 1,900 prices from the Retail Prices API and takes a few seconds; the cache lives on the container's ephemeral disk.

## Things to know

- The Retail Prices API has no model / offer / scope fields for Foundry Models. They are encoded in abbreviated meter names (for example `5.6 sol ShortCo Inp Std DZ`), which `src/lib/meterParser.ts` decodes. The meter name is decoded rather than the SKU name, because the API publishes some meters under another meter's SKU name (the GPT-6.3 Astra Standard meters carry `61 terra … Flex` SKU names); the SKU name is used only when the meter name does not describe a token price. Models of third-party hosts carry the provider in their name (`Fireworks …`, `Baseten …`), because the same model can be sold by several providers at different prices. Meters it cannot classify are listed under **Notes & data diagnostics**. Fine-tuning, hosting, tool, image, audio and per-page meters are ignored on purpose.
- PTU rates are per deployment type, not per model; the model only changes the number of PTUs. PTU is shown only for models with published sizing parameters.
- Prices are retail list prices; non-USD values are indicative. Cache writes are modeled only for models that publish cache-write meters (GPT-6 and newer); for older models they count as ordinary input. Validate PTU counts with a benchmark, as the Learn page recommends.
- The SLA badges follow the graphic. The graphic's second pair of Priority Processing boxes under Standard Global / Data Zones is left out, because it repeats the Priority Processing offer's Global and Data Zones prices. The "US only" badge on the priority Data Zones leaf reflects Microsoft Learn, which documents priority processing for Data Zone Standard (US) deployments only. Actual availability comes from the published meters (greyed out means no meter). Exception: the Retail API lists priority meters in every region, but Microsoft Learn documents priority processing only for specific models in specific Global and Data Zone (US) regions, so the app hides all other priority meters using `src/data/priority-availability.json` (re-scrape with `npm run refresh:priority`).
- Batch is asynchronous, so it is never highlighted as cheapest. The Batch Global bubble also shows the Flex tier price where published.
- The region dropdown is a curated list of common Azure regions.
