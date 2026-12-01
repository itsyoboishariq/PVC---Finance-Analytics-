"""Executive overview and brief for a saved workspace.

Numbers are always recomputed from the workspace's inputs with the current research data,
so an imported or old workspace can't show stale or altered statistics. Saved AI analyst
notes are shown as saved, with their citations re-checked against the fresh evidence.
"""
from __future__ import annotations

import copy
from statistics import median
from typing import Optional

import workspace as analysis_flow
from workspace_store import WorkspaceInputs

NAMES = analysis_flow.NAMES
LOWER = {"sales_marketing_ratio": "sales & marketing", "rd_ratio": "R&D"}
ABBR = analysis_flow.ABBR
GROUP_ABBR = analysis_flow.GROUP_ABBR
GROUP_TEXT = {"increased": "Increased", "held": "Held steady", "reduced": "Reduced"}
HOLD_BAND_PP = 2.0


def _f(v):
    return isinstance(v, (int, float)) and v == v and v not in (float("inf"), float("-inf"))


def _pct(v, d=1):
    return f"{round(v * 100, d) + 0.0:.{d}f}%" if _f(v) else "—"


def _money(v, signed=False):
    if not _f(v):
        return "—"
    sign = ("+" if v > 0 else "−" if v < 0 else "") if signed else ("−" if v < 0 else "")
    a = abs(v)
    body = f"${a / 1e9:.2f}B" if a >= 1e9 else f"${a / 1e6:.1f}M" if a >= 1e6 or a == 0 else f"${a / 1e3:.1f}K" if a >= 1e3 else f"${a:.0f}"
    return sign + body


def _pp(v, d=1):
    return f"{round(v, d) + 0.0:+.{d}f} pp" if _f(v) else "—"


def percentile_rank(values, x) -> Optional[float]:
    vals = [v for v in values if _f(v)]
    if not vals or not _f(x):
        return None
    below = sum(v < x for v in vals)
    equal = sum(v == x for v in vals)
    return (below + 0.5 * equal) / len(vals)


def alignment_label(distance: Optional[float]) -> str:
    if not _f(distance):
        return "No peers"
    return "Strong" if distance <= 0.5 else "Moderate" if distance <= 1.0 else "Weak"


def attainment_status(ratio: Optional[float]) -> str:
    if not _f(ratio):
        return "none"
    if ratio < 0.90:
        return "red"
    if ratio < 0.95 or ratio > 1.10:
        return "amber"
    return "green"


def _same_flow(saved: Optional[dict], flow: dict) -> bool:
    if not saved:
        return False
    keys = ("profile", "decisions", "proposed_ratios", "objective", "event_id")
    try:
        return all(abs(saved["profile"][k] - flow["profile"][k]) < 1e-9 for k in flow["profile"]) and \
            all(saved.get(k) == flow.get(k) for k in keys if k != "profile")
    except (KeyError, TypeError):
        return False


