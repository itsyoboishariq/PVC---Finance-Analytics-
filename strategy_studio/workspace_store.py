"""Saved research workspaces: validated JSON files on this computer.

A workspace holds a named, tagged strategic plan: the Strategy Studio inputs (profile,
spending levers, historical context, objective), the last evidence run (compacted),
pinned evidence cards, AI analyst notes, and optional forecast attainment sent over
from the financial model's actuals.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
EXPORT_FORMAT = "saas-lab-workspace"
EXPORT_VERSION = 1
MAX_EVIDENCE_BYTES = 1_500_000
MAX_WORKSPACES = 500
PEER_KEYS = ["row_id", "company_id", "company_name", "ticker", "period_end", "feature_available_date", "revenue",
             "revenue_growth", "operating_margin", "gross_margin", "sales_marketing_ratio", "rd_ratio",
             "rule_of_40_operating", "source_urls", "match"]
GROUP_ROW_KEYS = ["row_id", "company_name", "ticker", "starting_period_end", "spending_period_end", "outcome_period_end",
                  "action_change_pp", "outcome_growth", "outcome_margin", "distance"]
_lock = threading.Lock()


class WorkspaceInputs(BaseModel):
    """Strategy Studio form values in interface units: revenue in $ millions, ratios in percent."""
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    name: str = Field("My growth plan", max_length=100)
    revenue: float = Field(..., gt=0, le=1_000_000)
    growth: float = Field(..., ge=-100, le=1000)
    margin: float = Field(..., ge=-500, le=100)
    gross: float = Field(..., ge=0, le=100)
    sales: float = Field(..., ge=0, le=300)
    rd: float = Field(..., ge=0, le=300)
    salesOn: bool = True
    salesTarget: float = Field(..., ge=0, le=300)
    rdOn: bool = False
    rdTarget: float = Field(..., ge=0, le=300)
    objective: Literal["growth", "profitability"] = "growth"
    context: Literal["all", "rates", "pandemic", "ai"] = "all"
    question: str = Field("", max_length=2000)

    def to_flow(self, use_ai: bool = False) -> dict:
        decisions, proposed = [], {}
        if self.salesOn:
            decisions.append("sales_marketing_ratio"); proposed["sales_marketing_ratio"] = self.salesTarget / 100
        if self.rdOn:
            decisions.append("rd_ratio"); proposed["rd_ratio"] = self.rdTarget / 100
        return {"profile": {"revenue": self.revenue * 1e6, "revenue_growth": self.growth / 100,
                            "operating_margin": self.margin / 100, "gross_margin": self.gross / 100,
                            "sales_marketing_ratio": self.sales / 100, "rd_ratio": self.rd / 100},
                "decisions": decisions, "proposed_ratios": proposed, "objective": self.objective,
                "event_id": self.context, "question": self.question, "use_ai": use_ai}


class Attainment(BaseModel):
    """Forecast attainment summarized from the financial model's actuals-vs-forecast report."""
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    months: int = Field(..., ge=1, le=23)
    revenue_actual: float
    revenue_forecast: float
    ebit_actual: Optional[float] = None
    ebit_forecast: Optional[float] = None
    red: int = Field(0, ge=0)
    amber: int = Field(0, ge=0)
    through: str = Field("", max_length=40)


