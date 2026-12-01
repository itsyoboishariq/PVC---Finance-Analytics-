import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Info, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import { formatCurrency } from '../utils/formatters';
import { storedActuals } from './ActualsView';

/*
 * Benchmarks: connects the monthly projection to the public-company research app.
 *  - The projection is annualized into the research profile on the server (/api/benchmarks).
 *  - "Find peers" / "Build a strategy flow" open Strategy Studio and hand the profile over with
 *    window.postMessage between the two local windows (nothing goes into a URL or a file).
 *  - The trajectory charts place your ARR path next to how public SaaS companies looked in the
 *    year they first crossed each ARR milestone (25th-75th percentile and median).
 */

export const STUDIO_URL = 'http://127.0.0.1:8771';
const MILESTONE_LABEL = m => (m >= 1e6 ? `$${m / 1e6}M` : formatCurrency(m));
const pct = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`);
const money = v => {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return formatCurrency(v, 0);
};

export default function BenchmarksView({ assumptions, activeScenarioName }) {
  const [endMonth, setEndMonth] = useState(23);
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [handoff, setHandoff] = useState(null);
  const serial = useRef(0);

  useEffect(() => {
    if (!assumptions) return undefined;
    const id = ++serial.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/benchmarks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assumptions, end_month: endMonth }),
        });
        const body = await res.json();
        if (id !== serial.current) return;
        if (!res.ok) throw new Error(typeof body.detail === 'string' ? body.detail : 'Benchmarks could not be calculated.');
        setReport(body);
        setError(null);
      } catch (e) {
        if (id !== serial.current) return;
        setError(e instanceof TypeError ? "Can't reach the calculation server. Start it again, then reload this page." : e.message);
      } finally {
        if (id === serial.current) setLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [assumptions, endMonth]);

  const openStudio = target => {
    const profile = report?.profile;
    if (!profile?.ready_for_peer_search) return;
    const origin = new URL(STUDIO_URL).origin;
    const url = new URL(target, STUDIO_URL);
    url.searchParams.set('bridge', '1');
    const win = window.open(url.toString(), 'strategy-studio');
    if (!win) {
      setHandoff({ state: 'error', text: 'The browser blocked the new window. Allow pop-ups for this page and try again.' });
      return;
    }
    setHandoff({ state: 'waiting', text: 'Opening Strategy Studio and sending your profile…' });
    const attainmentPromise = forecastAttainment(assumptions);
    const payload = {
      type: 'pvc-research-profile',
      version: 1,
      profile: profile.profile,
      source: { scenario: activeScenarioName || 'Current model', end_label: profile.end_label, window_months: profile.window_months },
    };
    let done = false;
    const onMessage = e => {
      if (e.origin !== origin || e.source !== win || !e.data) return;
      if (e.data.type === 'pvc-bridge-ready') attainmentPromise.then(attainment => win.postMessage({ ...payload, attainment }, origin));
      if (e.data.type === 'pvc-bridge-received') {
        done = true;
        window.removeEventListener('message', onMessage);
        setHandoff({ state: 'ok', text: `Sent to Strategy Studio (${target === '/strategy' ? 'strategy flow' : 'peer search'}). Switch to that window to see the results.` });
      }
    };
    window.addEventListener('message', onMessage);
    setTimeout(() => {
      if (done) return;
      window.removeEventListener('message', onMessage);
      setHandoff({ state: 'error', text: `Strategy Studio didn't respond. Make sure it is running (python run.py in strategy_studio) at ${STUDIO_URL}.` });
    }, 20000);
  };

  if (!assumptions) return null;
  if (error && !report) return <div className="glass-panel bench-panel"><p role="alert" className="bench-error">{error}</p></div>;
  if (!report) return <div className="glass-panel bench-panel"><p className="bench-muted"><Loader2 size={14} className="spin" aria-hidden="true" /> Calculating benchmarks…</p></div>;

  const p = report.profile;
  const reachedAny = report.startup_milestones.some(m => m.reached);
  const lastArr = report.trajectory[report.trajectory.length - 1]?.arr;

  return (
    <div className="bench">
      {error && <p role="alert" className="bench-error">{error}</p>}

      <section className="glass-panel bench-panel" aria-labelledby="bench-profile-title">
        <div className="bench-head">
          <div>
            <h3 id="bench-profile-title">Your plan as a research profile</h3>
            <p className="bench-muted">The projection, annualized the way the public-company research app measures companies.</p>
          </div>
          <label className="bench-select">
            12 months ending
            <select className="form-input" value={endMonth} onChange={e => setEndMonth(Number(e.target.value))}>
              {report.trajectory.map(t => <option key={t.month} value={t.month}>{t.label}</option>)}
            </select>
          </label>
        </div>

        <div className="bench-table-wrap">
          <table className="bench-table">
            <thead><tr><th>Measure</th><th className="num">Value</th><th>How it's calculated</th><th>Peer search</th></tr></thead>
            <tbody>
              {p.fields.map(f => (
                <tr key={f.key}>
                  <td>{f.label}</td>
                  <td className="num">{f.key === 'revenue' ? money(f.value) : pct(f.value)}</td>
                  <td className="bench-muted">{f.basis}</td>
                  <td>{f.in_research_range
                    ? <span className="bench-tag ok"><CheckCircle2 size={12} aria-hidden="true" /> Used</span>
                    : <span className="bench-tag warn" title={f.note || ''}><AlertTriangle size={12} aria-hidden="true" /> Left out</span>}
                    {!f.in_research_range && f.note && <div className="bench-note">{f.note}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {p.warnings.map(w => <p key={w} className="bench-warning"><Info size={13} aria-hidden="true" /> {w}</p>)}

        <div className="bench-actions">
          <button className="bench-btn primary" disabled={!p.ready_for_peer_search} onClick={() => openStudio('/advanced')}>
            <ExternalLink size={14} aria-hidden="true" /> Find public peers
          </button>
          <button className="bench-btn" disabled={!p.ready_for_peer_search} onClick={() => openStudio('/strategy')}>
            <ExternalLink size={14} aria-hidden="true" /> Build a strategy flow
          </button>
          <span className="bench-muted">Opens Strategy Studio ({STUDIO_URL.replace('http://', '')}) with these {p.usable_measures} measures filled in, plus revenue attainment if you've entered actuals. The profile goes straight from this window to that one on your computer.</span>
        </div>
        {handoff && <p className={`bench-handoff ${handoff.state}`} role="status">{handoff.state === 'waiting' && <Loader2 size={13} className="spin" aria-hidden="true" />} {handoff.text}</p>}
      </section>

      <section className="glass-panel bench-panel" aria-labelledby="bench-traj-title">
        <div className="bench-head">
          <div>
            <h3 id="bench-traj-title">Your trajectory against public SaaS peers {loading && <Loader2 size={14} className="spin" aria-hidden="true" />}</h3>
            <p className="bench-muted">Your monthly ARR path (left to right) next to how public companies looked in the fiscal year they first crossed each milestone.</p>
          </div>
        </div>
        <div className="bench-legend" aria-hidden="true">
          <span><i className="swatch line" /> Your projection</span>
          <span><i className="swatch band" /> Peers at milestone: 25th–75th percentile</span>
          <span><i className="swatch median" /> Peer median</span>
        </div>
        <div className="bench-charts">
          <TrajectoryChart title="Revenue growth (year over year)" points={report.trajectory} valueKey="yoy_growth" bandKey="growth" milestones={report.milestones} />
          <TrajectoryChart title="Operating margin (trailing 3 months)" points={report.trajectory} valueKey="operating_margin_t3m" bandKey="operating_margin" milestones={report.milestones} />
        </div>
        <p className="bench-muted" style={{ marginTop: 'var(--space-3)' }}>
          {reachedAny
            ? 'Where your line passes a milestone, compare its position with the peer band at that milestone.'
            : `Your projection reaches ${money(lastArr)} ARR by ${report.trajectory[report.trajectory.length - 1]?.label}, below the first milestone ($5M). The bands show where public companies stood when they got there.`}
          {' '}Growth starts in month 13, once a year-earlier month exists.
        </p>
      </section>

      <section className="glass-panel bench-panel" aria-labelledby="bench-ms-title">
        <h3 id="bench-ms-title">Milestone benchmarks</h3>
        {!report.milestones ? <p className="bench-error">{report.peer_source?.error}</p> : (
          <div className="bench-table-wrap">
            <table className="bench-table">
              <thead>
                <tr><th>ARR milestone</th><th className="num">Public peers</th><th>Growth · 25th / median / 75th</th><th>Operating margin · 25th / median / 75th</th><th>Your plan</th></tr>
              </thead>
              <tbody>
                {report.milestones.map((m, i) => {
                  const you = report.startup_milestones[i];
                  const band = b => b.status === 'ok' ? `${pct(b.p25, 0)} / ${pct(b.median, 0)} / ${pct(b.p75, 0)}` : `Too few companies (${b.n})`;
                  return (
                    <tr key={m.milestone}>
                      <td><b>{MILESTONE_LABEL(m.milestone)}</b></td>
                      <td className="num" title={`${m.first_observed_above} more were already above this level when first observed`}>{m.companies_crossing}</td>
                      <td className={m.growth.status === 'ok' ? 'tabular' : 'bench-muted'}>{band(m.growth)}</td>
                      <td className={m.operating_margin.status === 'ok' ? 'tabular' : 'bench-muted'}>{band(m.operating_margin)}</td>
                      <td>{you.reached ? `${you.label}: growth ${pct(you.yoy_growth, 0)}, margin ${pct(you.operating_margin_t3m, 0)}` : <span className="bench-muted">Not reached in the forecast</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <details className="bench-details">
          <summary>How these benchmarks are built</summary>
          <p>{report.method}</p>
          <p>Public filings rarely include years below about $25M of revenue, so the smallest milestones have few or no observed crossings. Bands are shown only with at least {report.peer_source?.min_companies_for_band ?? 5} companies. Snapshot {report.peer_source?.snapshot}.</p>
        </details>
      </section>
    </div>
  );
}

// Revenue attainment to date from the Actuals vs Forecast tab, if any actuals are entered.
async function forecastAttainment(assumptions) {
  try {
    const { actuals, startingCash, threshold } = storedActuals();
    if (!actuals.length) return null;
    const res = await fetch('/api/variance', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assumptions, actuals, starting_cash: startingCash, threshold_pct: threshold }),
    });
    if (!res.ok) return null;
    const v = await res.json();
    const rev = v.summary.cumulative.revenue, ebit = v.summary.cumulative.ebit;
    if (!rev) return null;
    return {
      months: rev.months, revenue_actual: rev.actual, revenue_forecast: rev.forecast,
      ebit_actual: ebit ? ebit.actual : null, ebit_forecast: ebit ? ebit.forecast : null,
      red: v.summary.red, amber: v.summary.amber, through: v.rows[v.rows.length - 1]?.label || '',
    };
  } catch {
    return null;
  }
}

/* ----------------------------------------------------------------- chart */

const H = 260;
const PAD = { top: 34, right: 16, bottom: 34, left: 52 };

function niceScale(lo, hi) {
  if (lo === hi) { lo -= 0.5; hi += 0.5; }
  const raw = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return { min, max, ticks };
}
const arrTick = v => (v >= 1e6 ? `$${v / 1e6}M` : `$${v / 1e3}K`);

function TrajectoryChart({ title, points, valueKey, bandKey, milestones }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(560);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(e => setWidth(Math.max(260, e[0].contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = points.filter(p => p.arr > 0);
  const bands = (milestones || []).map(m => ({ milestone: m.milestone, ...m[bandKey], crossing: m.companies_crossing }));
  const arrs = pts.map(p => p.arr);
  const lo = Math.min(1e6, ...arrs) / 1.6;
  const hi = Math.max(1.6e8, ...arrs.map(a => a * 1.3));
  const L = Math.log10(lo), R = Math.log10(hi);
  const innerW = width - PAD.left - PAD.right, innerH = H - PAD.top - PAD.bottom;
  const x = v => PAD.left + ((Math.log10(v) - L) / (R - L)) * innerW;

  const vals = [...pts.map(p => p[valueKey]).filter(Number.isFinite), ...bands.filter(b => b.status === 'ok').flatMap(b => [b.p25, b.p75]), 0];
  const { min, max, ticks } = niceScale(Math.min(...vals), Math.max(...vals));
  const y = v => PAD.top + innerH * (1 - (v - min) / (max - min || 1));
  const decades = [];
  for (let d = Math.ceil(L); d <= Math.floor(R); d++) decades.push(10 ** d);

  // Line segments break where a month has no value (e.g. growth before month 13).
  const segments = [];
  let cur = [];
  pts.forEach(p => { if (Number.isFinite(p[valueKey])) cur.push(p); else if (cur.length) { segments.push(cur); cur = []; } });
  if (cur.length) segments.push(cur);

  const targets = [
    ...pts.filter(p => Number.isFinite(p[valueKey])).map(p => ({ kind: 'you', px: x(p.arr), p })),
    ...bands.map(b => ({ kind: 'band', px: x(b.milestone), b })),
  ];
  const pick = px => targets.reduce((best, t) => (!best || Math.abs(t.px - px) < Math.abs(best.px - px) ? t : best), null);
  const onMove = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHover(pick(((e.clientX - rect.left) / rect.width) * width));
  };
  const onKey = e => {
    if (!targets.length) return;
    const sorted = [...targets].sort((a, b) => a.px - b.px);
    const idx = hover ? sorted.findIndex(t => t.px === hover.px && t.kind === hover.kind) : -1;
    if (e.key === 'ArrowRight') { setHover(sorted[Math.min(sorted.length - 1, idx + 1)]); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { setHover(sorted[Math.max(0, idx < 0 ? sorted.length - 1 : idx - 1)]); e.preventDefault(); }
    if (e.key === 'Escape') setHover(null);
  };

  const tipLeft = hover ? (hover.px > width * 0.6 ? hover.px - 232 : hover.px + 14) : 0;

  return (
    <figure ref={ref} className="bench-chart">
      <figcaption>{title} <span className="bench-muted">· by ARR, log scale</span></figcaption>
      <div style={{ position: 'relative' }}>
        <svg width={width} height={H} role="img" tabIndex={0} className="chart-svg"
          aria-label={`${title}: your projection compared with public peer bands at $5M to $100M ARR. Use the arrow keys to read values.`}
          onPointerMove={onMove} onPointerLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}
          style={{ display: 'block', touchAction: 'pan-y' }}>
          {ticks.map(t => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--viz-axis)' : 'var(--viz-grid)'} />
              <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--viz-muted-ink)">{`${Math.round(t * 100)}%`}</text>
            </g>
          ))}
          {decades.map(d => (
            <text key={d} x={x(d)} y={H - 10} textAnchor="middle" fontSize="11" fill="var(--viz-muted-ink)">{arrTick(d)}</text>
          ))}

          {bands.map((b, i) => {
            const bx = x(b.milestone);
            return (
              <g key={b.milestone}>
                <line x1={bx} x2={bx} y1={PAD.top} y2={PAD.top + innerH} stroke="var(--viz-axis)" strokeDasharray="3 4" />
                <text x={bx} y={PAD.top - 6 - (width < 640 && i % 2 ? 12 : 0)} textAnchor="middle" fontSize="10" fill="var(--viz-muted-ink)">{MILESTONE_LABEL(b.milestone)}</text>
                {b.status === 'ok' ? (
                  <>
                    <rect x={bx - 7} width={14} y={y(b.p75)} height={Math.max(2, y(b.p25) - y(b.p75))} rx={3} fill="var(--series-3)" fillOpacity="0.3" stroke="var(--series-3)" />
                    <line x1={bx - 10} x2={bx + 10} y1={y(b.median)} y2={y(b.median)} stroke="var(--series-3)" strokeWidth="2.5" strokeLinecap="round" />
                  </>
                ) : (
                  <text x={bx} y={PAD.top + innerH - 6} textAnchor="middle" fontSize="10" fill="var(--viz-muted-ink)">n={b.n}</text>
                )}
              </g>
            );
          })}

          {segments.map((seg, i) => (
            <path key={i} d={seg.map((p, j) => `${j ? 'L' : 'M'}${x(p.arr)},${y(p[valueKey])}`).join(' ')} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" />
          ))}
          {pts.filter(p => Number.isFinite(p[valueKey])).map(p => (
            <circle key={p.month} cx={x(p.arr)} cy={y(p[valueKey])} r={hover?.kind === 'you' && hover.p.month === p.month ? 5 : 3} fill="var(--series-1)" stroke="var(--bg-secondary)" strokeWidth="1.5" />
          ))}
          {hover && <line x1={hover.px} x2={hover.px} y1={PAD.top} y2={PAD.top + innerH} stroke="var(--text-secondary)" strokeOpacity="0.5" />}
        </svg>
        {hover && (
          <div className="chart-tooltip" style={{ left: tipLeft, top: PAD.top, width: 218 }} role="status">
            {hover.kind === 'you' ? (
              <>
                <div className="tt-title">{hover.p.label}</div>
                <div className="tt-row"><b>{pct(hover.p[valueKey])}</b> your plan</div>
                <div className="tt-row">{money(hover.p.arr)} ARR run-rate</div>
              </>
            ) : (
              <>
                <div className="tt-title">Public peers at {MILESTONE_LABEL(hover.b.milestone)}</div>
                {hover.b.status === 'ok' ? (
                  <>
                    <div className="tt-row"><b>{pct(hover.b.median)}</b> median</div>
                    <div className="tt-row">{pct(hover.b.p25)} – {pct(hover.b.p75)} middle half</div>
                    <div className="tt-row">{hover.b.n} companies</div>
                  </>
                ) : <div className="tt-row">Only {hover.b.n} compan{hover.b.n === 1 ? 'y' : 'ies'} observed crossing this level; no band.</div>}
              </>
            )}
          </div>
        )}
      </div>
    </figure>
  );
}
