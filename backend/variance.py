"""Actual-versus-forecast variance reporting.

The forecast comes straight from the financial engine (unchanged). Actuals are whatever the
user enters or imports for any of the 23 months. Every metric is optional: a variance is
reported only where both sides exist.

Status rules (threshold T, default 10%):
  * red    – adverse deviation larger than T
  * amber  – adverse deviation between T/2 and T, or a favourable deviation larger than T
             (ahead of plan, so the forecast may need revisiting)
  * green  – within T/2, or favourable within T
Rule of 40 is compared in points (T points, not T%), because a percentage of a value near
zero is meaningless.
"""
from __future__ import annotations

import csv
import io
import math
import re
from typing import Dict, List, Optional

from backend.research_bridge import monthly_series

METRICS = [
    # key, label, unit, direction (+1 = higher is better)
    ("revenue", "Revenue", "currency", 1),
    ("direct_costs", "Direct costs", "currency", -1),
    ("operating_expenses", "Operating expenses", "currency", -1),
    ("ebit", "EBIT", "currency", 1),
    ("net_customer_adds", "Net customer adds", "count", 1),
    ("rule_of_40", "Rule of 40", "points", 1),
    ("cash_burn", "Cash burn", "currency", -1),
    ("runway_months", "Runway", "months", 1),
]
ACTUAL_FIELDS = ["revenue", "direct_costs", "operating_expenses", "new_customers", "churned_customers",
                 "ending_customers", "cash_balance"]


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and math.isfinite(v)


def rule_of_40(revenues: List[Optional[float]], ebit: Optional[float], t: int) -> Dict:
    """Rule of 40 for month t (1-based): growth % + EBIT margin %.

    Growth is year-over-year when month t-12 exists; otherwise the 3-month growth rate,
    annualized. Returns value None when the inputs are missing.
    """
    rev = revenues[t - 1] if t - 1 < len(revenues) else None
    if not _finite(rev) or rev <= 0 or not _finite(ebit):
        return {"value": None, "growth": None, "margin": None, "basis": None}
    growth, basis = None, None
    if t >= 13 and _finite(revenues[t - 13]) and revenues[t - 13] > 0:
        growth, basis = rev / revenues[t - 13] - 1, "year-over-year growth"
    elif t >= 4 and _finite(revenues[t - 4]) and revenues[t - 4] > 0:
        growth, basis = (rev / revenues[t - 4]) ** 4 - 1, "3-month growth, annualized"
    margin = ebit / rev
    if growth is None:
        return {"value": None, "growth": None, "margin": margin, "basis": "needs at least 4 months of revenue"}
    return {"value": (growth + margin) * 100, "growth": growth, "margin": margin, "basis": basis}


def runway(cash: Optional[float], burns: List[Optional[float]]) -> Optional[float]:
    """Months of cash left at the average burn of the last (up to) three months; None if not burning."""
    recent = [b for b in burns[-3:] if _finite(b)]
    if not _finite(cash) or not recent:
        return None
    avg = sum(recent) / len(recent)
    if avg <= 0:
        return None
    return max(cash, 0.0) / avg


def status(variance: Optional[float], pct: Optional[float], unit: str, direction: int, threshold: float) -> Dict:
    if variance is None:
        return {"status": "none", "favorable": None, "flag": None}
    favorable = variance * direction >= 0
    size = abs(variance) if unit == "points" else (abs(pct) * 100 if pct is not None else None)
    if size is None:
        # No meaningful percentage (forecast is zero): only exact agreement is "green".
        return {"status": "green" if variance == 0 else "none", "favorable": favorable, "flag": None}
    if not favorable and size > threshold:
        return {"status": "red", "favorable": False, "flag": "Significantly behind plan"}
    if not favorable and size > threshold / 2:
        return {"status": "amber", "favorable": False, "flag": "Slightly behind plan"}
    if favorable and size > threshold:
        return {"status": "amber", "favorable": True, "flag": "Well ahead of plan; check the forecast"}
    return {"status": "green", "favorable": favorable, "flag": None}


def compare(key: str, forecast: Optional[float], actual: Optional[float], threshold: float) -> Dict:
    label, unit, direction = next((l, u, d) for k, l, u, d in METRICS if k == key)
    variance = actual - forecast if _finite(actual) and _finite(forecast) else None
    pct = variance / abs(forecast) if variance is not None and abs(forecast) > 1e-9 else None
    return {"metric": key, "label": label, "unit": unit, "forecast": forecast if _finite(forecast) else None,
            "actual": actual if _finite(actual) else None, "variance": variance, "variance_pct": pct,
            **status(variance, pct, unit, direction, threshold)}


