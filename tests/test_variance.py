"""Phase 4: actual-versus-forecast variances, status colours and CSV import."""
import pytest
from fastapi.testclient import TestClient

from backend import variance as v
from backend.main import app
from model_engine import get_default_assumptions, get_raw_defaults, run_financial_model

client = TestClient(app)


@pytest.fixture(scope="module")
def model():
    a = get_default_assumptions()
    return a, run_financial_model(a)


def metric(row, key):
    return next(m for m in row["metrics"] if m["metric"] == key)


def test_dollar_and_percent_variances(model):
    a, r = model
    f = r.monthly_results[0]
    report = v.variance_report(r, a, [{"period_index": 1, "revenue": f.total_mrr * 1.2, "direct_costs": f.total_cogs,
                                       "operating_expenses": f.total_opex}])
    row = report["rows"][0]
    rev = metric(row, "revenue")
    assert rev["variance"] == pytest.approx(f.total_mrr * 0.2)
    assert rev["variance_pct"] == pytest.approx(0.2)
    ebit = metric(row, "ebit")
    assert ebit["actual"] == pytest.approx(f.total_mrr * 1.2 - f.total_cogs - f.total_opex)
    assert ebit["variance"] == pytest.approx(f.total_mrr * 0.2)
    assert ebit["variance_pct"] == pytest.approx(f.total_mrr * 0.2 / abs(f.ebit))


@pytest.mark.parametrize("variance,pct,direction,expected", [
    (-1, -0.15, 1, "red"),      # revenue 15% short
    (-1, -0.07, 1, "amber"),    # revenue 7% short
    (-1, -0.04, 1, "green"),    # within half the threshold
    (1, 0.04, 1, "green"),
    (1, 0.25, 1, "amber"),      # far ahead: forecast needs a look
    (1, 0.15, -1, "red"),       # costs 15% over
    (-1, -0.15, -1, "amber"),   # costs 15% under
])
def test_status_rules(variance, pct, direction, expected):
    assert v.status(variance, pct, "currency", direction, 10)["status"] == expected


def test_rule_of_40_in_points_and_growth_basis():
    revs = [100.0] * 12 + [150.0]
    r = v.rule_of_40(revs, ebit=15.0, t=13)
    assert r["basis"] == "year-over-year growth"
    assert r["value"] == pytest.approx((0.5 + 0.1) * 100)
    early = v.rule_of_40([100, 110, 120, 133.1], ebit=0.0, t=4)
    assert early["basis"].startswith("3-month") and early["value"] == pytest.approx((1.331 ** 4 - 1) * 100)
    assert v.rule_of_40([100, 100], ebit=1.0, t=2)["value"] is None
    assert v.status(-12, None, "points", 1, 10)["status"] == "red"
    assert v.status(-7, None, "points", 1, 10)["status"] == "amber"


def test_net_adds_cash_burn_and_runway(model):
    a, r = model
    actuals = [
        {"period_index": 1, "new_customers": 3, "churned_customers": 1, "ending_customers": 12, "cash_balance": 9700},
        {"period_index": 2, "ending_customers": 15, "cash_balance": 9500},
    ]
    report = v.variance_report(r, a, actuals, starting_cash=10000)
    m1, m2 = report["rows"]
    f1 = r.monthly_results[0]
    assert metric(m1, "net_customer_adds")["actual"] == 2
    assert metric(m1, "net_customer_adds")["forecast"] == pytest.approx(f1.new_paid_customers - f1.churned_customers)
    assert metric(m2, "net_customer_adds")["actual"] == 3          # 15 - 12, from ending customers
    assert metric(m1, "cash_burn")["actual"] == 300 and metric(m2, "cash_burn")["actual"] == 200
    assert metric(m1, "cash_burn")["forecast"] == pytest.approx(-f1.ebit)
    runway2 = metric(m2, "runway_months")
    assert runway2["actual"] == pytest.approx(9500 / 250)          # average of 300 and 200
    forecast_cash = 10000 + r.monthly_results[0].ebit + r.monthly_results[1].ebit
    avg_burn = -(r.monthly_results[0].ebit + r.monthly_results[1].ebit) / 2
    assert runway2["forecast"] == pytest.approx(forecast_cash / avg_burn)
    assert report["summary"]["runway_impact_months"] == pytest.approx(runway2["variance"])