def _lever_row(d: dict, peers: list, objective: str, analyst: Optional[dict]) -> dict:
    metric, a = d["metric"], ABBR[d["metric"]]
    key = "median_growth" if objective == "growth" else "median_margin"
    ci_key = "growth" if objective == "growth" else "margin"
    target = "next-year revenue growth" if objective == "growth" else "next-year operating margin"
    change = d["change_pp"]
    direction = "increased" if change > HOLD_BAND_PP else "reduced" if change < -HOLD_BAND_PP else "held"
    groups = {g["group"]: g for g in d["strategies"]["groups"]}
    matched, held = groups.get(direction), groups.get("held")

    peer_vals = [p.get(metric) for p in peers if _f(p.get(metric))]
    peer = {"median": median(peer_vals) if peer_vals else None, "min": min(peer_vals) if peer_vals else None,
            "max": max(peer_vals) if peer_vals else None, "n": len(peer_vals),
            "proposed_percentile": percentile_rank(peer_vals, d["proposed"]),
            "current_percentile": percentile_rank(peer_vals, d["current"])}

    rel = d["relationship"]
    adj = rel.get("adjusted")
    regression = {"estimate_pp_per_10pp": adj["difference_pp_per_10pp"] if adj else None,
                  "ci95_pp": adj.get("ci95_pp") if adj else None,
                  "crosses_zero": analysis_flow.crosses_zero(adj.get("ci95_pp")) if adj else None,
                  "rows": rel.get("complete_rows"), "companies": rel.get("companies")}

    def outcome(g):
        if not g:
            return None
        return {"group": g["group"], "companies": g["companies"], "status": g["status"], "median": g.get(key),
                "ci95": (g.get("median_ci95") or {}).get(ci_key)}
    outcomes = {"action": direction, "matched": outcome(matched), "held": outcome(held), "difference_vs_held": None}
    if matched and held and direction != "held" and matched["status"] == "ok" and held["status"] == "ok":
        outcomes["difference_vs_held"] = matched[key] - held[key]

    risks = []
    if change > 0:
        risks.append(f"At fixed revenue, operating margin falls {change:.1f} points; growth must rise as much to hold the Rule of 40.")
    elif change < 0:
        risks.append(f"Cutting {abs(change):.1f} points of revenue from {LOWER[metric]} lifts margin only if revenue holds.")
    if regression["crosses_zero"]:
        risks.append(f"The adjusted 95% range crosses zero: no reliable historical link between this ratio and {target}.")
    elif adj is None:
        risks.append("Not enough history to estimate an adjusted relationship.")
    if matched and matched["status"] != "ok":
        risks.append(f"Only {matched['companies']} similar companies {direction} this ratio; too few to summarize outcomes.")
    diff = outcomes["difference_vs_held"]
    if _f(diff) and diff < 0:
        risks.append(f"Similar companies that {direction} it saw lower median {target} than those that held ({_pct(matched[key])} vs {_pct(held[key])}). Descriptive, not causal.")
    if _f(peer["max"]) and d["proposed"] > peer["max"]:
        risks.append(f"Proposed {_pct(d['proposed'])} is above every nearest peer (highest {_pct(peer['max'])}).")
    if _f(peer["min"]) and d["proposed"] < peer["min"]:
        risks.append(f"Proposed {_pct(d['proposed'])} is below every nearest peer (lowest {_pct(peer['min'])}).")

    note = None
    for n in (analyst or {}).get("decision_notes") or []:
        if n.get("metric") == metric:
            note = {k: n.get(k) for k in ("finding", "finding_evidence", "tradeoff", "tradeoff_evidence", "next_test", "next_test_evidence", "unsupported")}
            break
    return {"metric": metric, "label": NAMES[metric], "current": d["current"], "proposed": d["proposed"], "change_pp": change,
            "budget_shift": d["budget_delta_at_current_revenue"], "peer": peer, "regression": regression,
            "outcomes": outcomes, "risks": risks, "ai_note": note,
            "evidence": [f"{a}-BUDGET", f"{a}-ADJ", f"{a}-UNADJ"] + [f"{a}-{GROUP_ABBR[g]}" for g in ("increased", "held", "reduced")]}


