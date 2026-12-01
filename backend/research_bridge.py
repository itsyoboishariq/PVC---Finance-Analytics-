"""Bridge between the monthly startup projection and the public-company research data.

Nothing here changes the financial engine. It reads the engine's monthly results and:
  * converts them into the annual research profile Strategy Studio uses for peer matching
    (revenue in USD, ratios as fractions: 0.40 = 40%);
  * builds the projection's trajectory (ARR, year-over-year growth, operating margin);
  * summarizes how public SaaS companies looked when they first crossed ARR milestones.
"""
from __future__ import annotations

import csv
import math
import os
from functools import lru_cache
from pathlib import Path
from statistics import median, quantiles
from typing import Dict, List, Optional

ROOT = Path(__file__).resolve().parent.parent
PANEL_PATH = ROOT / "strategy_studio" / "data" / "company_year_panel.csv"
MILESTONES = [5e6, 10e6, 25e6, 50e6, 100e6]
MIN_BAND_COMPANIES = 5
SALES_MARKETING = "Sales & Marketing"
RESEARCH_DEVELOPMENT = "R&D"

# Same bounds the research API validates (strategy_studio/api.py Profile).
RESEARCH_BOUNDS = {
    "revenue": (0.0, 1e12, False),          # (low, high, low_inclusive)
    "revenue_growth": (-1.0, 10.0, True),
    "operating_margin": (-5.0, 1.0, True),
    "gross_margin": (0.0, 1.0, True),
    "sales_marketing_ratio": (0.0, 3.0, True),
    "rd_ratio": (0.0, 3.0, True),
}
LABELS = {
    "revenue": "Annual revenue",
    "revenue_growth": "Revenue growth",
    "operating_margin": "Operating margin",
    "gross_margin": "Gross margin",
    "sales_marketing_ratio": "Sales & marketing / revenue",
    "rd_ratio": "R&D / revenue",
}


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and math.isfinite(v)


def _ratio(num: float, den: float) -> Optional[float]:
    return num / den if den > 0 else None


def monthly_series(results, assumptions) -> List[Dict]:
    """Flatten engine results into the numbers the bridge and variance reports need."""
    category = {item.name: item.category for item in assumptions.opex}
    rows = []
    for m in results.monthly_results:
        sm = sum(v for k, v in m.opex_breakdown.items() if category.get(k) == SALES_MARKETING)
        rd = sum(v for k, v in m.opex_breakdown.items() if category.get(k) == RESEARCH_DEVELOPMENT)
        rows.append({
            "month": m.period_index + 1,
            "label": m.label,
            "date": m.date,
            "revenue": m.total_mrr,
            "direct_costs": m.total_cogs,
            "gross_profit": m.gross_profit,
            "operating_expenses": m.total_opex,
            "sales_marketing": sm,
            "research_development": rd,
            "ebit": m.ebit,
            "beginning_customers": m.beginning_active_customers,
            "new_customers": m.new_paid_customers,
            "churned_customers": m.churned_customers,
            "ending_customers": m.ending_active_customers,
        })
    return rows


def yoy_growth(revenues: List[Optional[float]], t: int) -> Optional[float]:
    """Run-rate growth versus the same month a year earlier (t is 1-based)."""
    if t < 13:
        return None
    now, before = revenues[t - 1], revenues[t - 13]
    if not _finite(now) or not _finite(before) or before <= 0:
        return None
    return now / before - 1