def variance_report(results, assumptions, actuals: List[Dict], starting_cash: Optional[float] = None,
                    threshold_pct: float = 10.0) -> Dict:
    forecast = monthly_series(results, assumptions)
    n = len(forecast)
    act: Dict[int, Dict] = {}
    for a in actuals:
        t = int(a["period_index"])
        if not 1 <= t <= n:
            raise ValueError(f"Month {t} is outside the 1-{n} forecast horizon.")
        if t in act:
            raise ValueError(f"Month {t} appears more than once.")
        act[t] = {k: a.get(k) for k in ACTUAL_FIELDS}

    f_rev = [r["revenue"] for r in forecast]
    a_rev = [act.get(t, {}).get("revenue") for t in range(1, n + 1)]

    # Forecast cash path: starting cash plus cumulative EBIT (the model has no balance sheet).
    f_cash, f_burn, cum = [], [], 0.0
    for r in forecast:
        cum += r["ebit"]
        f_cash.append(starting_cash + cum if _finite(starting_cash) else None)
        f_burn.append(-r["ebit"])

    a_ebit: List[Optional[float]] = []
    a_cash: List[Optional[float]] = []
    a_burn: List[Optional[float]] = []
    a_end: List[Optional[float]] = []
    rows = []
    for t in range(1, n + 1):
        f, a = forecast[t - 1], act.get(t, {})
        parts = [a.get("revenue"), a.get("direct_costs"), a.get("operating_expenses")]
        ebit = parts[0] - parts[1] - parts[2] if all(_finite(p) for p in parts) else None
        a_ebit.append(ebit)

        # Net adds: new minus churned when given, else the change in ending customers.
        if _finite(a.get("new_customers")) and _finite(a.get("churned_customers")):
            adds = a["new_customers"] - a["churned_customers"]
        else:
            prior = assumptions.beginning_customers if t == 1 else a_end[-1]
            adds = a["ending_customers"] - prior if _finite(a.get("ending_customers")) and _finite(prior) else None
        a_end.append(a.get("ending_customers") if _finite(a.get("ending_customers")) else None)

        # Cash: entered balance, else starting cash plus actual EBIT when every month so far has it.
        cash = a.get("cash_balance") if _finite(a.get("cash_balance")) else None
        if cash is None and _finite(starting_cash) and all(_finite(e) for e in a_ebit):
            cash = starting_cash + sum(a_ebit)
        prev_cash = starting_cash if t == 1 else a_cash[-1]
        if cash is not None and _finite(prev_cash):
            burn = prev_cash - cash
        else:
            burn = -ebit if ebit is not None else None
        a_cash.append(cash)
        a_burn.append(burn)

        if not a:
            continue
        f_r40 = rule_of_40(f_rev, f["ebit"], t)
        a_r40 = rule_of_40(a_rev, ebit, t)
        f_runway = runway(f_cash[t - 1], f_burn[:t])
        a_runway = runway(cash, a_burn[:t])
        metrics = [
            compare("revenue", f["revenue"], a.get("revenue"), threshold_pct),
            compare("direct_costs", f["direct_costs"], a.get("direct_costs"), threshold_pct),
            compare("operating_expenses", f["operating_expenses"], a.get("operating_expenses"), threshold_pct),
            compare("ebit", f["ebit"], ebit, threshold_pct),
            compare("net_customer_adds", f["new_customers"] - f["churned_customers"], adds, threshold_pct),
            compare("rule_of_40", f_r40["value"], a_r40["value"], threshold_pct),
            compare("cash_burn", f_burn[t - 1], burn, threshold_pct),
            compare("runway_months", f_runway, a_runway, threshold_pct),
        ]
        rows.append({"month": t, "label": f["label"], "date": f["date"], "metrics": metrics,
                     "rule_of_40_basis": a_r40["basis"] or f_r40["basis"],
                     "forecast_cash": f_cash[t - 1], "actual_cash": cash,
                     "red": sum(m["status"] == "red" for m in metrics),
                     "amber": sum(m["status"] == "amber" for m in metrics)})

    def cumulative(key):
        pairs = [(m["forecast"], m["actual"]) for r in rows for m in r["metrics"] if m["metric"] == key
                 and m["actual"] is not None and m["forecast"] is not None]
        if not pairs:
            return None
        return compare(key, sum(p[0] for p in pairs), sum(p[1] for p in pairs), threshold_pct) | {"months": len(pairs)}

    latest_runway = next((m for r in reversed(rows) for m in r["metrics"]
                          if m["metric"] == "runway_months" and m["variance"] is not None), None)
    summary = {
        "months_with_actuals": len(rows),
        "red": sum(r["red"] for r in rows), "amber": sum(r["amber"] for r in rows),
        "cumulative": {k: cumulative(k) for k in ("revenue", "direct_costs", "operating_expenses", "ebit", "cash_burn")},
        "runway_impact_months": latest_runway["variance"] if latest_runway else None,
        "latest_runway": latest_runway,
    }
    return {"rows": rows, "summary": summary, "threshold_pct": threshold_pct, "starting_cash": starting_cash,
            "definitions": {
                "ebit": "Revenue minus direct costs minus operating expenses.",
                "net_customer_adds": "New minus churned customers; if those are blank, the change in ending customers.",
                "rule_of_40": "Revenue growth % plus EBIT margin %. Growth is year-over-year from month 13, before that "
                              "the 3-month growth rate annualized. Compared in points.",
                "cash_burn": "Cash used in the month. Actual: the drop in your entered cash balance, or -EBIT when no "
                             "balance is entered. Forecast: -EBIT (the model has no balance sheet).",
                "runway_months": "Cash balance / average burn of the last three months. Forecast cash is starting cash "
                                 "plus cumulative forecast EBIT. Blank when cash is not being burned.",
                "status": "Red: more than the threshold behind plan. Amber: half the threshold to the threshold behind, "
                          "or more than the threshold ahead. Green: otherwise.",
            }}


