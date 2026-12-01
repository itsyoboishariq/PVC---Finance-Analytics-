"""Phase 4: bridge from the monthly projection to the research profile and peer milestone bands."""
import math

import pytest
from fastapi.testclient import TestClient

from backend import research_bridge as rb
from backend.main import app
from model_engine import get_default_assumptions, run_financial_model

client = TestClient(app)


@pytest.fixture(scope="module")
def model():
    a = get_default_assumptions()
    return a, run_financial_model(a)


def test_monthly_series_maps_opex_categories(model):
    a, r = model
    series = rb.monthly_series(r, a)
    assert len(series) == 23
    sm = sum(o.value for o in a.opex if o.category == "Sales & Marketing")
    rd = sum(o.value for o in a.opex if o.category == "R&D")
    for row, m in zip(series, r.monthly_results):
        assert row["revenue"] == m.total_mrr
        assert row["sales_marketing"] == pytest.approx(sm)
        assert row["research_development"] == pytest.approx(rd)
        assert row["ebit"] == m.ebit


def test_profile_uses_trailing_twelve_months(model):
    a, r = model
    series = rb.monthly_series(r, a)
    p = rb.research_profile(series)
    last12 = r.monthly_results[-12:]
    revenue = sum(m.total_mrr for m in last12)
    assert p["end_month"] == 23 and p["window_months"] == 12
    assert p["profile"]["revenue"] == pytest.approx(revenue)
    assert p["profile"]["gross_margin"] == pytest.approx(sum(m.gross_profit for m in last12) / revenue)
    assert p["profile"]["operating_margin"] == pytest.approx(sum(m.ebit for m in last12) / revenue)
    assert p["profile"]["revenue_growth"] == pytest.approx(r.monthly_results[22].total_mrr / r.monthly_results[10].total_mrr - 1)
    assert p["profile"]["sales_marketing_ratio"] == pytest.approx(150 * 12 / revenue)
    assert p["ready_for_peer_search"] and p["usable_measures"] == 6


def test_short_window_is_annualized_and_growth_needs_13_months(model):
    a, r = model
    series = rb.monthly_series(r, a)
    p = rb.research_profile(series, end_month=6)
    six = sum(m.total_mrr for m in r.monthly_results[:6])
    assert p["window_months"] == 6
    assert p["profile"]["revenue"] == pytest.approx(six * 2)
    growth = next(f for f in p["fields"] if f["key"] == "revenue_growth")
    assert growth["value"] is None and "13 months" in growth["note"]
    assert "revenue_growth" not in p["profile"]


def test_out_of_range_values_are_left_out_of_the_profile(model):
    a, r = model
    series = [dict(row, ebit=-row["revenue"] * 9) for row in rb.monthly_series(r, a)]  # -900% margin
    p = rb.research_profile(series)
    margin = next(f for f in p["fields"] if f["key"] == "operating_margin")
    assert margin["value"] == pytest.approx(-9) and not margin["in_research_range"]
    assert "operating_margin" not in p["profile"]


def test_zero_revenue_gives_undefined_ratios():
    series = [{"label": f"M{i}", "revenue": 0.0, "gross_profit": 0.0, "ebit": -100.0, "sales_marketing": 10.0,
               "research_development": 5.0} for i in range(1, 13)]
    p = rb.research_profile(series)
    assert p["profile"] == {} and not p["ready_for_peer_search"]
    assert all(f["value"] is None for f in p["fields"] if f["key"] != "revenue")


def test_trajectory_points(model):
    a, r = model
    pts = rb.trajectory(rb.monthly_series(r, a))
    assert pts[0]["arr"] == pytest.approx(r.monthly_results[0].total_mrr * 12)
    assert pts[11]["yoy_growth"] is None and pts[12]["yoy_growth"] is not None
    m = r.monthly_results[3:6]
    assert pts[5]["operating_margin_t3m"] == pytest.approx(sum(x.ebit for x in m) / sum(x.total_mrr for x in m))


def test_milestone_bands_only_use_observed_crossings():
    rows = []
    for i in range(6):  # six companies crossing $50M with growth 10%..60%
        rows += [{"company_id": f"c{i}", "company_name": f"C{i}", "ticker": f"T{i}", "period_end": "2015-12-31",
                  "revenue": 40e6, "revenue_growth": 0.1, "operating_margin": -0.5},
                 {"company_id": f"c{i}", "company_name": f"C{i}", "ticker": f"T{i}", "period_end": "2016-12-31",
                  "revenue": 55e6, "revenue_growth": 0.1 * (i + 1), "operating_margin": -0.1 * i}]
    rows.append({"company_id": "big", "company_name": "Big", "ticker": "B", "period_end": "2016-12-31",
                 "revenue": 500e6, "revenue_growth": 5.0, "operating_margin": 0.9})
    bands = {b["milestone"]: b for b in rb.milestone_bands(rows)}
    b50 = bands[50e6]
    assert b50["companies_crossing"] == 6 and b50["first_observed_above"] == 1
    assert b50["growth"]["status"] == "ok"
    assert b50["growth"]["median"] == pytest.approx(0.35)
    assert b50["growth"]["p25"] == pytest.approx(0.225) and b50["growth"]["p75"] == pytest.approx(0.475)
    assert bands[100e6]["companies_crossing"] == 0 and bands[100e6]["growth"]["status"] == "sparse"


def test_real_panel_bands_and_sparse_small_milestones():
    bands = {b["milestone"]: b for b in rb.milestone_bands(rb.load_peer_panel())}
    assert bands[5e6]["growth"]["status"] == "sparse"
    assert bands[100e6]["growth"]["status"] == "ok" and bands[100e6]["growth"]["n"] >= 5
    for b in bands.values():
        if b["growth"]["status"] == "ok":
            assert b["growth"]["p25"] <= b["growth"]["median"] <= b["growth"]["p75"]


def test_startup_milestones_report_first_month_reached():
    pts = [{"month": 1, "label": "M1", "arr": 4e6, "yoy_growth": None, "operating_margin_t3m": -1},
           {"month": 2, "label": "M2", "arr": 6e6, "yoy_growth": 1.2, "operating_margin_t3m": -0.5},
           {"month": 3, "label": "M3", "arr": 12e6, "yoy_growth": 1.5, "operating_margin_t3m": -0.2}]
    hits = {h["milestone"]: h for h in rb.startup_at_milestones(pts)}
    assert hits[5e6]["month"] == 2 and hits[10e6]["month"] == 3 and not hits[25e6]["reached"]


def test_benchmark_endpoint_and_engine_unchanged(model):
    a, r = model
    before = run_financial_model(a).model_dump()
    res = client.post("/api/benchmarks", json={"assumptions": a.model_dump(), "end_month": 18})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["profile"]["end_month"] == 18 and len(body["trajectory"]) == 23
    assert [m["milestone"] for m in body["milestones"]] == rb.MILESTONES
    assert run_financial_model(a).model_dump() == before
    assert client.post("/api/benchmarks", json={"assumptions": a.model_dump(), "end_month": 30}).status_code == 422


def test_profile_fits_the_research_api_contract(model):
    """The bridged profile must pass Strategy Studio's own validation."""
    a, r = model
    profile = rb.research_profile(rb.monthly_series(r, a))["profile"]
    for key, value in profile.items():
        low, high, inclusive = rb.RESEARCH_BOUNDS[key]
        assert math.isfinite(value) and (value >= low if inclusive else value > low) and value <= high
