import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload, Download, Trash2, CheckCircle2, AlertTriangle, AlertOctagon, Loader2, Info } from 'lucide-react';
import { formatCurrency, formatNumber } from '../utils/formatters';

/*
 * Actuals versus forecast.
 * Enter or import real monthly figures; the server compares them with the engine's forecast
 * (/api/variance) and returns $ and % variances with green / amber / red status.
 * Entries are kept in this browser only (localStorage), so they survive a reload.
 */

const STORE_KEY = 'pvc-actuals-v1';
const FIELDS = [
  { key: 'revenue', label: 'Revenue', forecast: 'total_mrr', money: true },
  { key: 'direct_costs', label: 'Direct costs', forecast: 'total_cogs', money: true },
  { key: 'operating_expenses', label: 'Operating expenses', forecast: 'total_opex', money: true },
  { key: 'new_customers', label: 'New customers', forecast: 'new_paid_customers' },
  { key: 'churned_customers', label: 'Churned customers', forecast: 'churned_customers' },
  { key: 'ending_customers', label: 'Ending customers', forecast: 'ending_active_customers' },
  { key: 'cash_balance', label: 'Cash balance', money: true, allowNegative: true },
];
const STATUS = {
  green: { Icon: CheckCircle2, text: 'On plan' },
  amber: { Icon: AlertTriangle, text: 'Watch' },
  red: { Icon: AlertOctagon, text: 'Off plan' },
  none: { Icon: Info, text: 'No comparison' },
};

// Actuals saved in this browser, as clean numbers (used by the Studio handoff for forecast attainment).
export function storedActuals() {
  const state = load();
  const actuals = [];
  Object.entries(state.entries || {}).forEach(([t, row]) => {
    const item = { period_index: Number(t) };
    let any = false;
    FIELDS.forEach(f => { const r = parseCell(row[f.key], f.allowNegative); if (!r.error && r.value !== null) { item[f.key] = r.value; any = true; } });
    if (any) actuals.push(item);
  });
  const cash = parseCell(state.startingCash, false);
  return { actuals, startingCash: cash.error ? null : cash.value, threshold: Number(state.threshold) || 10 };
}

function load() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null') || {}; } catch { return {}; }
}
function save(state) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage blocked: keep working in memory */ }
}
const parseCell = (text, allowNegative) => {
  const s = String(text ?? '').trim().replace(/[$,\s]/g, '');
  if (s === '') return { value: null };
  const neg = /^\(.*\)$/.test(s);
  const n = Number(s.replace(/[()]/g, ''));
  if (!Number.isFinite(n)) return { error: 'Not a number' };
  const v = neg ? -n : n;
  if (v < 0 && !allowNegative) return { error: 'Cannot be negative' };
  return { value: v };
};

function fmt(unit, v, signed = false) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const sign = signed && v > 0 ? '+' : '';
  if (unit === 'currency') return sign + formatCurrency(v, Math.abs(v) < 1000 ? 0 : 0);
  if (unit === 'points') return `${sign}${v.toFixed(1)} pts`;
  if (unit === 'months') return `${sign}${v.toFixed(1)} mo`;
  return sign + formatNumber(v, Number.isInteger(v) ? 0 : 1);
}
const fmtPct = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);

function StatusBadge({ s, flag }) {
  const { Icon, text } = STATUS[s] || STATUS.none;
  return <span className={`var-status ${s}`} title={flag || text}><Icon size={12} aria-hidden="true" />{flag ? flag.replace(' plan; check the forecast', ' plan') : text}</span>;
}

