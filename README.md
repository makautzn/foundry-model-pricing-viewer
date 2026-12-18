# Foundry Model Pricing Viewer

Local single-page app to compare the monthly cost of a Microsoft Foundry model across all deployment types
(Standard, Priority Processing, Provisioned, Batch × Global / Data Zones / Regional), laid out like the
"Foundry Model Offerings" graphic. The tree fills the page; click **Foundry Models** to open the configuration
pane (model, region, currency, TPM/RPM workload, cache, discount, reservation). Hover a deployment type to see
the price details in a bubble. Use the header toggle for light/dark mode (defaults to your OS setting and is remembered).

## Run

```powershell
npm install
npm run dev      # http://localhost:5173 (Vite dev middleware + price proxy)
# or
npm run build
npm start        # serves ./dist + price proxy on http://localhost:5173 (PORT to change)
npm test         # unit tests (parser, PTU sizing, cost engine)
```

## Data sources (official only)

| Data | Source | How |
| --- | --- | --- |
| Token, PTU and reservation prices | [Azure Retail Prices REST API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices) (`serviceName eq 'Foundry Models'`, `api-version=2023-01-01-preview`) | Fetched by the local Node proxy (`server/`), cached 24 h in `.cache/`. The API sends no CORS headers, so a browser cannot call it directly. |
| PTU sizing per model (input TPM per PTU, output-to-input ratio, min / increment, normalized-token weights for GPT-6+) | [Determine PTU sizing for a workload](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/provisioned-throughput-sizing) | Scraped into `src/data/ptu-sizing.json` by `npm run refresh:ptu`. There is no API for this table, so re-run the script when the page changes. |

## How prices are computed

- **Pay-as-you-go** (Standard / Priority / Batch): `input × (1 − cache) × input price + input × cache × cached-input price + output × output price`, using average load = peak × "average load vs. peak" over "hours per month" (default 730).
- **Provisioned**: PTUs are sized for *peak* load with the Learn formulas (`normalized TPM = input × (1 − cache) + ratio × output`, `PTUs = normalized TPM ÷ input TPM per PTU`, rounded up to the model's increment and minimum). GPT-6 and newer use the normalized-token weights. Cost = PTUs × hourly rate × hours, or the 1-month / 1-year reservation price per PTU. The bubble also shows the average-load break-even versus Standard of the same scope.
- **Negotiated discount** is a flat percentage applied to every deployment type.

## Things to know

- The Retail Prices API has no model / offer / scope fields for Foundry Models; they are encoded in abbreviated meter names (`5.6 sol ShortCo Inp Std DZ`). `src/lib/meterParser.ts` decodes them. Meters it cannot classify are listed under "Data diagnostics" at the bottom of the page; fine-tuning, hosting, tool, image, audio and per-page meters are intentionally ignored.
- PTU rates are per deployment type, not per model; the model only changes the number of PTUs. PTU is shown only for models that have published sizing parameters.
- Prices are retail list prices (non-USD values are indicative). Cache-write tokens are not modeled. Validate PTU counts with a benchmark, as the Learn page recommends.
- The "Priority Processing" leaves under Standard Global / Data Zones and the New / Coming Soon / SLA badges follow the graphic; actual availability is derived from published meters (greyed-out = no meter).
- The green highlight marks the cheapest real-time option; Batch is asynchronous and not highlighted. The Batch Global bubble also shows the Flex tier price where published.
- Regions in the dropdown are a curated list of common Azure regions.