# ---------------------------------------------------------------- CSV import

ALIASES = {
    "month": "month", "period": "month", "period_index": "month", "date": "month",
    "revenue": "revenue", "mrr": "revenue",
    "direct_costs": "direct_costs", "cogs": "direct_costs", "cost_of_revenue": "direct_costs",
    "operating_expenses": "operating_expenses", "opex": "operating_expenses",
    "new_customers": "new_customers", "new_paid_customers": "new_customers",
    "churned_customers": "churned_customers", "churn": "churned_customers",
    "ending_customers": "ending_customers", "customers": "ending_customers", "active_customers": "ending_customers",
    "cash_balance": "cash_balance", "cash": "cash_balance",
}
MAX_CSV_BYTES = 200_000


def _clean_header(h: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (h or "").strip().lower()).strip("_")


def _parse_number(text: str) -> Optional[float]:
    s = (text or "").strip().replace(",", "").replace("$", "").replace(" ", "")
    if s in ("", "-", "—"):
        return None
    negative = s.startswith("(") and s.endswith(")")
    s = s.strip("()")
    try:
        v = float(s)
    except ValueError:
        raise ValueError(f"'{text.strip()}' is not a number") from None
    if not math.isfinite(v):
        raise ValueError(f"'{text.strip()}' is not a finite number")
    return -v if negative else v


def _parse_month(text: str, periods: List[Dict]) -> int:
    s = (text or "").strip()
    m = re.fullmatch(r"[mM]?\s*(\d{1,2})", s)
    if m:
        return int(m.group(1))
    m = re.fullmatch(r"(\d{4})-(\d{1,2})(?:-\d{1,2})?", s)
    if m:
        key = f"{int(m.group(1)):04d}-{int(m.group(2)):02d}"
        for i, p in enumerate(periods, 1):
            if str(p.get("date", "")).startswith(key):
                return i
        raise ValueError(f"{s} is not a forecast month")
    raise ValueError(f"'{s}' is not a month (use 1-23, M5 or 2026-11)")


def parse_actuals_csv(text: str, periods: List[Dict]) -> Dict:
    """Read actuals from CSV text. Unknown columns are ignored; bad cells are reported, not guessed."""
    if len(text.encode("utf-8")) > MAX_CSV_BYTES:
        return {"actuals": [], "errors": ["The file is larger than 200 KB."], "ignored_columns": []}
    reader = csv.reader(io.StringIO(text.lstrip("﻿")))
    try:
        header = next(reader)
    except StopIteration:
        return {"actuals": [], "errors": ["The file is empty."], "ignored_columns": []}
    mapped = [ALIASES.get(_clean_header(h)) for h in header]
    if "month" not in mapped:
        return {"actuals": [], "errors": ["Add a 'month' column (1-23, M5 or 2026-11)."], "ignored_columns": []}
    ignored = [h for h, k in zip(header, mapped) if k is None and h.strip()]
    actuals, errors, seen = [], [], set()
    for line_no, row in enumerate(reader, start=2):
        if not any(c.strip() for c in row):
            continue
        item, ok = {}, True
        for cell, key in zip(row, mapped):
            if key is None:
                continue
            try:
                if key == "month":
                    item["period_index"] = _parse_month(cell, periods)
                else:
                    v = _parse_number(cell)
                    if v is not None and v < 0 and key != "cash_balance":
                        raise ValueError("cannot be negative")
                    item[key] = v
            except ValueError as exc:
                errors.append(f"Row {line_no}, {key.replace('_', ' ')}: {exc}.")
                ok = False
        if not ok:
            continue
        t = item.get("period_index")
        if t is None or not 1 <= t <= len(periods):
            errors.append(f"Row {line_no}: month must be between 1 and {len(periods)}.")
            continue
        if t in seen:
            errors.append(f"Row {line_no}: month {t} appears more than once.")
            continue
        seen.add(t)
        actuals.append(item)
    return {"actuals": sorted(actuals, key=lambda a: a["period_index"]), "errors": errors, "ignored_columns": ignored}
