'use client';

import { useState, type ReactNode } from 'react';

/**
 * Small, dependency-free charts following the dataviz method:
 * validated categorical slots in fixed order, thin marks with a 2px surface gap,
 * rounded data-ends, recessive grid, legend + hover tooltip, and a table view.
 */

export interface DayOutcome {
  day: string; // YYYY-MM-DD
  answered: number;
  no_answer: number;
  busy: number;
  failed: number;
}

const OUTCOMES = [
  { key: 'answered', label: 'Answered', color: 'var(--series-1)' },
  { key: 'no_answer', label: 'No answer', color: 'var(--series-2)' },
  { key: 'busy', label: 'Busy', color: 'var(--series-3)' },
  { key: 'failed', label: 'Failed', color: 'var(--series-4)' },
] as const;

const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(value));
  const n = value / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

/** Path for a rectangle with only its top corners rounded (data-end), anchored to the baseline. */
function topRounded(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

function Legend({ items }: { items: readonly { label: string; color: string }[] }) {
  return (
    <div className="legend" aria-hidden="true">
      {items.map((i) => (
        <span key={i.label}>
          <span className="swatch" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

function TableToggle({ table, children }: { table: ReactNode; children: ReactNode }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <div className="stack" style={{ gap: '0.5rem' }}>
      <div className="row between">
        <div />
        <button type="button" className="btn ghost small" onClick={() => setShowTable(!showTable)}>
          {showTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {showTable ? <div className="table-wrap">{table}</div> : children}
    </div>
  );
}

/** Calls per day, stacked by outcome. */
export function OutcomeBars({ data, height = 180 }: { data: DayOutcome[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 640;
  const pad = { top: 8, right: 8, bottom: 22, left: 32 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const totals = data.map((d) => d.answered + d.no_answer + d.busy + d.failed);
  const max = niceMax(Math.max(0, ...totals));
  const slot = innerW / Math.max(1, data.length);
  const barW = Math.max(4, Math.min(28, slot * 0.62));
  const y = (v: number) => (v / max) * innerH;
  const labelEvery = Math.ceil(data.length / 7);

  const table = (
    <table>
      <thead>
        <tr>
          <th>Day</th>
          {OUTCOMES.map((o) => (
            <th key={o.key}>{o.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.map((d) => (
          <tr key={d.day}>
            <td>{dayLabel(d.day)}</td>
            {OUTCOMES.map((o) => (
              <td key={o.key}>{d[o.key]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <TableToggle table={table}>
      <Legend items={OUTCOMES} />
      <div className="chart" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Calls per day by outcome">
          {[0, max / 2, max].map((t) => (
            <g key={t}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={pad.top + innerH - y(t)}
                y2={pad.top + innerH - y(t)}
                stroke="var(--grid)"
                strokeWidth={1}
              />
              <text
                x={pad.left - 6}
                y={pad.top + innerH - y(t) + 3}
                textAnchor="end"
                fontSize={10}
                fill="var(--muted)"
              >
                {t}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = pad.left + slot * i + slot / 2;
            let base = pad.top + innerH;
            const segments = OUTCOMES.filter((o) => d[o.key] > 0);
            return (
              <g key={d.day} opacity={hover === null || hover === i ? 1 : 0.55}>
                {segments.map((o, si) => {
                  const h = y(d[o.key]);
                  const top = base - h;
                  const isTop = si === segments.length - 1;
                  // 2px surface gap between stacked segments.
                  const gap = si > 0 ? 2 : 0;
                  const el = isTop ? (
                    <path
                      key={o.key}
                      d={topRounded(cx - barW / 2, top, barW, Math.max(0, h - gap), 4)}
                      fill={o.color}
                    />
                  ) : (
                    <rect
                      key={o.key}
                      x={cx - barW / 2}
                      y={top}
                      width={barW}
                      height={Math.max(0, h - gap)}
                      fill={o.color}
                    />
                  );
                  base = top;
                  return el;
                })}
                {(data.length - 1 - i) % labelEvery === 0 ? (
                  <text x={cx} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--muted)">
                    {dayLabel(d.day)}
                  </text>
                ) : null}
                {/* Hit target: the whole column, bigger than the mark. */}
                <rect
                  x={cx - slot / 2}
                  y={pad.top}
                  width={slot}
                  height={innerH}
                  fill="transparent"
                  onMouseEnter={() => setHover(i)}
                />
              </g>
            );
          })}
        </svg>
        {hover !== null && data[hover] ? (
          <div
            className="chart-tooltip"
            style={{
              left: `${((pad.left + slot * hover + slot / 2) / width) * 100}%`,
              top: 0,
              transform:
                hover > data.length / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
            }}
          >
            <strong>{dayLabel(data[hover].day)}</strong> · {totals[hover]} calls
            {OUTCOMES.map((o) => (
              <div key={o.key}>
                <span
                  className="swatch"
                  style={{
                    background: o.color,
                    display: 'inline-block',
                    width: 8,
                    height: 8,
                    borderRadius: 2,
                    marginRight: 6,
                  }}
                />
                {o.label}: {data[hover]![o.key]}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </TableToggle>
  );
}

export interface HeatCell {
  dow: number; // 0 = Sunday
  hour: number;
  attempted: number;
  answered: number;
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0];
const SEQ = ['var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)'];

/** Answer rate by weekday × hour (sequential, one hue). Cells with no calls stay empty. */
export function AnswerRateHeatmap({
  cells,
  fromHour = 8,
  toHour = 21,
}: {
  cells: HeatCell[];
  fromHour?: number;
  toHour?: number;
}) {
  const [hover, setHover] = useState<HeatCell | null>(null);
  const hours = Array.from({ length: toHour - fromHour + 1 }, (_, i) => fromHour + i);
  const lookup = new Map(cells.map((c) => [`${c.dow}-${c.hour}`, c]));
  const cell = 26;
  const left = 34;
  const top = 18;
  const width = left + hours.length * cell;
  const height = top + DAYS.length * cell;
  const bin = (rate: number) => Math.min(4, Math.floor(rate * 5));

  const table = (
    <table>
      <thead>
        <tr>
          <th>Day</th>
          {hours.map((h) => (
            <th key={h}>{h}:00</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {DOW_ORDER.map((dow, r) => (
          <tr key={dow}>
            <td>{DAYS[r]}</td>
            {hours.map((h) => {
              const c = lookup.get(`${dow}-${h}`);
              return (
                <td key={h}>
                  {c?.attempted ? `${Math.round((c.answered / c.attempted) * 100)}%` : '—'}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <TableToggle table={table}>
      <div className="legend">
        <span>Answer rate:</span>
        {SEQ.map((c, i) => (
          <span key={c}>
            <span className="swatch" style={{ background: c }} />
            {i * 20}–{i * 20 + 20}%
          </span>
        ))}
      </div>
      <div className="chart" onMouseLeave={() => setHover(null)} style={{ maxWidth: width * 1.6 }}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Answer rate by day and hour">
          {hours.map((h, i) =>
            i % 2 === 0 ? (
              <text
                key={h}
                x={left + i * cell + cell / 2}
                y={12}
                textAnchor="middle"
                fontSize={9}
                fill="var(--muted)"
              >
                {h}
              </text>
            ) : null,
          )}
          {DOW_ORDER.map((dow, r) => (
            <g key={dow}>
              <text
                x={left - 6}
                y={top + r * cell + cell / 2 + 3}
                textAnchor="end"
                fontSize={9}
                fill="var(--muted)"
              >
                {DAYS[r]}
              </text>
              {hours.map((h, i) => {
                const c = lookup.get(`${dow}-${h}`);
                const has = c && c.attempted > 0;
                return (
                  <rect
                    key={h}
                    x={left + i * cell + 1}
                    y={top + r * cell + 1}
                    width={cell - 2}
                    height={cell - 2}
                    rx={3}
                    fill={has ? SEQ[bin(c.answered / c.attempted)] : 'var(--surface-2)'}
                    onMouseEnter={() => setHover(c ?? { dow, hour: h, attempted: 0, answered: 0 })}
                  />
                );
              })}
            </g>
          ))}
        </svg>
        {hover ? (
          <div className="chart-tooltip" style={{ left: 8, top: height + 4 }}>
            <strong>
              {DAYS[DOW_ORDER.indexOf(hover.dow)]} {hover.hour}:00–{hover.hour + 1}:00
            </strong>
            <div>
              {hover.attempted
                ? `${hover.answered} of ${hover.attempted} answered (${Math.round((hover.answered / hover.attempted) * 100)}%)`
                : 'No calls'}
            </div>
          </div>
        ) : null}
      </div>
    </TableToggle>
  );
}

/** "+12% vs previous period" (green up / red down), or nothing when there's no basis. */
export function Delta({
  current,
  previous,
  invert = false,
  format = (n: number) => `${Math.round(n * 100)}%`,
}: {
  current: number | null;
  previous: number | null;
  invert?: boolean;
  format?: (n: number) => string;
}) {
  if (current == null || previous == null || previous === 0) return null;
  const change = (current - previous) / Math.abs(previous);
  if (!Number.isFinite(change) || Math.abs(change) < 0.005)
    return <span className="small muted">no change</span>;
  const good = invert ? change < 0 : change > 0;
  return (
    <span className={`small ${good ? 'delta-up' : 'delta-down'}`}>
      {change > 0 ? '▲' : '▼'} {format(Math.abs(change))} vs previous period
    </span>
  );
}

export interface BarSeries {
  key: string;
  label: string;
  color: string;
}

/**
 * Daily bars, one bar per series side by side (2px gap), on a single axis.
 * For one series no legend is drawn (the card title names it).
 */
export function DailyBars({
  data,
  series,
  format = (n) => n.toLocaleString('en-IN'),
  height = 180,
  ariaLabel,
}: {
  data: ({ day: string } & Record<string, number | string>)[];
  series: BarSeries[];
  format?: (n: number) => string;
  height?: number;
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 640;
  const pad = { top: 8, right: 8, bottom: 22, left: 48 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const value = (d: (typeof data)[number], key: string) => Number(d[key] ?? 0);
  const max = niceMax(Math.max(0, ...data.flatMap((d) => series.map((s) => value(d, s.key)))));
  const slot = innerW / Math.max(1, data.length);
  const groupW = Math.max(4, Math.min(32, slot * 0.7));
  const barW = Math.max(2, (groupW - 2 * (series.length - 1)) / series.length);
  const y = (v: number) => (v / max) * innerH;
  const labelEvery = Math.ceil(data.length / 7);

  const table = (
    <table>
      <thead>
        <tr>
          <th>Day</th>
          {series.map((s) => (
            <th key={s.key}>{s.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.map((d) => (
          <tr key={d.day}>
            <td>{dayLabel(d.day)}</td>
            {series.map((s) => (
              <td key={s.key}>{format(value(d, s.key))}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <TableToggle table={table}>
      {series.length > 1 ? <Legend items={series} /> : null}
      <div className="chart" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel}>
          {[0, max / 2, max].map((t) => (
            <g key={t}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={pad.top + innerH - y(t)}
                y2={pad.top + innerH - y(t)}
                stroke="var(--grid)"
                strokeWidth={1}
              />
              <text
                x={pad.left - 6}
                y={pad.top + innerH - y(t) + 3}
                textAnchor="end"
                fontSize={10}
                fill="var(--muted)"
              >
                {format(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const x0 = pad.left + slot * i + (slot - groupW) / 2;
            return (
              <g key={d.day} opacity={hover === null || hover === i ? 1 : 0.55}>
                {series.map((s, si) => {
                  const h = y(value(d, s.key));
                  return h > 0 ? (
                    <path
                      key={s.key}
                      d={topRounded(x0 + si * (barW + 2), pad.top + innerH - h, barW, h, 4)}
                      fill={s.color}
                    />
                  ) : null;
                })}
                {(data.length - 1 - i) % labelEvery === 0 ? (
                  <text
                    x={pad.left + slot * i + slot / 2}
                    y={height - 6}
                    textAnchor="middle"
                    fontSize={10}
                    fill="var(--muted)"
                  >
                    {dayLabel(d.day)}
                  </text>
                ) : null}
                <rect
                  x={pad.left + slot * i}
                  y={pad.top}
                  width={slot}
                  height={innerH}
                  fill="transparent"
                  onMouseEnter={() => setHover(i)}
                />
              </g>
            );
          })}
        </svg>
        {hover !== null && data[hover] ? (
          <div
            className="chart-tooltip"
            style={{
              left: `${((pad.left + slot * hover + slot / 2) / width) * 100}%`,
              top: 0,
              transform:
                hover > data.length / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
            }}
          >
            <strong>{dayLabel(data[hover].day)}</strong>
            {series.map((s) => (
              <div key={s.key}>
                <span
                  style={{
                    background: s.color,
                    display: 'inline-block',
                    width: 8,
                    height: 8,
                    borderRadius: 2,
                    marginRight: 6,
                  }}
                />
                {s.label}: {format(value(data[hover]!, s.key))}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </TableToggle>
  );
}
