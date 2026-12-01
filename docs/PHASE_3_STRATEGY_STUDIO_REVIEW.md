# Phase 3: Strategy Studio UX

Branch: `feature/phase-1-financial-reliability`. All changes are inside `strategy_studio/`. The main financial model app is untouched (its 99 tests still pass). No new dependencies.

Earlier phases followed the rule "Do not modify Strategy Studio". This phase was requested specifically for Strategy Studio, so that rule did not apply here.

## Problems found (from running the app at 1440px and 375px)

| Area | Problem |
|---|---|
| Navigation and styling | Each page had its own look. The dashboard had a dark sidebar, Strategy Studio a dark top bar, and Detailed Research a green-themed white header. Fonts, colours and heading sizes differed on all three. |
| Analyst panel | It opened by itself on every page once a chat existed, covering the content. |
| Empty boxes | Blank method panels before any run. "Unavailable" KPI cards. Half-empty chart cards. A large placeholder card in Strategy Studio. |
| Decision levers | Plain number inputs. The budget shift showed only inside the flow, and nothing showed the Rule of 40. |
| Flow diagram | Rebuilt from scratch on every keystroke. Nodes could not be clicked. |
| Peer matching | Only standardized gaps, shown in a collapsed list. No plain-language reason and no view of observed versus missing measures. |
| Regression | Adjusted and unadjusted estimates were shown as separate text. Nothing indicated whether a 95% range crossed zero, and the caveat sat in a collapsed section. |
| AI analyst | Findings, trade-offs and next tests were free text with no link to the evidence behind them. |
| Caching | Pages and scripts had no cache headers, so browsers could keep serving old copies after an update. |

## What changed

**Shared shell and design system** (`static/shell.css`, `static/shell.js`)
- One set of tokens for every page: colour, type, spacing, radius and chart colours.
- One topbar with the brand, page name and snapshot date. Page actions sit on the right (for example "Save flow" and the AI connection status).
- A collapsible sidebar linking Dashboard, Strategy Studio, Detailed Research and the API reference.
  - Collapsing it shrinks it to a 64px icon rail, and the choice is remembered.
  - The saved state is applied before the first paint and transitions are held until after load, so nothing jumps.
  - Below 820px it becomes an overlay with a backdrop. Escape or a tap outside closes it.
- `scrollbar-gutter: stable` stops sideways shifts when results change the page height.
- Empty containers are hidden:
  - KPI cards without a value
  - chart cards with no observations
  - method panels until a result exists
  - the Strategy Studio placeholder card
- The analyst panel uses the same styles. It no longer opens by itself, and it closes the inspector when opened (and the other way round).

**Reactive levers and node inspection** (`static/workspace.*`)
- Each lever has a slider and a number field that stay in sync. Each shows the budget shift in dollars at fixed revenue.
- A **Live impact** row updates on every input:
  - budget shift per year
  - operating margin, current → projected
  - Rule of 40, current → projected
  - growth needed to keep the Rule of 40 unchanged

  This is mechanical arithmetic at fixed revenue and growth, and is labelled "not a forecast".
- The flow is built once per set of decisions and then updated in place, within one animation frame. It doesn't flicker, and keyboard focus is kept.
- Clicking any node opens an inspector drawer that updates live:
  - **Starting profile**: the nearest peers, each with a full match explanation.
  - **Decision**: the lever's dollar figures; the trade-off at fixed revenue; peer values for that lever on a strip with "Now" and "Proposed" markers; a peer table including each peer's Rule of 40; and the regression and action groups once evidence has been run.
  - **Context**: the event window, its source link, and the overlap counts from the last run.
  - **Objective**: which outcome is measured, and the medians from the last run.

**Peer-match explanations** (`service.py`, `static/evidence.js`)
- Each match now includes extra fields (existing fields are unchanged):
  - `rationale`: a plain-language reason the match is relevant
  - `measure_status`: observed or missing, with weights
  - `observed_measures`
  - `share_of_distance` and `weight` for each reason
