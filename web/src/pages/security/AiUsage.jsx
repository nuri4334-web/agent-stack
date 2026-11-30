import { useState } from 'react';
import EmptyState from '../../components/EmptyState';
import StatTile from '../../components/StatTile';
import { formatClock as clock, formatShortTime as formatTime } from '../../format';
import {
  AI_RESULT_INFO,
  aiCallsWithContext,
  formatNumber,
  formatTargetLabel,
  normalizeAiCallsData,
  summarizeAiCalls,
  summarizeTokenUsage,
} from '../../explain';
import { formatMs, percent } from '../../chartMath';
import { LineChart, StackedColumns } from '../../Charts';
import { PageHead, ResourceState } from './shared';

export function AiUsageTab({ resource, events = [], onOpenRequest }) {
  const [tokenView, setTokenView] = useState('call');
  const [failedOnly, setFailedOnly] = useState(false);

  return (
    <div className="tab-panel">
      <PageHead
        title="AI calls & tokens"
        lead="Total token usage, today's usage, and every individual AI call. Click any bar or row to inspect that request's dedicated token breakdown."
      />
      <ResourceState resource={resource} what="AI usage">
        {(raw) => {
          const { calls: rawCalls, totals: serverTotals } = normalizeAiCallsData(raw);
          const calls = aiCallsWithContext(rawCalls, events);
          const summary = summarizeAiCalls(rawCalls);
          const tokenStats = summarizeTokenUsage(rawCalls);

          const totalCalls = serverTotals ? serverTotals.calls : summary.count;
          const totalTokens = serverTotals ? serverTotals.tokens : tokenStats.totalTokens;
          const avgMs = serverTotals ? serverTotals.avg_duration_ms : summary.avgMs;
          const failedCount = serverTotals ? serverTotals.failed : summary.failed;
          const okCount = Math.max(0, totalCalls - failedCount);
          const avgTokens = totalCalls ? Math.round(totalTokens / totalCalls) : 0;

          const shownCalls = failedOnly ? calls.filter((c) => c.result !== 'ok') : calls;
          const oldestFirst = [...shownCalls].reverse();
          const formatTargets = (c) =>
            (Array.isArray(c.targets) ? c.targets : []).map((t) => formatTargetLabel(t)).filter(Boolean);
          const who = (c) => {
            const targets = formatTargets(c);
            return `${c.person || 'someone'}${targets.length > 0 ? ` in ${targets.join(', ')}` : ''}`;
          };

          return (
            <>
              <div className="kpi-row kpi-row-five">
                <StatTile
                  label="AI calls"
                  value={totalCalls}
                  note={failedOnly ? 'click to show all' : `${okCount} answered`}
                  icon="sparkle"
                  index={0}
                  selected={!failedOnly}
                  onClick={() => setFailedOnly(false)}
                />
                <StatTile
                  label="Total tokens"
                  value={totalTokens}
                  note={`${formatNumber(tokenStats.totalInput)} sent · ${formatNumber(tokenStats.totalOutput)} received`}
                  icon="chat"
                  index={1}
                  format={formatNumber}
                />
                <StatTile
                  label="Used today"
                  value={tokenStats.todayTokens}
                  note={`${tokenStats.todayCalls} ${tokenStats.todayCalls === 1 ? 'call' : 'calls'} today · ${percent(totalTokens > 0 ? tokenStats.todayTokens / totalTokens : 0)} of total`}
                  icon="clock"
                  index={2}
                  format={formatNumber}
                />
                <StatTile
                  label="Average time"
                  value={avgMs}
                  icon="clock"
                  index={3}
                  format={(v) => formatMs(v)}
                />
                <StatTile
                  label="Failed calls"
                  value={failedCount}
                  note={failedOnly ? 'showing failed only' : 'click to filter'}
                  tone="stop"
                  icon="alert"
                  index={4}
                  selected={failedOnly}
                  onClick={() => setFailedOnly((prev) => !prev)}
                />
              </div>

              {calls.length === 0 ? (
                <EmptyState
                  icon="sparkle"
                  title="No AI calls yet"
                  text="AI calls and token totals will appear here once questions are answered."
                />
              ) : (
                <>
                  <div className="panel-grid">
                    <section className="panel">
                      <h3>Time per call</h3>
                      <p className="panel-note">
                        Oldest to newest. A red point is a call that failed. Click a point to open
                        the question.
                      </p>
                      <LineChart
                        data={oldestFirst.map((c) => ({
                          key: `${c.request_id}-${c.created_at}`,
                          label: `${clock(c.created_at)} · ${who(c)}`,
                          short: clock(c.created_at),
                          value: Number(c.duration_ms) || 0,
                          tone: c.result === 'ok' ? 'base' : 'stop',
                          requestId: c.request_id || null,
                        }))}
                        format={formatMs}
                        tickFormat={formatMs}
                        label="Time per AI call"
                        onSelect={(d) => d.requestId && onOpenRequest?.(d.requestId)}
                      />
                    </section>
                    <section className="panel">
                      <div className="section-head">
                        <h3>Token usage</h3>
                        <div className="mini-toggle" role="group" aria-label="Token chart view">
                          <button
                            type="button"
                            className={tokenView === 'call' ? 'is-on' : ''}
                            onClick={() => setTokenView('call')}
                          >
                            Per call
                          </button>
                          <button
                            type="button"
                            className={tokenView === 'day' ? 'is-on' : ''}
                            onClick={() => setTokenView('day')}
                          >
                            By day
                          </button>
                        </div>
                      </div>
                      <div className="token-summary-strip" data-testid="ai-token-summary">
                        <span className="token-stat-pill token-stat-focus">
                          <span className="token-stat-label">Total tokens</span>
                          <strong>{formatNumber(totalTokens)}</strong>
                        </span>
                        <span className="token-stat-pill">
                          <span className="token-stat-label">Used today</span>
                          <strong>{formatNumber(tokenStats.todayTokens)}</strong>
                        </span>
                        <span className="token-stat-pill">
                          <span className="token-stat-label">Avg / call</span>
                          <strong>{formatNumber(avgTokens)}</strong>
                        </span>
                      </div>
                      <p className="panel-note">
                        {tokenView === 'day'
                          ? 'Daily token totals (sent + received), highlighting today. Switch to "Per call" and click any bar to inspect a single request.'
                          : 'Tokens sent to the AI and received back per call. Click a bar to inspect that request’s token breakdown.'}
                      </p>
                      {tokenView === 'day' ? (
                        <StackedColumns
                          data={tokenStats.byDay.map((d) => ({
                            key: d.dateKey,
                            label: `${d.label} (${d.calls} ${d.calls === 1 ? 'call' : 'calls'})`,
                            short: d.label,
                            a: d.inputTokens,
                            b: d.outputTokens,
                          }))}
                          series={[
                            { name: 'Sent to the AI', short: 'sent', tone: 'focus' },
                            { name: 'In its answer', short: 'received', tone: 'second' },
                          ]}
                          format={formatNumber}
                          label="Daily token usage"
                        />
                      ) : (
                        <StackedColumns
                          data={oldestFirst.map((c) => ({
                            key: `${c.request_id}-${c.created_at}`,
                            label: `${clock(c.created_at)} · ${who(c)} (${formatNumber(c.tokens)} total)`,
                            short: clock(c.created_at),
                            a: c.input_tokens,
                            b: c.output_tokens,
                            requestId: c.request_id || null,
                          }))}
                          series={[
                            { name: 'Sent to the AI', short: 'sent', tone: 'focus' },
                            { name: 'In its answer', short: 'received', tone: 'second' },
                          ]}
                          format={formatNumber}
                          label="Tokens per AI call"
                          onSelect={(d) => d.requestId && onOpenRequest?.(d.requestId)}
                        />
                      )}
                    </section>
                  </div>

                  <section className="panel">
                    <div className="section-head">
                      <h3>{failedOnly ? `Failed calls (${shownCalls.length})` : 'Every call'}</h3>
                      {failedOnly && (
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => setFailedOnly(false)}
                        >
                          Show all calls
                        </button>
                      )}
                    </div>
                    <div className="table-container">
                      <table className="calls-table">
                        <thead>
                          <tr>
                            <th>Time</th>
                            <th>Who</th>
                            <th>Model</th>
                            <th>Result</th>
                            <th className="num">Messages</th>
                            <th>Tokens (sent · received)</th>
                            <th className="num">Share</th>
                            <th className="num">AI time</th>
                            <th aria-label="Open" />
                          </tr>
                        </thead>
                        <tbody>
                          {shownCalls.map((c) => {
                            const info = AI_RESULT_INFO[c.result] || { label: c.result, tone: 'neutral' };
                            const inT = Number(c.input_tokens) || 0;
                            const outT = Number(c.output_tokens) || 0;
                            const targets = formatTargets(c);
                            return (
                              <tr key={`${c.request_id}-${c.created_at}`}>
                                <td className="nowrap">{formatTime(c.created_at)}</td>
                                <td>
                                  <span className="strong">{c.person || '—'}</span>
                                  {targets.length > 0 && (
                                    <span className="cell-note">{targets.join(', ')}</span>
                                  )}
                                </td>
                                <td className="nowrap">{c.model}</td>
                                <td>
                                  <span className={`chip-status chip-${info.tone}`}>{info.label}</span>
                                </td>
                                <td className="num">{c.messages_sent}</td>
                                <td>
                                  {c.tokens ? (
                                    <>
                                      <span className="thin-split" aria-hidden="true">
                                        <span className="chart-bar-focus" style={{ flexGrow: inT }} />
                                        <span className="chart-bar-second" style={{ flexGrow: outT }} />
                                      </span>
                                      <span className="cell-note">
                                        {formatNumber(inT)} · {formatNumber(outT)} ({formatNumber(c.tokens)} total)
                                      </span>
                                    </>
                                  ) : (
                                    <span className="muted">No answer</span>
                                  )}
                                </td>
                                <td className="num">{c.tokens ? percent(c.share, 1) : '—'}</td>
                                <td className="num nowrap">{formatMs(c.duration_ms)}</td>
                                <td>
                                  {c.request_id && onOpenRequest && (
                                    <button
                                      type="button"
                                      className="link-button"
                                      onClick={() => onOpenRequest(c.request_id)}
                                    >
                                      Inspect
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </>
              )}
            </>
          );
        }}
      </ResourceState>
    </div>
  );
}

export default AiUsageTab;