export default function ActualsView({ assumptions, monthlyResults }) {
  const stored = useMemo(load, []);
  const [entries, setEntries] = useState(stored.entries || {});
  const [startingCash, setStartingCash] = useState(stored.startingCash ?? '');
  const [threshold, setThreshold] = useState(stored.threshold ?? 10);
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [importMsg, setImportMsg] = useState(null);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const serial = useRef(0);
  const fileRef = useRef(null);

  useEffect(() => save({ entries, startingCash, threshold }), [entries, startingCash, threshold]);

  // Validate cells locally so the request only carries clean numbers.
  const { actuals, cellErrors } = useMemo(() => {
    const out = [], errs = {};
    Object.entries(entries).forEach(([t, row]) => {
      const item = { period_index: Number(t) };
      let any = false;
      FIELDS.forEach(f => {
        const r = parseCell(row[f.key], f.allowNegative);
        if (r.error) errs[`${t}:${f.key}`] = r.error;
        else if (r.value !== null) { item[f.key] = r.value; any = true; }
      });
      if (any) out.push(item);
    });
    return { actuals: out.sort((a, b) => a.period_index - b.period_index), cellErrors: errs };
  }, [entries]);
  const cash = parseCell(startingCash, false);

  useEffect(() => {
    if (!assumptions) return undefined;
    const id = ++serial.current;
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/variance', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assumptions, actuals, starting_cash: cash.value ?? null, threshold_pct: Number(threshold) || 10 }),
        });
        const body = await res.json();
        if (id !== serial.current) return;
        if (!res.ok) throw new Error(Array.isArray(body.detail) ? body.detail.map(d => d.msg).join('; ') : body.detail || 'Variance could not be calculated.');
        setReport(body);
        setError(null);
      } catch (e) {
        if (id === serial.current) setError(e instanceof TypeError ? "Can't reach the calculation server. Start it again; your entries are kept." : e.message);
      } finally {
        if (id === serial.current) setBusy(false);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [assumptions, actuals, cash.value, threshold]);

  const setCell = (t, key, value) => setEntries(prev => ({ ...prev, [t]: { ...(prev[t] || {}), [key]: value } }));
  const clearMonth = t => setEntries(prev => { const n = { ...prev }; delete n[t]; return n; });

  const onImport = async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 200_000) { setImportMsg({ ok: false, lines: ['The file is larger than 200 KB.'] }); return; }
    try {
      const res = await fetch('/api/actuals/parse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv: await file.text() }) });
      const body = await res.json();
      if (!res.ok) throw new Error(typeof body.detail === 'string' ? body.detail : 'Import failed.');
      setEntries(prev => {
        const next = { ...prev };
        body.actuals.forEach(a => {
          const row = {};
          FIELDS.forEach(f => { if (a[f.key] !== undefined && a[f.key] !== null) row[f.key] = String(a[f.key]); });
          next[a.period_index] = { ...(next[a.period_index] || {}), ...row };
        });
        return next;
      });
      setImportMsg({ ok: body.errors.length === 0, lines: [
        `Imported ${body.actuals.length} month${body.actuals.length === 1 ? '' : 's'} from ${file.name}.`,
        ...(body.ignored_columns.length ? [`Ignored columns: ${body.ignored_columns.join(', ')}.`] : []),
        ...body.errors,
      ] });
    } catch (err) {
      setImportMsg({ ok: false, lines: [err instanceof TypeError ? "Can't reach the calculation server." : err.message] });
    }
  };

  const download = (name, text) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const template = () => download('actuals_template.csv', ['month,' + FIELDS.map(f => f.key).join(','), ...monthlyResults.map(m => `M${m.period_index + 1}` + ','.repeat(FIELDS.length))].join('\n'));
  const exportReport = () => {
    if (!report) return;
    const lines = ['month,metric,forecast,actual,variance,variance_pct,status,note'];
    report.rows.forEach(r => r.metrics.forEach(m => lines.push([r.label, m.label, m.forecast ?? '', m.actual ?? '', m.variance ?? '', m.variance_pct ?? '', m.status, m.flag ?? ''].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))));
    download('actuals_vs_forecast.csv', lines.join('\n'));
  };

  if (!monthlyResults?.length) return null;
  const rows = report?.rows || [];
  const detail = rows.find(r => r.month === selected) || rows[rows.length - 1];
  const s = report?.summary;
  const metricKeys = rows[0]?.metrics.map(m => [m.metric, m.label]) || [];

  return (
    <div className="actuals">
      <section className="glass-panel bench-panel" aria-labelledby="act-title">
        <div className="bench-head">
          <div>
            <h3 id="act-title">Actuals versus forecast {busy && <Loader2 size={14} className="spin" aria-hidden="true" />}</h3>
            <p className="bench-muted">Enter real monthly figures (any you have; blanks are skipped) or import a CSV. Kept in this browser only.</p>
          </div>
          <div className="bench-actions" style={{ marginTop: 0 }}>
            <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={onImport} />
            <button className="bench-btn" onClick={() => fileRef.current?.click()}><Upload size={14} aria-hidden="true" /> Import CSV</button>
            <button className="bench-btn" onClick={template}><Download size={14} aria-hidden="true" /> CSV template</button>
            <button className="bench-btn" disabled={!rows.length} onClick={exportReport}><Download size={14} aria-hidden="true" /> Export variances</button>
          </div>
        </div>
        {importMsg && <div className={`bench-handoff ${importMsg.ok ? 'ok' : 'error'}`} role="status">{importMsg.lines.map(l => <div key={l}>{l}</div>)}</div>}

        <div className="act-settings">
          <label>Cash at start of {monthlyResults[0].label.split(' ')[0]} <span className="bench-muted">(for burn and runway)</span>
            <input className="form-input" inputMode="decimal" value={startingCash} placeholder="e.g. 250000" onChange={e => setStartingCash(e.target.value)} aria-invalid={!!cash.error} />
            {cash.error && <span className="act-cell-error">{cash.error}</span>}
          </label>
          <label>Alert threshold
            <select className="form-input" value={threshold} onChange={e => setThreshold(Number(e.target.value))}>
              {[5, 10, 15, 20].map(v => <option key={v} value={v}>{v}%</option>)}
            </select>
          </label>
          <p className="bench-muted act-legend">
            <StatusBadge s="green" /> within {threshold / 2}% &nbsp; <StatusBadge s="amber" /> {threshold / 2}–{threshold}% behind, or over {threshold}% ahead &nbsp; <StatusBadge s="red" /> over {threshold}% behind. Rule of 40 uses points.
          </p>
        </div>

        <div className="bench-table-wrap act-grid-wrap">
          <table className="bench-table act-grid">
            <thead>
              <tr><th>Month</th>{FIELDS.map(f => <th key={f.key}>{f.label}</th>)}<th aria-label="Clear" /></tr>
            </thead>
            <tbody>
              {monthlyResults.map(m => {
                const t = m.period_index + 1, row = entries[t] || {};
                return (
                  <tr key={t} className={actuals.some(a => a.period_index === t) ? 'has-data' : ''}>
                    <th scope="row">{m.label}</th>
                    {FIELDS.map(f => {
                      const err = cellErrors[`${t}:${f.key}`];
                      const hint = f.forecast ? (f.money ? formatCurrency(m[f.forecast], 0) : formatNumber(m[f.forecast], 1)) : '';
                      return (
                        <td key={f.key}>
                          <input className="form-input" inputMode="decimal" value={row[f.key] ?? ''} placeholder={hint} aria-label={`${m.label} ${f.label}${hint ? `, forecast ${hint}` : ''}`}
                            aria-invalid={!!err} title={err || (hint ? `Forecast: ${hint}` : '')} onChange={e => setCell(t, f.key, e.target.value)} />
                        </td>
                      );
                    })}
                    <td>{entries[t] && <button className="act-clear" onClick={() => clearMonth(t)} aria-label={`Clear ${m.label}`}><Trash2 size={13} /></button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="bench-muted" style={{ marginTop: 'var(--space-2)' }}>Grey placeholders show the forecast for each cell. {Object.keys(cellErrors).length > 0 && <span className="act-cell-error">{Object.keys(cellErrors).length} cell{Object.keys(cellErrors).length > 1 ? 's' : ''} need fixing (highlighted).</span>}</p>
        {error && <p className="bench-error" role="alert">{error}</p>}
      </section>

      {rows.length > 0 && s && (
        <>
          <section className="act-summary" aria-label="Variance summary">
            {[['revenue', 'Revenue to date'], ['ebit', 'EBIT to date'], ['cash_burn', 'Cash burn to date']].map(([k, label]) => {
              const c = s.cumulative[k];
              return (
                <div key={k} className="glass-panel act-card">
                  <span className="bench-muted">{label}</span>
                  {c ? (<><strong>{fmt('currency', c.actual)}</strong>
                    <span className="act-sub">vs {fmt('currency', c.forecast)} forecast · {fmt('currency', c.variance, true)} ({fmtPct(c.variance_pct)})</span>
                    <StatusBadge s={c.status} flag={c.flag} /></>) : <span className="act-sub">Needs revenue, costs and expenses</span>}
                </div>
              );
            })}
            <div className="glass-panel act-card">
              <span className="bench-muted">Runway impact</span>
              {s.latest_runway ? (<><strong>{fmt('months', s.runway_impact_months, true)}</strong>
                <span className="act-sub">{fmt('months', s.latest_runway.actual)} actual vs {fmt('months', s.latest_runway.forecast)} forecast</span>
                <StatusBadge s={s.latest_runway.status} flag={s.latest_runway.flag} /></>)
                : <span className="act-sub">{cash.value === null ? 'Add starting cash to see runway' : 'Not burning cash, or not enough data'}</span>}
            </div>
            <div className="glass-panel act-card">
              <span className="bench-muted">Alerts</span>
              <strong>{s.red} <span className="act-sub-inline">red</span> · {s.amber} <span className="act-sub-inline">amber</span></strong>
              <span className="act-sub">across {s.months_with_actuals} month{s.months_with_actuals === 1 ? '' : 's'} with actuals</span>
            </div>
          </section>

          <section className="glass-panel bench-panel" aria-labelledby="act-heat-title">
            <h3 id="act-heat-title">Variance by month</h3>
            <p className="bench-muted">Percentage difference from forecast (Rule of 40 in points). Select a month for the detail.</p>
            <div className="bench-table-wrap">
              <table className="bench-table act-heat">
                <thead><tr><th>Month</th>{metricKeys.map(([k, l]) => <th key={k}>{l}</th>)}</tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.month} className={detail?.month === r.month ? 'selected' : ''}>
                      <th scope="row"><button className="act-month-btn" aria-pressed={detail?.month === r.month} onClick={() => setSelected(r.month)}>{r.label}</button></th>
                      {r.metrics.map(m => (
                        <td key={m.metric} className={`heat ${m.status}`} title={`${m.label}: ${STATUS[m.status]?.text}${m.flag ? ` (${m.flag})` : ''}`}>
                          {m.variance !== null && m.status !== 'none' && React.createElement(STATUS[m.status].Icon, { size: 11, 'aria-label': STATUS[m.status].text, className: 'heat-icon' })}
                          {m.variance === null ? '—' : m.unit === 'points' ? fmt('points', m.variance, true) : m.variance_pct === null ? fmt(m.unit, m.variance, true) : fmtPct(m.variance_pct)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {detail && (
            <section className="glass-panel bench-panel" aria-labelledby="act-detail-title">
              <h3 id="act-detail-title">{detail.label}: line by line</h3>
              <div className="bench-table-wrap">
                <table className="bench-table">
                  <thead><tr><th>Metric</th><th className="num">Forecast</th><th className="num">Actual</th><th className="num">Variance</th><th className="num">Variance %</th><th>Status</th></tr></thead>
                  <tbody>
                    {detail.metrics.map(m => (
                      <tr key={m.metric}>
                        <td>{m.label}</td>
                        <td className="num">{fmt(m.unit, m.forecast)}</td>
                        <td className="num">{fmt(m.unit, m.actual)}</td>
                        <td className="num">{fmt(m.unit, m.variance, true)}</td>
                        <td className="num">{m.unit === 'points' ? '—' : fmtPct(m.variance_pct)}</td>
                        <td><StatusBadge s={m.status} flag={m.flag} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {detail.rule_of_40_basis && <p className="bench-muted" style={{ marginTop: 'var(--space-2)' }}>Rule of 40 this month uses {detail.rule_of_40_basis}.</p>}
              <details className="bench-details">
                <summary>How each metric is calculated</summary>
                <dl className="act-defs">{Object.entries(report.definitions).map(([k, d]) => <React.Fragment key={k}><dt>{k.replace(/_/g, ' ')}</dt><dd>{d}</dd></React.Fragment>)}</dl>
              </details>
            </section>
          )}
        </>
      )}
    </div>
  );
}