- Example rationale: *"Closest on revenue growth (30.0% yours vs 29.4%) and gross margin (75.0% yours vs 73.7%). Largest difference: annual revenue ($100M yours vs $133M), 41% of the distance. 6 of 6 selected measures observed… Fiscal year ending 2020-12-31, 1 year after IPO, disclosed 2021-02-24. Chosen on starting financials only; later outcomes were not used."*
- The explanation shows the rationale, a coverage bar, observed/missing chips (icon plus label) and a gap table. The table lists yours, theirs, the raw gap, the standardized gap and each measure's share of the distance. It's used on both Strategy Studio and Detailed Research.

**Regression presentation** (`static/evidence.js`)
- The unadjusted and adjusted models sit side by side. Each card shows:
  - the estimate per 10 pp
  - the 95% bootstrap range
  - a badge: "Excludes zero" (check) or "Crosses zero" (warning)
  - the controls, in-sample R² and RMSE
- An interval plot shows both models against a dashed zero line. A hollow point marks a range that crosses zero. It's built in HTML so the text stays sharp at phone width.
- A caveat banner always sits above the results: *historical association, not a guaranteed outcome.*
- A summary line explains how the estimate changed after controls.
- It's used on the dashboard, the Relationships tab and each Strategy Studio decision branch.

**Traceable evidence** (`workspace.py`, `static/evidence.js`)
- Every computed fact gets an ID:
  - `P1`–`P8`: peers
  - `R40`: Rule of 40
  - `SM-BUDGET`, `SM-UNADJ`, `SM-ADJ`, `SM-INC`, `SM-HELD`, `SM-RED`, plus the `RD-*` equivalents

  Each ID has a label and a detail line containing the exact numbers.
- **What the evidence shows** gives evidence-only findings computed from the data. Every sentence cites IDs, so this works without an API key.
- **AI analyst** citations:
  - The JSON schema requires `headline_evidence`, `finding_evidence`, `tradeoff_evidence` and `next_test_evidence`. Each is an enum of the real IDs.
  - The instructions allow only numbers that appear in the cited evidence.
  - The server drops unknown IDs, and the page flags any statement left without evidence ("No linked evidence").
- Citation tags are buttons. Clicking one scrolls to the table row, chart row or card it names, opens it if it's collapsed, and highlights it. An evidence index at the end lists every item with SEC filing links.

**Other**
- Charts on all three pages share the same colours and round axis ticks. Legend text no longer uses the series colour.
- A `Cache-Control: no-cache` header for pages and `/static/` makes browsers revalidate (ETag) after updates.
- Removed `side-agent.css`; its styles are now in `shell.css`.

## Quality checks

- Strategy Studio: `python -m unittest discover -s tests`: **37 passed** (28 existing + 9 new in `tests/test_phase3.py`). The new tests cover:
  - match shares, status and rationale; missing measures
  - Rule of 40 arithmetic
  - unique evidence IDs, and every highlight citing a real ID
  - wording about crossing zero
  - citation clean-up
  - a mocked AI call checking the ID enum in the schema, and that the key isn't echoed
  - all pages loading the shared shell
- Main app: `pytest tests`: **99 passed**.
- Credentials:
  - no key patterns in any changed or new file
  - `ai.local.json` is still git-ignored and untracked
  - `/api/ai/status` reports configuration without a key
  - the mocked AI test confirms the test key never appears in responses
- Browser, 1440px:
  - all three pages share the shell
  - the collapsed sidebar persists across pages with no jump
  - moving the S&M slider to 55% updates the lever, flow node, Live impact row and open inspector at once (+$15.0M, margin −30.0%, Rule of 40 0.0)
  - "Run evidence" shows cited findings
  - clicking `SM-ADJ` highlights the adjusted card and its plot row
  - clicking `P2` opens and highlights the Everbridge row
  - the Relationships tab default run matches the documented 267 rows / 74 companies, +2.87 → +1.02 pp
- Browser, 375px: no page overflows sideways on any of the three pages, including Strategy Studio results. The sidebar becomes an overlay. No console errors.

## Not done / ideas for later

- Live AI calls were not run: no API key is configured here. The citation flow is covered by a mocked test, and a sample response was rendered in the browser.
- The dashboard's "Ask live AI" answer and the side-panel chat don't cite evidence IDs yet. Only the Strategy Studio analyst, which produces findings, trade-offs and recommendations, does.
- The relationship scatterplots keep their simple min/max layout; only their ticks were rounded.
- No frontend test framework exists. UI behaviour was checked in the browser.
