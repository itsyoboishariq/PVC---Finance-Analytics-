# Phase 4 (Part 2): Saved workspaces and executive overview

Branch: `feature/phase-3-strategy-studio`. The changes are in Strategy Studio plus one small change to the model app's Benchmarks tab, which now sends forecast attainment. The financial engine and the Excel workbook are unchanged.

## What was added

### Saved research workspaces
Files: `strategy_studio/workspace_store.py`, the `/api/workspaces*` endpoints, `static/workspaces-ui.js`.

**What a workspace holds**
- a name (up to 80 characters), tags (up to 10, de-duplicated without regard to case) and notes
- the Studio inputs: starting profile, both spending levers and their on/off state, objective, historical context, and the question for the analyst
- the last evidence run, if it matches the current inputs:
  - findings, the evidence index, peers, regressions and action groups
  - AI analyst notes
  - compacted from about 690 KB to about 57 KB (regression rows dropped, 5 example rows kept per group)
- pinned evidence cards
- forecast attainment and the source scenario, when the plan came from the financial model

**Storage**
- One JSON file per workspace in `strategy_studio/data/workspaces/`. The folder is git-ignored.
- IDs are 32 hex characters. Writes go to a temporary file and are then swapped in, so a crash never leaves a broken file.
- Every field is validated, and the total is capped at 500 workspaces.

**API**

| Endpoint | What it does |
|---|---|
| `GET/POST /api/workspaces` | List or create |
| `GET/PUT/DELETE /api/workspaces/{id}` | Read, update or delete one |
| `POST …/{id}/duplicate` | Copy, optionally with a new name |
| `GET …/{id}/export` | Download a JSON file in the `saas-lab-workspace` v1 format |
| `POST /api/workspaces/import` | Import a file; renames it "(imported)" if the name is taken |

**UI**
- A **Workspaces** drawer, plus **Save** and a current-workspace label in the Strategy Studio top bar.
- In the drawer:
  - save or "Save as new", with tags and notes
  - templates: **Base Case**, **Aggressive GTM** (S&M +10 pp), **Conservative Runway** (S&M −5 pp, R&D −3 pp, profitability objective)
  - search and tag filters
  - one-click Open, Overview, Duplicate and Export, and a two-step Delete
  - Import JSON
- The label shows "unsaved changes" after edits.
- `/strategy?workspace=<id>` opens a workspace directly.
- The old browser-only "Save flow" is now an automatic draft.

### Executive overview (`/overview`)
Files: `strategy_studio/overview.py`, `static/overview.*`. The page is also in the sidebar.

**Choosing a workspace.** Pick a saved workspace from the list. Its numbers are always recomputed from its inputs with the current data, so an old or imported file can't show stale or altered statistics. Saved AI notes are shown as saved, with their citations re-checked, and are flagged if the inputs have changed since.

**Four KPI cards**

| Card | Shows |
|---|---|
| Rule of 40 | Baseline → proposed |
| Net budget shift | Total and per lever, $/year and pp of revenue |
| Peer cohort alignment | Strong ≤ 0.5, Moderate ≤ 1.0, Weak > 1.0 median distance to the 8 nearest peers, plus each proposed lever's percentile among them |
| Forecast attainment | Actual vs forecast revenue from the model's actuals, with green/amber/red status, or a note on how to link actuals |

**Strategic decision matrix.** The levers sit side by side, compared on:
- the change and budget
- position among peers
- the adjusted regression, with a zero-crossing badge
- what similar companies did (the action group matching the change, vs held steady)
- key risks and trade-offs
- the AI note, if any

Every cell cites its evidence.

**Below the matrix**
- plan-level risks
- pinned evidence (or the computed findings)
- AI notes
- your notes
- an evidence appendix, where each citation tag lands

**Exports**
- **Print / save as PDF:** a dedicated print layout without navigation, on a white page, with page-break control.
- **Download brief (.md):** `GET /api/workspaces/{id}/brief`, a formatted Markdown brief with summary table, decision matrix, risks, evidence, AI notes, notes and limitations.

### Forecast attainment from the financial model
When you click "Find public peers" or "Build a strategy flow" in the model app, any actuals you've entered are summarized (revenue and EBIT to date, red and amber counts) and sent along with the profile. Studio validates each field, drops anything unexpected, and saves it with the workspace.

## Final verification

| Check | Result |
|---|---|
| Main app `pytest tests` | **125 passed** (including Excel parity) |
| Strategy Studio `unittest` | **46 passed**, 8 of them new in `tests/test_workspaces.py`: CRUD, tags, what's stored, compaction, validation and path-traversal IDs, duplicate/export/import round-trip and bad files, overview KPI maths, matrix action groups, risks, attainment status, recomputing tampered evidence, stale AI flag, brief content, pages with no-cache |
| HTTP sweep of both running apps | **63/63 returned 200/201**: every page, every bundled script and stylesheet, every API endpoint, and the full workspace lifecycle |
| Credential audit | All 56 files changed vs `main`: no key, token, private-key or password patterns. Only the fake `test-secret` placeholders in mocked tests. `ai.local.json` and `data/workspaces/` are git-ignored. |
| Engine | `model_engine/` and the workbook untouched |

**Browser checks (1440px and 375px)**
- save, template, then save again
- tag chips
- reopen restores levers, pins, findings and notes without re-running
- overview KPIs and matrix
- print layout
- attainment via the bridge (91% shown amber)
- no page overflows at phone width

The test workspaces I created were deleted afterwards.

## Not covered