def test_cash_derived_from_actual_ebit_when_no_balance(model):
    a, r = model
    report = v.variance_report(r, a, [{"period_index": 1, "revenue": 100, "direct_costs": 50, "operating_expenses": 250}],
                               starting_cash=5000)
    row = report["rows"][0]
    assert row["actual_cash"] == pytest.approx(5000 - 200)
    assert metric(row, "cash_burn")["actual"] == pytest.approx(200)


def test_missing_inputs_give_no_variance(model):
    a, r = model
    row = v.variance_report(r, a, [{"period_index": 5, "revenue": 150}])["rows"][0]
    assert metric(row, "ebit")["status"] == "none" and metric(row, "ebit")["variance"] is None
    assert metric(row, "runway_months")["variance"] is None


def test_cumulative_summary(model):
    a, r = model
    acts = [{"period_index": t, "revenue": r.monthly_results[t - 1].total_mrr * 0.8} for t in (1, 2, 3)]
    s = v.variance_report(r, a, acts)["summary"]
    cum = s["cumulative"]["revenue"]
    assert cum["months"] == 3 and cum["variance_pct"] == pytest.approx(-0.2) and cum["status"] == "red"
    assert s["red"] >= 3


def test_engine_results_unchanged_and_endpoint_validation(model):
    a, r = model
    before = run_financial_model(a).model_dump()
    ok = client.post("/api/variance", json={"assumptions": a.model_dump(), "starting_cash": 10000,
                                            "actuals": [{"period_index": 1, "revenue": 120}]})
    assert ok.status_code == 200, ok.text
    assert run_financial_model(a).model_dump() == before
    dup = client.post("/api/variance", json={"assumptions": a.model_dump(),
                                             "actuals": [{"period_index": 1}, {"period_index": 1}]})
    assert dup.status_code == 422
    bad = client.post("/api/variance", json={"assumptions": a.model_dump(), "actuals": [{"period_index": 24}]})
    assert bad.status_code == 422
    neg = client.post("/api/variance", json={"assumptions": a.model_dump(), "actuals": [{"period_index": 1, "revenue": -5}]})
    assert neg.status_code == 422


def test_csv_import():
    periods = get_raw_defaults()["periods"]
    text = ("Month,Revenue,COGS,OPEX,New customers,Churn,Customers,Cash,Notes\n"
            'M1,"$1,200",500,300,2,1,11,"(1,500)",hi\n'
            "2026-08,130,61,240,,,,,\n"
            "3,abc,1,1,,,,,\n"
            "2,1,1,1,,,,,\n"
            "40,1,1,1,,,,,\n")
    out = v.parse_actuals_csv(text, periods)
    assert [x["period_index"] for x in out["actuals"]] == [1, 2]
    first = out["actuals"][0]
    assert first["revenue"] == 1200 and first["direct_costs"] == 500 and first["cash_balance"] == -1500
    assert first["new_customers"] == 2 and first["churned_customers"] == 1 and first["ending_customers"] == 11
    assert out["ignored_columns"] == ["Notes"]
    assert any("'abc' is not a number" in e for e in out["errors"])
    assert any("month 2 appears more than once" in e for e in out["errors"])
    assert any("between 1 and 23" in e for e in out["errors"])
    assert v.parse_actuals_csv("Revenue\n1\n", periods)["errors"]
    res = client.post("/api/actuals/parse", json={"csv": text})
    assert res.status_code == 200 and len(res.json()["actuals"]) == 2