def research_profile(series: List[Dict], end_month: Optional[int] = None) -> Dict:
    """Annualize the projection into Strategy Studio's research profile.

    Revenue and ratios use the trailing twelve months ending at ``end_month``. With fewer
    than twelve months available, revenue is annualized from the months there are.
    Growth compares the end month's revenue with the same month a year earlier.
    """
    n = len(series)
    t = n if end_month is None else max(1, min(int(end_month), n))
    window = series[max(0, t - 12):t]
    months = len(window)
    revenue = sum(r["revenue"] for r in window)
    values = {
        "revenue": revenue * 12 / months if months else None,
        "revenue_growth": yoy_growth([r["revenue"] for r in series], t),
        "gross_margin": _ratio(sum(r["gross_profit"] for r in window), revenue),
        "operating_margin": _ratio(sum(r["ebit"] for r in window), revenue),
        "sales_marketing_ratio": _ratio(sum(r["sales_marketing"] for r in window), revenue),
        "rd_ratio": _ratio(sum(r["research_development"] for r in window), revenue),
    }
    basis = {
        "revenue": "Trailing 12 months of revenue" if months == 12 else f"{months} months of revenue, annualized",
        "revenue_growth": "End-month revenue vs the same month a year earlier",
        "gross_margin": f"Gross profit / revenue over the same {months} months",
        "operating_margin": f"EBIT / revenue over the same {months} months",
        "sales_marketing_ratio": f"Sales & Marketing OPEX / revenue over the same {months} months",
        "rd_ratio": f"R&D OPEX / revenue over the same {months} months",
    }
    fields, profile, warnings = [], {}, []
    for key, value in values.items():
        low, high, low_inclusive = RESEARCH_BOUNDS[key]
        note = None
        if not _finite(value):
            in_range = False
            note = ("Needs at least 13 months of projection." if key == "revenue_growth"
                    else "Undefined because revenue is zero.")
        else:
            in_range = (value >= low if low_inclusive else value > low) and value <= high
            if not in_range:
                note = f"Outside the research data's supported range; left out of the peer search."
        fields.append({"key": key, "label": LABELS[key], "value": value if _finite(value) else None,
                       "basis": basis[key], "in_research_range": in_range, "note": note})
        if in_range:
            profile[key] = value
    if len(profile) < 3:
        warnings.append("Fewer than three usable measures, so a peer search cannot run yet.")
    if _finite(values["revenue"]) and values["revenue"] < 20e6:
        warnings.append("The public-company sample is mostly above $20M of revenue. Peers will be much larger; "
                        "the research app clips very small values to its training range when measuring distance.")
    return {
        "end_month": t,
        "end_label": series[t - 1]["label"] if series else None,
        "window_months": months,
        "profile": profile,
        "fields": fields,
        "usable_measures": len(profile),
        "ready_for_peer_search": len(profile) >= 3,
        "warnings": warnings,
        "units": "Revenue in USD per year; ratios as fractions (0.40 = 40%).",
    }


def trajectory(series: List[Dict]) -> List[Dict]:
    """ARR run-rate, year-over-year growth and trailing-3-month operating margin for each month."""
    revenues = [r["revenue"] for r in series]
    out = []
    for i, r in enumerate(series):
        t = i + 1
        window = series[max(0, i - 2):i + 1]
        rev3 = sum(x["revenue"] for x in window)
        out.append({
            "month": t,
            "label": r["label"],
            "arr": r["revenue"] * 12,
            "yoy_growth": yoy_growth(revenues, t),
            "operating_margin_t3m": _ratio(sum(x["ebit"] for x in window), rev3),
        })
    return out


def _number(text) -> Optional[float]:
    try:
        v = float(text)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


@lru_cache(maxsize=4)
def _load_panel(path: str, mtime: float) -> tuple:
    with open(path, newline="", encoding="utf-8") as fh:
        rows = []
        for r in csv.DictReader(fh):
            if str(r.get("strict_cohort_include", "")).strip() not in ("1", "1.0", "True", "true"):
                continue
            revenue = _number(r.get("revenue"))
            if revenue is None:
                continue
            rows.append({"company_id": r["cik"], "company_name": r.get("company_name"), "ticker": r.get("ticker"),
                         "period_end": r["period_end"], "revenue": revenue,
                         "revenue_growth": _number(r.get("revenue_growth")),
                         "operating_margin": _number(r.get("operating_margin"))})
    return tuple(rows)