1. **Two-window handoff:** never clicked through in a real browser. The preview browser can't open a second window, so Studio's side was tested with a simulated opener.
2. **Live AI:** no key is configured, so the analyst and its evidence citations were tested with mocked responses only.
3. **Real print dialog:** the print layout was checked by applying the print styles on screen, not through an actual print dialog or PDF.
4. **Server-side PDF:** "export" is the browser's Save as PDF plus a Markdown brief. A server-generated PDF would need a new dependency.
5. **Users, sharing and access:** workspaces have no users, permissions or sharing beyond JSON files. Anyone who can reach the local app can edit or delete them.
6. **History and recovery:** no version history or undo for workspaces. Delete is permanent.
7. **Linking to model scenarios:** a workspace records the scenario name as text only; it doesn't link to the saved scenario.
8. **Where actuals live:** in one browser's storage, not on the server and not per scenario.
9. **Live news and data refresh:** still out of scope, as in earlier phases.
10. **Phase 3 citations:** the dashboard's "Ask live AI" answer and the side chat still don't cite evidence IDs.
11. **Frontend tests:** neither app has a frontend test framework; UI behaviour was checked by hand in the browser.

## Problems I ran into while building

1. **Stale browser cache:** Strategy Studio sent no cache headers, so browsers kept old scripts after updates. Fixed with `Cache-Control: no-cache` on pages and static files.
2. **No second window in the preview:** the in-app browser replaces the page on `window.open`, so the two-window handoff couldn't be tested end to end.
3. **Revenue rounding in Studio:** Studio rounded revenue to $10K and blocked anything below $10K, so a $7.4K plan was imported as $10K. Fixed (minimum $100, full precision).
4. **Page-wide CSS rules:** rules like `svg{width:100%}` blew up icon badges to full width on two pages. Fixed by scoping them to chart containers.
5. **Wide tables on phones:** tables made grid layouts wider than a phone screen in the model app's new tabs. Fixed with `min-width: 0`.
6. **Negative zero:** floating-point noise printed "−0.0" for the Rule of 40. Fixed on client and server.
7. **Missing input styles:** new inputs in the model app showed the browser's white default styling until the app's `form-input` class was applied.
8. **Untracked build folder:** `frontend/dist` is git-ignored but tracked on `main`. Each rebuild deletes the old hashed files and adds new untracked ones, so they need `git add -f` when committing.
9. **Two test runners:** the root `pytest tests` doesn't include Studio's tests, which need Studio's own `.venv` (Python 3.13; the root uses 3.14).
10. **Auto-mode block:** reading the local AI credential file was blocked. I never needed it.

## Risks that will cause problems later (most important first)

1. **None of Phases 3 and 4 is committed:** 42 changed and new files, about 4,000 lines, exist only on this computer. A disk problem or a stray `git checkout` would lose them. Commit and push the branch soon.
2. **The model app's API accepts calls from any website:** `backend/main.py` sets `allow_origins=["*"]` with `allow_credentials=True`. Any page you visit could call `127.0.0.1:8000` and, for example, delete saved scenarios. This predates these phases. Restrict it to the app's own origins.
3. **Pinned peer cards are positional:** `P1`…`P8` mean "the Nth closest peer". If the data or weights change, a pin can silently point to a different company. Pins should store the peer's `row_id`.
4. **Fixed ports and URLs:** `127.0.0.1:8771` for Studio and `8000`/`3000` for the model app are hard-coded in the bridge and Benchmarks tab. Hosting or changing ports breaks the handoff silently. Move them to configuration.
5. **No authentication anywhere:** fine on localhost, unsafe the moment either app is exposed on a network. The workspace API can create and delete files.
6. **Committing build files:** because `frontend/dist` is ignored but tracked, a commit can easily miss the new bundle or keep deleted ones, giving a blank page on `main`. The model app's `index.html` also has no no-cache header, so a stale page could ask for bundles that no longer exist.
7. **Actuals tied to month numbers:** they're keyed to months 1–23 of the current workbook timeline (Jul 2026 onward). If the workbook's start month or horizon changes, saved actuals line up with the wrong months, with no warning.
8. **Two Python environments, two test runners:** Studio uses Python 3.13, the root 3.14. Studio's tests also don't run from the root, so CI or teammates can miss half the suite. A single `make test` (or a CI workflow) should run both.
9. **Unpinned dependencies:** root `requirements.txt` uses `>=` ranges. Starlette already warns about `httpx` and the old 422 constant, so a future FastAPI or Starlette release can break the app or tests. Pin the versions.
10. **Studio scripts share globals:** `workspace.js`, `workspaces-ui.js`, `bridge.js` and `app.js` all rely on variables like `request`, `last`, `revision`, `pinned`, `useProfile` and `tab`. Renaming one breaks another with no test to catch it.
11. **Peer comparisons are easy to over-trust for small companies:** public filings rarely go below $25M of revenue. A $7K plan gets matched to $100M+ companies after clipping to the training range. The UI warns, but readers may still over-trust "Strong" alignment.
12. **Workspace files have no cross-process safety:** the lock only works inside one server process. Two Studio servers on the same folder, or a cloud-synced folder, could overwrite each other. There's no backup or versioning, and the cap is 500.
13. **Overview cache doesn't notice data rebuilds:** it's keyed by workspace and save time. If the research database is rebuilt while the app runs, overviews stay old until restart.
14. **AI request schema:** the structured-output schema is strict and lists valid evidence IDs. Changes to the OpenAI Responses API, or a model without strict JSON schema support, will break the analyst. It has never run against the live API.
15. **Rule of 40 before month 13:** it uses 3-month growth, annualized, which swings wildly for small numbers. Variance alerts for that metric will be noisy early on.
16. **Git author not set:** commits show `Rishit <rishit@Rachits-MacBook-Pro-2.local>`. Set `user.name` and `user.email` before committing so the history is attributed properly.
17. **Two meanings of "save":** "Scenarios" in the model app and "Workspaces" in Studio are separate and not linked, which may confuse users. Worth a naming or linking decision.
