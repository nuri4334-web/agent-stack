// Admin charts in plain HTML/SVG, following the dataviz rules: thin marks (bars <= 24px,
// 4px rounded data end, 2px lines), one axis per chart, recessive hairline grid, a hover /
// focus tooltip on every mark, and a table or list on the page that carries the same values.
import { useState } from 'react';
import { compactNumber, percent, ticks } from './chartMath';

function Grid({ axis, top, format = compactNumber }) {
  return (
    <div className="chart-grid" aria-hidden="true">
      {axis.map((t) => (
        <span key={t} className="chart-gridline" style={{ bottom: `${(t / top) * 100}%` }}>
          <span className="chart-tick">{format(t)}</span>
        </span>
      ))}
    </div>
  );
}

function Tip({ value, label, style }) {
  return (
    <span className="chart-tip" style={style} role="status">
      <strong>{value}</strong>
      <span>{label}</span>
    </span>
  );
}

/**
 * Columns in a fixed order (for example the seven safety steps). tone per item:
 * 'focus' (the one the story is about), 'stop' (status: stopped) or 'base' (context).
 */
export function ColumnChart({ data, format = String, height = 200, tickFormat, label }) {
  const [active, setActive] = useState(null);
  const axis = ticks(Math.max(0, ...data.map((d) => Number(d.value) || 0)));
  const top = axis[axis.length - 1] || 1;
  return (
    <figure className="chart" aria-label={label}>
      <div className="chart-area" style={{ '--h': `${height}px` }}>
        <Grid axis={axis} top={top} format={tickFormat} />
        <div className="chart-columns">
          {data.map((d, i) => {
            const missing = d.value === null || d.value === undefined;
            const pct = missing ? 0 : Math.max(1, (Number(d.value) / top) * 100);
            const shown = missing ? 'Did not run' : format(d.value);
            return (
              <div
                key={d.key}
                className={`chart-col ${active === d.key ? 'is-active' : ''}`}
                style={{ '--i': i }}
                tabIndex={0}
                aria-label={`${d.label}: ${shown}`}
                onPointerEnter={() => setActive(d.key)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(d.key)}
                onBlur={() => setActive(null)}
              >
                {missing ? (
                  <span className="chart-bar-missing" />
                ) : (
                  <span className={`chart-bar chart-bar-${d.tone || 'base'}`} style={{ height: `${pct}%` }} />
                )}
                {d.showValue && !missing && (
                  <span className="chart-value" style={{ bottom: `calc(${pct}% + 6px)` }}>
                    {shown}
                  </span>
                )}
                {active === d.key && (
                  <Tip value={shown} label={d.label} style={{ bottom: `calc(${pct}% + 30px)` }} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="chart-xlabels" aria-hidden="true">
        {data.map((d) => (
          <span key={d.key} className={active === d.key ? 'is-active' : ''}>
            {d.label}
          </span>
        ))}
      </div>
    </figure>
  );
}

/** One series over time, with a crosshair that snaps to the nearest point. */
export function LineChart({ data, format = String, height = 180, tickFormat, label, onSelect }) {
  const [active, setActive] = useState(null);
  const values = data.map((d) => Number(d.value) || 0);
  const axis = ticks(Math.max(0, ...values));
  const top = axis[axis.length - 1] || 1;
  const n = data.length;
  const x = (i) => (n <= 1 ? 50 : 4 + (i / (n - 1)) * 92);
  const y = (v) => 100 - (v / top) * 100;
  const points = data.map((d, i) => [x(i), y(Number(d.value) || 0)]);
  const line = points.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px} ${py}`).join(' ');
  const area = n ? `${line} L${points[n - 1][0]} 100 L${points[0][0]} 100 Z` : '';
  const band = n ? 100 / n : 100;

  return (
    <figure className="chart" aria-label={label}>
      <div className="chart-area" style={{ '--h': `${height}px` }}>
        <Grid axis={axis} top={top} format={tickFormat} />
        <svg className="chart-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d={area} className="chart-area-fill" />
          <path d={line} className="chart-line" vectorEffect="non-scaling-stroke" />
          {active !== null && (
            <line
              x1={points[active][0]}
              x2={points[active][0]}
              y1="0"
              y2="100"
              className="chart-crosshair"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {points.map(([px, py], i) => (
          <span
            key={data[i].key}
            className={`chart-dot chart-dot-${data[i].tone || 'base'} ${active === i ? 'is-active' : ''}`}
            style={{ left: `${px}%`, top: `${py}%`, '--i': i }}
          />
        ))}
        <div className="chart-hits">
          {data.map((d, i) => (
            <button
              key={d.key}
              type="button"
              className="chart-hit"
              style={{ left: `${i * band}%`, width: `${band}%` }}
              aria-label={`${d.label}: ${format(d.value)}`}
              onPointerEnter={() => setActive(i)}
              onPointerLeave={() => setActive(null)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              onClick={onSelect ? () => onSelect(d) : undefined}
            />
          ))}
        </div>
        {active !== null && (
          <Tip
            value={format(data[active].value)}
            label={data[active].label}
            style={{ left: `${points[active][0]}%`, bottom: `calc(${100 - points[active][1]}% + 14px)` }}
          />
        )}
      </div>
      <div className="chart-xlabels chart-xlabels-line" aria-hidden="true">
        {data.map((d, i) => (
          <span key={d.key} style={{ left: `${points[i][0]}%` }} className={active === i ? 'is-active' : ''}>
            {d.short || d.label}
          </span>
        ))}
      </div>
    </figure>
  );
}

/** Two series stacked per column (for example tokens sent / received per AI call). */
export function StackedColumns({ data, series, format = String, height = 180, tickFormat, label, onSelect }) {
  const [active, setActive] = useState(null);
  const totals = data.map((d) => (Number(d.a) || 0) + (Number(d.b) || 0));
  const axis = ticks(Math.max(0, ...totals));
  const top = axis[axis.length - 1] || 1;
  return (
    <figure className="chart" aria-label={label}>
      <ul className="chart-legend">
        {series.map((s) => (
          <li key={s.name}>
            <span className={`chart-swatch chart-swatch-${s.tone}`} />
            {s.name}
          </li>
        ))}
      </ul>
      <div className="chart-area" style={{ '--h': `${height}px` }}>
        <Grid axis={axis} top={top} format={tickFormat} />
        <div className="chart-columns">
          {data.map((d, i) => {
            const none = d.a == null && d.b == null;
            const aPct = ((Number(d.a) || 0) / top) * 100;
            const bPct = ((Number(d.b) || 0) / top) * 100;
            const tip = none
              ? 'No answer'
              : `${format(d.a)} ${series[0].short} · ${format(d.b)} ${series[1].short}`;
            return (
              <button
                key={d.key}
                type="button"
                className={`chart-col chart-col-button ${active === d.key ? 'is-active' : ''}`}
                style={{ '--i': i }}
                aria-label={`${d.label}: ${tip}`}
                onPointerEnter={() => setActive(d.key)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(d.key)}
                onBlur={() => setActive(null)}
                onClick={onSelect ? () => onSelect(d) : undefined}
              >
                {none ? (
                  <span className="chart-bar-missing" />
                ) : (
                  <span className="chart-stack" style={{ height: `${Math.max(1, aPct + bPct)}%` }}>
                    <span className={`chart-seg chart-bar-${series[1].tone}`} style={{ flexGrow: Number(d.b) || 0 }} />
                    <span className={`chart-seg chart-bar-${series[0].tone}`} style={{ flexGrow: Number(d.a) || 0 }} />
                  </span>
                )}
                {active === d.key && (
                  <Tip value={tip} label={d.label} style={{ bottom: `calc(${aPct + bPct}% + 12px)` }} />
                )}
              </button>
            );
          })}
        </div>
      </div>
      <div className="chart-xlabels" aria-hidden="true">
        {data.map((d) => (
          <span key={d.key} className={active === d.key ? 'is-active' : ''}>
            {d.short || d.label}
          </span>
        ))}
      </div>
    </figure>
  );
}

/** Ranked horizontal bars, largest first (for example where questions were stopped). */
export function RankedBars({ data, format = String, label }) {
  const max = Math.max(1, ...data.map((d) => Number(d.value) || 0));
  return (
    <ul className="ranked" aria-label={label}>
      {data.map((d, i) => (
        <li key={d.key} style={{ '--i': i }} title={`${d.label}: ${format(d.value)}`}>
          <span className="ranked-label">{d.label}</span>
          <span className="ranked-track">
            <span className={`ranked-bar chart-bar-${d.tone || 'focus'}`} style={{ '--w': `${(Number(d.value) / max) * 100}%` }} />
          </span>
          <span className="ranked-value">{format(d.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/** One whole split into a few parts, with a legend (tall segmented bar). */
export function SegmentedBar({ parts, label }) {
  const total = parts.reduce((sum, p) => sum + (Number(p.value) || 0), 0);
  if (!total) return null;
  return (
    <figure className="segmented-bar" aria-label={label}>
      <div className="segbar">
        {parts
          .filter((p) => Number(p.value) > 0)
          .map((p, i) => {
            const frac = Number(p.value) / total;
            return (
              <span
                key={p.key}
                className={`segbar-part chart-bar-${p.tone}`}
                style={{ flexGrow: Number(p.value), '--i': i }}
                title={`${p.label}: ${p.value} (${percent(frac)})`}
              >
                {frac >= 0.12 && <span className="segbar-label">{percent(frac)}</span>}
              </span>
            );
          })}
      </div>
      <ul className="chart-legend">
        {parts.map((p) => (
          <li key={p.key}>
            <span className={`chart-swatch chart-swatch-${p.tone}`} />
            {p.label} <strong>{p.value}</strong>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** One whole as a ring with its total in the middle and a legend (S6-30). Same numbers as SegmentedBar. */
export function DonutChart({ parts, label, centerLabel = '' }) {
  const total = parts.reduce((sum, p) => sum + (Number(p.value) || 0), 0);
  if (!total) return null;
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const shown = parts.filter((p) => Number(p.value) > 0);
  const lengths = shown.map((p) => (Number(p.value) / total) * circumference);
  const arcs = shown.map((p, index) => {
    const length = lengths[index];
    const offset = lengths.slice(0, index).reduce((sum, l) => sum + l, 0);
    return (
      <circle
        key={p.key}
        className={`donut-seg donut-seg-${p.tone}`}
        cx="70"
        cy="70"
        r={radius}
        strokeDasharray={`${length} ${circumference - length}`}
        strokeDashoffset={-offset}
      >
        <title>{`${p.label}: ${p.value} (${percent(Number(p.value) / total)})`}</title>
      </circle>
    );
  });
  return (
    <figure className="donut" aria-label={label}>
      <div className="donut-ring">
        <svg viewBox="0 0 140 140" role="img" aria-label={label}>
          <circle className="donut-track" cx="70" cy="70" r={radius} />
          <g transform="rotate(-90 70 70)">{arcs}</g>
        </svg>
        <div className="donut-center">
          <strong>{total}</strong>
          {centerLabel && <span>{centerLabel}</span>}
        </div>
      </div>
      <ul className="donut-legend">
        {parts.map((p) => (
          <li key={p.key}>
            <span className={`chart-swatch chart-swatch-${p.tone}`} />
            <span className="donut-legend-label">{p.label}</span>
            <strong>{p.value}</strong>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** A single ratio against its whole. */
export function Meter({ value, label, detail }) {
  return (
    <div className="meter">
      <div className="meter-head">
        <span>{label}</span>
        <strong>{percent(value)}</strong>
      </div>
      <span className="meter-track" role="img" aria-label={`${label}: ${percent(value)}`}>
        <span className="meter-fill" style={{ '--w': `${Math.max(1, value * 100)}%` }} />
      </span>
      {detail && <p className="meter-detail">{detail}</p>}
    </div>
  );
}

export { ScoreBar } from './components/ScoreBar';
