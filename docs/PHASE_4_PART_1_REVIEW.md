# Phase 4 (Part 1): Product integration and actuals vs forecast

Branch: `feature/phase-3-strategy-studio` (on top of the Phase 3 work).

The financial engine (`model_engine/`) and the Excel workbook are unchanged. The new code only reads the engine's monthly results. The Excel parity tests still pass, and new tests check that the engine output is identical before and after the new endpoints run. No new dependencies.

## What was added

### 1. Data bridge: projection → research profile
`backend/research_bridge.py`, `POST /api/benchmarks`

The active projection, including unsaved edits, is converted into the profile Strategy Studio matches on. It uses a 12-month window, ending at M23 by default, and you can pick the end month.

| Measure | How it's calculated |
|---|---|
| Annual revenue | Trailing 12 months of revenue. Fewer months are annualized. |
| Revenue growth | End-month revenue vs the same month a year earlier. Needs month 13 or later. |
| Gross margin | Gross profit / revenue over the window |
| Operating margin | EBIT / revenue over the window |
| Sales & marketing / revenue | OPEX lines in the "Sales & Marketing" category / revenue |
| R&D / revenue | OPEX lines in the "R&D" category / revenue |

- Values outside the research API's accepted ranges are shown but left out of the profile, with the reason.
- With fewer than three usable measures, the peer-search buttons are disabled.

**Handoff to Strategy Studio.** The new **Public Peer Benchmarks** tab has two buttons, **Find public peers** and **Build a strategy flow**.
- Each opens Strategy Studio (`127.0.0.1:8771`) in a new window and passes the profile with `window.postMessage`.
- Studio's `static/bridge.js` only accepts the message from the window that opened it, and only from the model app's local addresses (ports 8000 and 3000).
- It checks every value against the research bounds. Then it fills the peer form and runs the search, or fills the Strategy Studio inputs.
- Nothing goes into a URL, a file or storage.

Studio's peer form now accepts revenue down to $100 instead of $10K, which the research API already allowed. Small plans are imported at full precision.

### 2. Trajectory against public peers
Two charts, each with a log-scale ARR axis:
- Revenue growth (year over year)
- Operating margin (trailing 3 months)

Each chart overlays your monthly path on public-peer bands at $5M, $10M, $25M, $50M and $100M:
- Each band shows the 25th–75th percentile, with a median line.
- Hover or use the arrow keys to read values.

**How the peer bands are built**
- The source is the core recurring B2B software companies in `strategy_studio/data/company_year_panel.csv` (snapshot 2026-10-23), read-only.
- For each milestone, a company counts only if its crossing was actually observed: its first year at or above the milestone, with an earlier year below it.
- Annual revenue stands in for ARR.
- A band needs at least 5 companies.

**What the data shows.** Public filings rarely go below about $25M of revenue. Only 1, 1 and 2 companies cross $5M, $10M and $25M, so those milestones are shown as "too few companies" with no band. Real bands exist at $50M (18 companies) and $100M (57). A milestone table lists each band next to the month your plan reaches that milestone, if it does.

### 3. Actuals vs forecast
`backend/variance.py`, `POST /api/variance`, `POST /api/actuals/parse`, and the new **Actuals vs Forecast** tab.

**Entering actuals**
- Type actuals into a 23-month grid. Each cell shows the forecast as a grey placeholder.
- Or import a CSV:
  - Column names are flexible (for example `cogs`/`direct_costs` or `cash`/`cash_balance`).
  - Months can be written as `1`, `M5` or `2026-11`.
  - Amounts can use `$1,200`, and `(1,500)` means negative.
  - Bad cells are reported, never guessed.
- A template and a variance export are available.
- Entries are kept only in this browser (localStorage).

**What is compared, each month**

| Metric | Notes |
|---|---|
| Revenue, direct costs, operating expenses, EBIT | $ and % variance |
| Net customer adds | New minus churned. If those are blank, the change in ending customers. |
| Rule of 40 | Growth % + EBIT margin %. Year-over-year growth from M13; before that, 3-month growth annualized. Compared in points, since a percentage of a number near zero is meaningless. |
| Cash burn | Actual: the drop in the entered cash balance, or −EBIT when no balance is given. Forecast: −EBIT. |
| Runway | Cash / average burn over the last 3 months. Forecast cash = starting cash + cumulative forecast EBIT, because the model has no balance sheet. |

**Alerts**, using a 10% default threshold you can change:
- **Red:** more than 10% behind plan.
- **Amber:** 5–10% behind, or more than 10% ahead (the forecast may need revisiting).
- **Green:** otherwise.

Each status shows an icon and a label, not colour alone.

**Summary cards** show revenue, EBIT and burn to date, runway impact in months, and alert counts.

**Displays**
- A month × metric grid
- A line-by-line table for the selected month

## Quality checks

- **Main app:** `pytest tests` passes, **125 passed** (99 existing, including Excel parity, plus 26 new).
  - `tests/test_research_bridge.py` covers:
    - OPEX category mapping
    - the trailing-12-month maths
    - annualizing short windows, and growth needing 13 months
    - leaving out-of-range values out of the profile
    - zero revenue
    - the trajectory
    - band percentiles and crossing rules on synthetic data and on the real panel
    - milestone months
    - the endpoint, with an engine-unchanged check
    - fitting Studio's API limits
  - `tests/test_variance.py` covers:
    - $ and % variances
    - every status rule
    - Rule of 40 in both growth modes
    - net adds, burn and runway
    - cash derived from EBIT
    - missing inputs
    - cumulative totals
    - endpoint validation (duplicate months, month 24, negative revenue), with an engine-unchanged check
    - CSV parsing and its error messages
- **Strategy Studio:** **38 passed**. The new test checks that both pages load the bridge, that it trusts only the model app's addresses and the opener window, and that a $7K-revenue profile is accepted.
- **No engine or workbook changes:** `git diff model_engine Startup_Financial_Models.xlsx` is empty.
- **Credentials:** no key patterns in any changed or new file.
- **Browser, 1440px:**
  - Benchmarks shows the default plan ($7.4K ARR at M23) with all six measures used, sparse bands at $5M–$25M and real bands at $50M/$100M.
  - On the Actuals tab, typing 140 into M5 revenue flagged −23.1% in red at once and updated the summary cards.
- **Browser, narrow widths:** no page overflow on either tab (tables scroll inside their boxes), and the milestone labels stagger.
- **Handoff:** the preview browser can't open a second window, so the Studio receiver was tested on the page with a simulated opener:
  - A message from an unknown origin was ignored.
  - A valid message filled the peer form and ran the search (94 matches), then removed `?bridge=1` from the URL.
  - On the strategy page, it filled the inputs and listed the missing measure.

## Not done / for later

- The full two-window handoff was not clicked through in a real browser.
- Actuals are stored per browser, not per saved scenario or on the server.
- Peer bands rely on public filings, so there is almost no evidence below $25M. A private-company dataset would be needed for the smaller milestones.
- The model has no balance sheet, so forecast cash is starting cash plus cumulative EBIT. Working capital and capex are not included.