def build_overview(record: dict, db_path) -> dict:
    inputs = WorkspaceInputs(**record["inputs"])
    flow = inputs.to_flow()
    fresh = analysis_flow.analyze(flow, db_path)
    index_ids = [e["id"] for e in fresh["evidence_index"]]
    saved = record.get("evidence") or {}
    analyst = analysis_flow.attach_citations(copy.deepcopy(saved["analyst"]), index_ids) if saved.get("analyst") else None
    proj = fresh["projection"]
    peers = fresh["peers"]["items"]
    distances = [p["match"]["distance"] for p in peers]
    med_distance = median(distances) if distances else None
    rows = [_lever_row(d, peers, inputs.objective, analyst) for d in fresh["decisions"]]

    att = record.get("attainment")
    attainment = None
    if att:
        ratio = att["revenue_actual"] / att["revenue_forecast"] if att["revenue_forecast"] else None
        attainment = {**att, "revenue_attainment": ratio, "status": attainment_status(ratio)}

    kpis = {
        "rule_of_40": {"baseline": proj["current_rule_of_40"], "proposed": proj["projected_rule_of_40"],
                       "delta": (proj["projected_rule_of_40"] - proj["current_rule_of_40"]) if _f(proj["current_rule_of_40"]) else None,
                       "note": proj["note"], "evidence": ["R40"]},
        "net_budget_shift": {"total": proj["budget_shift_total"], "share_of_revenue_pp": proj["spend_shift_pp"],
                             "by_lever": [{"metric": r["metric"], "label": r["label"], "amount": r["budget_shift"]} for r in rows],
                             "evidence": [f"{ABBR[r['metric']]}-BUDGET" for r in rows]},
        "peer_alignment": {"label": alignment_label(med_distance), "median_distance": med_distance, "peers": len(peers),
                           "candidates": fresh["peers"]["total_matches"],
                           "levers": [{"metric": r["metric"], "label": r["label"], "proposed_percentile": r["peer"]["proposed_percentile"]} for r in rows],
                           "evidence": [f"P{i}" for i in range(1, len(peers) + 1)]},
        "forecast_attainment": attainment,
    }

    risks = []
    if _f(kpis["rule_of_40"]["delta"]) and kpis["rule_of_40"]["delta"] < 0:
        risks.append(f"Rule of 40 falls {abs(kpis['rule_of_40']['delta']):.1f} points at fixed revenue and growth.")
    if inputs.revenue < 20:
        risks.append("Revenue is below the public-company sample (mostly above $20M); peers are larger, more mature companies.")
    if attainment and attainment["status"] == "red":
        risks.append(f"Actual revenue is {_pct(attainment['revenue_attainment'], 0)} of forecast over {attainment['months']} months.")
    if kpis["peer_alignment"]["label"] == "Weak":
        risks.append("The nearest peers are financially distant (median distance above 1.0); comparisons are weaker.")
    if not rows:
        risks.append("No spending lever is enabled, so there is no decision to compare.")
    stale = bool(saved) and not _same_flow(saved.get("flow"), flow)
    if stale:
        risks.append("The saved analysis was run on different inputs; AI notes may not match this plan.")

    pinned = [e for e in fresh["evidence_index"] if e["id"] in set(record.get("pinned_evidence") or [])]
    headline = (f"Rule of 40 {_n(proj['current_rule_of_40'])} → {_n(proj['projected_rule_of_40'])}, "
                f"net budget shift {_money(proj['budget_shift_total'], True)} a year, "
                f"{kpis['peer_alignment']['label'].lower()} peer alignment"
                + (f", revenue at {_pct(attainment['revenue_attainment'], 0)} of forecast" if attainment and _f(attainment['revenue_attainment']) else "") + ".")
    return {"workspace": {k: record.get(k) for k in ("id", "name", "tags", "updated_at", "notes", "source")},
            "objective": inputs.objective, "context": fresh["decisions"][0]["strategies"]["event"]["name"] if fresh["decisions"] else None,
            "inputs": record["inputs"], "headline": headline, "kpis": kpis, "matrix": rows, "risks": risks,
            "key_evidence": pinned or [], "highlights": fresh["highlights"], "evidence_index": fresh["evidence_index"],
            "analyst": analyst, "analyst_saved_at": saved.get("saved_at") if analyst else None, "stale_saved_analysis": stale,
            "limitations": fresh["limitations"], "snapshot": fresh["snapshot"]}


def _n(v):
    return f"{round(v, 1) + 0.0:.1f}" if _f(v) else "—"