class Source(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: str = Field("", max_length=80)
    end_label: str = Field("", max_length=40)
    window_months: Optional[int] = Field(None, ge=1, le=12)


class WorkspaceIn(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    name: str = Field(..., min_length=1, max_length=80)
    tags: list[str] = Field(default_factory=list, max_length=10)
    inputs: WorkspaceInputs
    evidence: Optional[dict] = None
    pinned_evidence: list[str] = Field(default_factory=list, max_length=50)
    attainment: Optional[Attainment] = None
    source: Optional[Source] = None
    notes: str = Field("", max_length=4000)

    @field_validator("name")
    @classmethod
    def clean_name(cls, v):
        v = " ".join(v.split())
        if not v:
            raise ValueError("Give the workspace a name.")
        return v

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, tags):
        out, seen = [], set()
        for t in tags:
            t = " ".join(str(t).split())[:30]
            if t and t.casefold() not in seen:
                seen.add(t.casefold()); out.append(t)
        return out

    @field_validator("pinned_evidence")
    @classmethod
    def clean_pins(cls, pins):
        if any(not re.fullmatch(r"[A-Z0-9-]{1,20}", p) for p in pins):
            raise ValueError("Pinned evidence must be evidence IDs such as P1 or SM-ADJ.")
        return list(dict.fromkeys(pins))


def compact_evidence(result: Optional[dict]) -> Optional[dict]:
    """Keep what the results view, overview and brief need; drop regression rows and raw peer fields."""
    if not result:
        return None
    if not isinstance(result, dict) or not isinstance(result.get("decisions", []), list):
        raise ValueError("Evidence must be an analysis result from Strategy Studio.")
    peers = result.get("peers") or {}
    out = {k: result.get(k) for k in ("flow", "projection", "highlights", "evidence_index", "analyst", "limitations", "snapshot")}
    out["peers"] = {"total_matches": peers.get("total_matches"), "warnings": peers.get("warnings", []),
                    "items": [{k: p.get(k) for k in PEER_KEYS} for p in (peers.get("items") or [])[:12] if isinstance(p, dict)]}
    decisions = []
    for d in result.get("decisions") or []:
        if not isinstance(d, dict):
            continue
        rel = {k: v for k, v in (d.get("relationship") or {}).items() if k != "rows"}
        strat = d.get("strategies") or {}
        groups = [{**{k: v for k, v in g.items() if k != "rows"},
                   "rows": [{k: r.get(k) for k in GROUP_ROW_KEYS} for r in (g.get("rows") or [])[:5]]}
                  for g in strat.get("groups") or [] if isinstance(g, dict)]
        decisions.append({**{k: d.get(k) for k in ("metric", "current", "proposed", "change_pp", "budget_delta_at_current_revenue")},
                          "relationship": rel,
                          "strategies": {**{k: strat.get(k) for k in ("event", "event_overlap_rows", "similar_spending_rows", "method", "warnings")},
                                         "groups": groups}})
    out["decisions"] = decisions
    out["saved_at"] = result.get("saved_at") or now()
    size = len(json.dumps(out, allow_nan=False))
    if size > MAX_EVIDENCE_BYTES:
        raise ValueError("The saved evidence is too large.")
    return out


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class WorkspaceStore:
    def __init__(self, directory: Path):
        self.dir = Path(directory)

    def _path(self, wid: str) -> Path:
        if not isinstance(wid, str) or not ID_PATTERN.fullmatch(wid):
            raise KeyError("Workspace not found.")
        path = (self.dir / f"{wid}.json").resolve()
        if path.parent != self.dir.resolve():
            raise KeyError("Workspace not found.")
        return path

    def _write(self, record: dict) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        path = self._path(record["id"])
        fd, tmp = tempfile.mkstemp(dir=self.dir, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(record, fh, indent=1, allow_nan=False)
            os.replace(tmp, path)  # atomic: a crash never leaves half a file
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

    def get(self, wid: str) -> dict:
        path = self._path(wid)
        if not path.exists():
            raise KeyError("Workspace not found.")
        return json.loads(path.read_text(encoding="utf-8"))

    def list(self) -> list[dict]:
        if not self.dir.exists():
            return []
        items = []
        for path in self.dir.glob("*.json"):
            if not ID_PATTERN.fullmatch(path.stem):
                continue
            try:
                r = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue  # skip a damaged file rather than failing the whole list
            ev = r.get("evidence") or {}
            proj = ev.get("projection") or {}
            items.append({"id": r["id"], "name": r["name"], "tags": r.get("tags", []), "created_at": r.get("created_at"),
                          "updated_at": r.get("updated_at"), "has_evidence": bool(ev), "has_ai_notes": bool(ev.get("analyst")),
                          "has_attainment": bool(r.get("attainment")), "objective": r["inputs"].get("objective"),
                          "rule_of_40": [proj.get("current_rule_of_40"), proj.get("projected_rule_of_40")] if proj else None})
        return sorted(items, key=lambda i: i.get("updated_at") or "", reverse=True)

    def _record(self, data: WorkspaceIn, wid: str, created: str) -> dict:
        body = data.model_dump(mode="json")
        body["evidence"] = compact_evidence(body.get("evidence"))
        return {"id": wid, **body, "created_at": created, "updated_at": now(), "schema_version": EXPORT_VERSION}

    def create(self, data: WorkspaceIn) -> dict:
        with _lock:
            if self.dir.exists() and sum(1 for _ in self.dir.glob("*.json")) >= MAX_WORKSPACES:
                raise ValueError(f"You have {MAX_WORKSPACES} workspaces. Delete some before adding more.")
            record = self._record(data, uuid.uuid4().hex, now())
            self._write(record)
            return record

    def update(self, wid: str, data: WorkspaceIn) -> dict:
        with _lock:
            old = self.get(wid)
            record = self._record(data, wid, old.get("created_at") or now())
            self._write(record)
            return record

    def delete(self, wid: str) -> None:
        with _lock:
            path = self._path(wid)
            if not path.exists():
                raise KeyError("Workspace not found.")
            path.unlink()

    def duplicate(self, wid: str, name: Optional[str] = None) -> dict:
        src = self.get(wid)
        data = WorkspaceIn(**{k: src.get(k) for k in WorkspaceIn.model_fields if k in src})
        data.name = (name or f"{src['name']} (copy)")[:80]
        return self.create(data)

    def export(self, wid: str) -> dict:
        r = self.get(wid)
        return {"format": EXPORT_FORMAT, "version": EXPORT_VERSION, "exported_at": now(),
                "workspace": {k: r.get(k) for k in WorkspaceIn.model_fields}}

    def import_(self, payload: dict) -> dict:
        if not isinstance(payload, dict) or payload.get("format") != EXPORT_FORMAT:
            raise ValueError("This file is not a SaaS Lab workspace export.")
        if payload.get("version") != EXPORT_VERSION:
            raise ValueError(f"Unsupported workspace file version {payload.get('version')!r}.")
        data = WorkspaceIn(**(payload.get("workspace") or {}))
        names = {w["name"].casefold() for w in self.list()}
        if data.name.casefold() in names:
            data.name = f"{data.name} (imported)"[:80]
        return self.create(data)