def load_peer_panel(path: Path = PANEL_PATH) -> List[Dict]:
    """Core recurring B2B software company-years from the research snapshot (read-only)."""
    return list(_load_panel(str(path), os.path.getmtime(path)))


def _band(values: List[float], min_companies: int) -> Dict:
    values = sorted(v for v in values if _finite(v))
    if len(values) < min_companies:
        return {"n": len(values), "status": "sparse", "p25": None, "median": None, "p75": None}
    q = quantiles(values, n=4, method="inclusive")
    return {"n": len(values), "status": "ok", "p25": q[0], "median": median(values), "p75": q[2]}


def milestone_bands(rows: List[Dict], milestones=MILESTONES, min_companies: int = MIN_BAND_COMPANIES) -> List[Dict]:
    """How public SaaS companies looked in the fiscal year they first crossed each revenue milestone.

    A company counts for a milestone only if an earlier observed year was below it, so the
    crossing year is actually observed. Companies first observed above a milestone are counted
    separately and left out. Annual revenue stands in for ARR.
    """
    by_company: Dict[str, List[Dict]] = {}
    for r in rows:
        by_company.setdefault(r["company_id"], []).append(r)
    for history in by_company.values():
        history.sort(key=lambda r: r["period_end"])
    out = []
    for m in milestones:
        crossings, first_seen_above = [], 0
        for history in by_company.values():
            idx = next((i for i, r in enumerate(history) if r["revenue"] >= m), None)
            if idx is None:
                continue
            if idx == 0:
                first_seen_above += 1
                continue
            r = history[idx]
            crossings.append({"company_name": r["company_name"], "ticker": r["ticker"], "period_end": r["period_end"],
                              "revenue": r["revenue"], "revenue_growth": r["revenue_growth"],
                              "operating_margin": r["operating_margin"]})
        growth = _band([c["revenue_growth"] for c in crossings], min_companies)
        margin = _band([c["operating_margin"] for c in crossings], min_companies)
        out.append({"milestone": m, "companies_crossing": len(crossings), "first_observed_above": first_seen_above,
                    "growth": growth, "operating_margin": margin,
                    "examples": sorted(crossings, key=lambda c: c["period_end"])[:8]})
    return out


def startup_at_milestones(points: List[Dict], milestones=MILESTONES) -> List[Dict]:
    """First projected month whose ARR run-rate reaches each milestone, if any."""
    out = []
    for m in milestones:
        hit = next((p for p in points if p["arr"] >= m), None)
        out.append({"milestone": m, "reached": hit is not None, "month": hit["month"] if hit else None,
                    "label": hit["label"] if hit else None,
                    "yoy_growth": hit["yoy_growth"] if hit else None,
                    "operating_margin_t3m": hit["operating_margin_t3m"] if hit else None})
    return out


def benchmark_report(results, assumptions, end_month: Optional[int] = None, panel_path: Path = PANEL_PATH) -> Dict:
    series = monthly_series(results, assumptions)
    points = trajectory(series)
    report = {"profile": research_profile(series, end_month), "trajectory": points,
              "startup_milestones": startup_at_milestones(points), "milestones": None,
              "peer_source": None,
              "method": ("Peer bands use core recurring B2B software companies from the research snapshot (2026-10-23). "
                         "For each milestone, each company's first fiscal year at or above it is used, only when an earlier "
                         "year below it was observed. Annual revenue stands in for ARR. Bands show the 25th percentile, median "
                         "and 75th percentile and need at least 5 companies. Your ARR is the monthly revenue run-rate x 12, "
                         "growth is year-over-year by month, and margin is trailing 3 months. Historical context, not a forecast.")}
    try:
        report["milestones"] = milestone_bands(load_peer_panel(panel_path))
        report["peer_source"] = {"file": "strategy_studio/data/company_year_panel.csv", "snapshot": "2026-10-23",
                                 "min_companies_for_band": MIN_BAND_COMPANIES}
    except OSError:
        report["peer_source"] = {"error": "The research data file was not found, so peer bands are unavailable."}
    return report