def brief_markdown(ov: dict) -> str:
    """Board-ready brief as Markdown: a clean text export of the overview."""
    w = ov["workspace"]
    clean = lambda s: " ".join(str(s or "").split()).replace("|", "/")
    k = ov["kpis"]
    lines = [f"# Executive brief: {clean(w['name'])}", ""]
    meta = [f"Objective: {'grow revenue' if ov['objective'] == 'growth' else 'improve operating profitability'}"]
    if ov.get("context"):
        meta.append(f"Historical context: {clean(ov['context'])}")
    if w.get("tags"):
        meta.append("Tags: " + ", ".join(clean(t) for t in w["tags"]))
    meta.append(f"Data snapshot: {ov['snapshot']}")
    lines += [" · ".join(meta), "", f"**{clean(ov['headline'])}**", "", "## Summary", "",
              "| Measure | Value |", "|---|---|",
              f"| Rule of 40 (baseline → proposed) | {_n(k['rule_of_40']['baseline'])} → {_n(k['rule_of_40']['proposed'])} |",
              f"| Net budget shift | {_money(k['net_budget_shift']['total'], True)} a year ({_pp(k['net_budget_shift']['share_of_revenue_pp'])} of revenue) |",
              f"| Peer cohort alignment | {k['peer_alignment']['label']} (median distance {_n2(k['peer_alignment']['median_distance'])}, {k['peer_alignment']['peers']} peers) |"]
    att = k["forecast_attainment"]
    lines.append(f"| Forecast attainment | {_pct(att['revenue_attainment'], 0)} of forecast revenue over {att['months']} months |" if att
                 else "| Forecast attainment | No actuals linked |")
    lines += ["", "## Decision matrix", "",
              "| Lever | Current → proposed | Budget shift | Peer median (your percentile) | Adjusted estimate per 10 pp | Similar companies that took this action | Key risk |",
              "|---|---|---|---|---|---|---|"]
    for r in ov["matrix"]:
        reg = r["regression"]
        est = f"{_pp(reg['estimate_pp_per_10pp'], 2)}" + (f" (95%: {_pp(reg['ci95_pp'][0], 2)} to {_pp(reg['ci95_pp'][1], 2)}{', crosses zero' if reg['crosses_zero'] else ''})" if reg["ci95_pp"] else "")
        m = r["outcomes"]["matched"]
        out = f"{GROUP_TEXT[r['outcomes']['action']]}: median {_pct(m['median'])} ({m['companies']} cos.)" if m and m["status"] == "ok" else "Too few companies"
        pct_rank = r["peer"]["proposed_percentile"]
        lines.append(f"| {r['label']} | {_pct(r['current'])} → {_pct(r['proposed'])} | {_money(r['budget_shift'], True)} | "
                     f"{_pct(r['peer']['median'])} ({'—' if pct_rank is None else f'{round(pct_rank * 100):d}th'}) | {est} | {out} | {clean(r['risks'][0]) if r['risks'] else '—'} |")
    if ov["risks"] or any(r["risks"] for r in ov["matrix"]):
        lines += ["", "## Risks and trade-offs", ""]
        lines += [f"- {clean(x)}" for x in ov["risks"]]
        for r in ov["matrix"]:
            lines += [f"- {r['label']}: {clean(x)}" for x in r["risks"]]
    ev = ov["key_evidence"]
    lines += ["", "## Key evidence", ""]
    if ev:
        lines += [f"- [{e['id']}] {clean(e['label'])}: {clean(e['detail'])}" for e in ev]
    else:
        lines += [f"- {clean(h['text'])} [{', '.join(h['evidence'])}]" for h in ov["highlights"]]
    if ov.get("analyst"):
        a = ov["analyst"]
        lines += ["", f"## AI analyst notes (saved {clean(ov.get('analyst_saved_at'))}; AI-generated, check the cited evidence)", "",
                  f"{clean(a.get('headline'))} [{', '.join(a.get('headline_evidence') or [])}]"]
        for n in a.get("decision_notes") or []:
            lines.append(f"- {NAMES.get(n.get('metric'), clean(n.get('metric')))}: {clean(n.get('finding'))} "
                         f"[{', '.join(n.get('finding_evidence') or []) or 'no linked evidence'}]")
    if w.get("notes"):
        lines += ["", "## Notes", "", clean(w["notes"])]
    lines += ["", "## Limitations", ""] + [f"- {clean(x)}" for x in ov["limitations"]]
    lines += ["", "_Historical associations from public SaaS filings, not forecasts or causal effects. Rule of 40 and budget figures hold revenue and growth fixed._", ""]
    return "\n".join(lines)


def _n2(v):
    return f"{v:.2f}" if _f(v) else "—"
