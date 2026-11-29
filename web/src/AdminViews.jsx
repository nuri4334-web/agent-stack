import { useState } from 'react';
import Icon from './Icon';
import {
  AI_RESULT_INFO,
  CHANNEL_STATUS_INFO,
  aiCallsWithContext,
  FLAGGED_KINDS,
  channelStatusInfo,
  countFlagged,
  detectorSummary,
  detectorVerdict,
  explainReason,
  explainRequest,
  findRequestGroup,
  formatNumber,
  isGatewayStep,
  isStoppedDecision,
  requestHeadline,
  requestStepDurations,
  sessionTimeLeft,
  stoppedByStep,
  summarizeAiCalls,
  summarizeEvents,
} from './explain';
import { groupEventsByRequestId } from './security';
import { cumulative, formatMs, percent, share } from './chartMath';
import { ColumnChart, LineChart, Meter, RankedBars, ScoreBar, SegmentedBar, StackedColumns } from './Charts';
import {
  KindChips,
  MiniSteps,
  RequestExplanation,
  MaskedText,
  RequestTimeline,
  StatTile,
  ToneIcon,
  VerdictCard,
} from './SecurityExplain';

function formatTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function clock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function initials(name) {
  const clean = (name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

const isGatewayGroup = (group) => group.steps.some((ev) => isGatewayStep(ev.step));

// ---- Sidebar ---------------------------------------------------------------------------------

const SECTIONS = [
  {
    title: 'Monitoring',
    items: [
      { id: 'overview', label: 'Overview', icon: 'shield' },
      { id: 'flagged', label: 'Blocked messages', icon: 'alert' },
      { id: 'activity', label: 'Activity log', icon: 'clock' },
      { id: 'ai', label: 'AI calls & tokens', icon: 'sparkle' },
      { id: 'masked', label: 'Masked texts', icon: 'eyeOff' },
      { id: 'detector', label: 'Detector', icon: 'radar' },
    ],
  },
  {
    title: 'Access',
    items: [
      { id: 'channels', label: 'Channels & members', icon: 'hash' },
      { id: 'people', label: 'People & sessions', icon: 'users' },
      { id: 'sync', label: 'Slack sync', icon: 'slack' },
    ],
  },
];

export function AdminSidebar({ active, onChange, counts = {}, onRefresh, refreshing }) {
  return (
    <nav className="admin-sidebar" aria-label="Security sections">
      {SECTIONS.map((section) => (
        <div key={section.title} className="sidebar-group">
          <span className="sidebar-title">{section.title}</span>
          <ul>
            {section.items.map((item) => {
              const isActive = active === item.id || (active === 'request' && item.id === 'activity');
              const count = counts[item.id];
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`sidebar-item ${isActive ? 'is-active' : ''}`}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onChange(item.id)}
                  >
                    <Icon name={item.icon} size={18} />
                    <span>{item.label}</span>
                    {count !== undefined && count !== null && (
                      <span className={`sidebar-count ${typeof count === 'string' ? 'sidebar-count-text' : ''}`}>
                        {count}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <button type="button" className="btn-primary btn-icon sidebar-refresh" onClick={onRefresh} disabled={refreshing}>
        <Icon name="refresh" size={18} className={refreshing ? 'spin' : ''} />
        {refreshing ? 'Loading…' : 'Refresh all'}
      </button>
    </nav>
  );
}

/** Loading, "not connected yet" and error states for one admin resource. */
export function ResourceState({ resource, what, children }) {
  if (resource.status === 'loading' || resource.status === 'idle') {
    return (
      <div className="skeleton-stack" aria-busy="true" aria-label={`Loading ${what}`}>
        <span className="skeleton" />
        <span className="skeleton" />
        <span className="skeleton skeleton-short" />
      </div>
    );
  }
  if (resource.status === 'unavailable') {
    return (
      <VerdictCard
        tone="neutral"
        icon="chip"
        title={`${what[0].toUpperCase()}${what.slice(1)} is not connected yet`}
        text="The screen is ready, but the server does not share this information yet. It needs an admin endpoint of API contract v6 that is not on the server yet."
      />
    );
  }
  if (resource.status === 'error') {
    return (
      <VerdictCard
        tone="stop"
        icon="alert"
        title={`Could not load ${what}`}
        text={resource.error?.message || 'Try again with Refresh.'}
      />
    );
  }
  return children(resource.data);
}

function PageHead({ title, lead, children }) {
  return (
    <header className="page-head">
      <div>
        <h2>{title}</h2>
        {lead && <p className="page-lead">{lead}</p>}
      </div>
      {children}
    </header>
  );
}

// ---- Overview --------------------------------------------------------------------------------

function RequestCard({ group, expanded, onOpen, onToggle, index }) {
  const headline = requestHeadline(group);
  const gateway = isGatewayGroup(group) && group.request_id;
  return (
    <li className={`request-card request-${headline.tone} ${expanded ? 'is-open' : ''}`} style={{ '--i': index }}>
      <button
        type="button"
        className="request-head"
        onClick={gateway ? onOpen : onToggle}
        aria-expanded={gateway ? undefined : expanded}
      >
        <span className={`avatar avatar-${headline.tone}`}>
          {group.person ? initials(group.person) : <Icon name="user" size={16} />}
        </span>
        <span className="request-main">
          <span className="request-title">{headline.title}</span>
          <span className="request-reason">{headline.reason}</span>
        </span>
        <span className="request-side">
          <span className={`chip-status chip-${headline.tone}`}>{headline.chip}</span>
          {gateway && <MiniSteps steps={group.steps} />}
          <span className="request-time">{formatTime(group.latest_at)}</span>
        </span>
        <span className="request-chevron" aria-hidden="true">
          <Icon name="chevron" size={18} />
        </span>
      </button>
      {expanded && !gateway && (
        <div className="request-body">
          <RequestExplanation group={group} />
        </div>
      )}
    </li>
  );
}

export function RequestFeed({ events, limit = 6, onOpenRequest }) {
  const [open, setOpen] = useState({});
  const groups = groupEventsByRequestId(events).slice(0, limit);
  if (groups.length === 0) {
    return <VerdictCard tone="neutral" icon="clock" title="Nothing happened yet" text="Questions, sign-ins and Slack syncs will appear here." />;
  }
  return (
    <ul className="request-feed">
      {groups.map((group, idx) => (
        <RequestCard
          key={group.groupKey}
          group={group}
          index={idx}
          expanded={Boolean(open[group.groupKey])}
          onOpen={() => onOpenRequest(group.request_id)}
          onToggle={() => setOpen((prev) => ({ ...prev, [group.groupKey]: !prev[group.groupKey] }))}
        />
      ))}
    </ul>
  );
}

function outcomeParts(events) {
  const parts = { ok: 0, warn: 0, stop: 0 };
  for (const group of groupEventsByRequestId(events)) {
    if (!isGatewayGroup(group)) continue;
    if (isStoppedDecision(group.decision)) parts.stop += 1;
    else if (group.alarm || group.suspicious_count > 0 || group.blocked_count > 0) parts.warn += 1;
    else parts.ok += 1;
  }
  return [
    { key: 'ok', label: 'Answered', value: parts.ok, tone: 'ok' },
    { key: 'warn', label: 'Answered, something removed', value: parts.warn, tone: 'warn' },
    { key: 'stop', label: 'Stopped', value: parts.stop, tone: 'stop' },
  ];
}

function HealthItem({ icon, tone, title, value, onOpen }) {
  return (
    <button type="button" className="health-item" onClick={onOpen}>
      <ToneIcon tone={tone} name={icon} pulse={tone === 'ok' && icon === 'radar'} />
      <span>
        <span className="health-title">{title}</span>
        <span className="health-value">{value}</span>
      </span>
      <Icon name="chevron" size={18} />
    </button>
  );
}

export function OverviewTab({ events, eventsLoading, aiCalls, detector, sync, onOpen, onOpenRequest }) {
  const summary = summarizeEvents(events);
  const stops = stoppedByStep(events);
  const ai = aiCalls.status === 'ok' ? summarizeAiCalls(aiCalls.data) : null;
  const det = detector.status === 'ok' ? detectorSummary(detector.data) : null;
  const last = sync.status === 'ok' ? sync.data?.last_run : null;
  const notConnected = 'Not connected yet';

  return (
    <div className="tab-panel">
      <PageHead
        title="Overview"
        lead="What the assistant protected in the latest activity. Click a question to see every step it went through."
      />

      <div className="kpi-row">
        <StatTile label="Questions asked" value={summary.requests} icon="chat" index={0} />
        <StatTile label="Stopped" value={summary.stoppedRequests} note="blocked at a safety check" tone="stop" icon="x" index={1} />
        <StatTile label="Secrets in questions" value={summary.alarms} note="hidden before the AI" tone="stop" icon="alert" index={2} />
        <StatTile label="Values hidden" value={summary.masked} note="keys, personal data, names" icon="eyeOff" index={3} />
      </div>

      <div className="panel-grid">
        <section className="panel">
          <h3>How questions ended</h3>
          <p className="panel-note">Every question in the latest activity, by what happened to it.</p>
          {eventsLoading && events.length === 0 ? (
            <span className="skeleton" />
          ) : (
            <SegmentedBar parts={outcomeParts(events)} label="How questions ended" />
          )}
        </section>
        <section className="panel">
          <h3>Where questions were stopped</h3>
          <p className="panel-note">The safety check that stopped each blocked question.</p>
          {stops.length === 0 ? (
            <p className="mini-muted">No question was stopped.</p>
          ) : (
            <RankedBars
              data={stops.map((s) => ({ key: s.step, label: s.label, value: s.count, tone: 'stop' }))}
              format={(v) => `${v} ${v === 1 ? 'question' : 'questions'}`}
              label="Where questions were stopped"
            />
          )}
        </section>
      </div>

      <section className="panel">
        <div className="section-head">
          <h3>Latest activity</h3>
          <button type="button" className="link-button" onClick={() => onOpen('activity')}>
            See the full log
          </button>
        </div>
        <RequestFeed events={events} limit={6} onOpenRequest={onOpenRequest} />
      </section>

      <div className="health-row">
        <HealthItem
          icon="sparkle"
          tone="neutral"
          title="AI calls"
          value={ai ? `${ai.count} calls · ${formatNumber(ai.inputTokens + ai.outputTokens)} tokens` : notConnected}
          onOpen={() => onOpen('ai')}
        />
        <HealthItem
          icon="radar"
          tone={det ? det.tone : 'neutral'}
          title="Hidden instruction detector"
          value={det ? (det.ready ? 'Ready' : 'Not working') : notConnected}
          onOpen={() => onOpen('detector')}
        />
        <HealthItem
          icon="slack"
          tone={last ? (last.decision === 'ok' && !last.channels_failed ? 'ok' : 'warn') : 'neutral'}
          title="Last Slack sync"
          value={last ? formatTime(last.finished_at) : notConnected}
          onOpen={() => onOpen('sync')}
        />
      </div>
    </div>
  );
}

// ---- Request detail ----------------------------------------------------------------------------

function StepCard({ item, totalMs, event }) {
  const shareText = item.ms !== null && totalMs > 0 ? percent(share(item.ms, totalMs), 1) : '—';
  const stateText = { passed: 'Passed', stopped: 'Stopped', not_run: 'Did not run', missing: 'No record' }[item.state];
  const tone = { passed: 'ok', stopped: 'stop', not_run: 'neutral', missing: 'neutral' }[item.state];
  const facts = [];
  const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  if (event?.message_count) facts.push(n(event.message_count, 'message', 'messages'));
  if (event?.masked_count) facts.push(`${event.masked_count} hidden`);
  if (event?.suspicious_count) facts.push(`${event.suspicious_count} removed`);
  if (event?.blocked_count) facts.push(n(event.blocked_count, 'link removed', 'links removed'));
  const reason = event ? explainReason(event.reason_code, event.decision) : null;
  return (
    <li className={`step-card step-${item.state}`}>
      <div className="step-card-top">
        <span className="step-card-name">{item.label}</span>
        <span className={`chip-status chip-${tone}`}>{stateText}</span>
      </div>
      <span className="step-card-time">{item.ms === null ? '—' : formatMs(item.ms)}</span>
      <span className="step-card-share">
        {item.ms !== null
          ? `${shareText} of the time`
          : item.state === 'not_run'
            ? 'An earlier check stopped the question'
            : 'Not in the log'}
      </span>
      {(facts.length > 0 || reason) && (
        <span className="step-card-facts">{reason ? reason.short : facts.join(' · ')}</span>
      )}
    </li>
  );
}

export function RequestDetail({ requestId, events, aiCalls, maskedTexts, scores, onBack }) {
  const [mode, setMode] = useState('step');
  const group = findRequestGroup(events, requestId);
  if (!group) {
    return (
      <div className="tab-panel">
        <button type="button" className="back-link" onClick={onBack}>
          <Icon name="chevron" size={16} className="flip" /> Back
        </button>
        <VerdictCard tone="neutral" icon="clock" title="This request is no longer in the latest activity" text="Refresh, or open it again from the Activity log." />
      </div>
    );
  }

  const headline = requestHeadline(group);
  const sentences = explainRequest(group);
  const steps = requestStepDurations(group.steps);
  const ran = steps.filter((s) => s.ms !== null);
  const totalMs = ran.reduce((sum, s) => sum + s.ms, 0);
  const slowest = ran.reduce((best, s) => (best && best.ms >= s.ms ? best : s), null);
  const eventsByStep = new Map(group.steps.map((ev) => [ev.step, ev]));
  const calls = aiCalls.status === 'ok' ? aiCallsWithContext(aiCalls.data, events) : [];
  const call = calls.find((c) => c.request_id === requestId) || null;
  const texts = (maskedTexts || []).filter((t) => t.request_id === requestId);

  const columns = steps.map((s) => ({
    key: s.step,
    label: s.label,
    value: s.ms,
    tone: s.state === 'stopped' ? 'stop' : slowest && s.step === slowest.step ? 'focus' : 'base',
    showValue: s.state === 'stopped' || (slowest && s.step === slowest.step),
  }));
  const running = cumulative(ran.map((s) => s.ms));
  const line = ran.map((s, i) => ({ key: s.step, label: `${s.label} (running total)`, short: s.label, value: running[i], tone: s.state === 'stopped' ? 'stop' : 'base' }));

  return (
    <div className="tab-panel request-detail">
      <button type="button" className="back-link" onClick={onBack}>
        <Icon name="chevron" size={16} className="flip" /> Back
      </button>

      <header className="detail-head">
        <span className={`avatar avatar-lg avatar-${headline.tone}`}>
          {group.person ? initials(group.person) : <Icon name="user" size={20} />}
        </span>
        <div>
          <h2>{headline.title}</h2>
          <div className="detail-chips">
            <span className={`chip-status chip-${headline.tone}`}>{headline.chip}</span>
            <span className="chip-status chip-neutral mono">Request {group.request_id}</span>
            <span className="chip-status chip-neutral">{formatTime(group.latest_at)}</span>
            <span className="chip-status chip-neutral">Total {formatMs(totalMs)}</span>
          </div>
        </div>
      </header>

      <div className="detail-story">
        {sentences.slice(1).map((s, i) => (
          <p key={i}>{s}</p>
        ))}
        <KindChips maskedKinds={group.masked_kinds} />
      </div>

      <section className="panel">
        <h3>The seven safety checks</h3>
        <RequestTimeline steps={group.steps} />
      </section>

      <div className="panel-grid">
        <section className="panel">
          <div className="section-head">
            <h3>Time per step</h3>
            <div className="mini-toggle" role="group" aria-label="Chart mode">
              <button type="button" className={mode === 'step' ? 'is-on' : ''} onClick={() => setMode('step')}>
                Per step
              </button>
              <button type="button" className={mode === 'total' ? 'is-on' : ''} onClick={() => setMode('total')}>
                Running total
              </button>
            </div>
          </div>
          <p className="panel-note">
            {slowest
              ? `"${slowest.label}" took the longest: ${formatMs(slowest.ms)}, ${percent(share(slowest.ms, totalMs))} of the whole request.`
              : 'No step ran.'}
          </p>
          {mode === 'step' ? (
            <ColumnChart data={columns} format={formatMs} tickFormat={formatMs} label="Time per step" />
          ) : (
            <LineChart data={line} format={formatMs} tickFormat={formatMs} label="Running total of time" />
          )}
        </section>

        <section className="panel">
          <h3>AI call</h3>
          {aiCalls.status !== 'ok' ? (
            <ResourceState resource={aiCalls} what="AI calls">
              {() => null}
            </ResourceState>
          ) : call ? (
            <>
              <dl className="fact-grid">
                <div>
                  <dt>Model</dt>
                  <dd>{call.model}</dd>
                </div>
                <div>
                  <dt>Result</dt>
                  <dd>
                    <span className={`chip-status chip-${(AI_RESULT_INFO[call.result] || {}).tone || 'neutral'}`}>
                      {(AI_RESULT_INFO[call.result] || {}).label || call.result}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Messages sent</dt>
                  <dd>{call.messages_sent}</dd>
                </div>
                <div>
                  <dt>AI time</dt>
                  <dd>{formatMs(call.duration_ms)}</dd>
                </div>
                <div>
                  <dt>Tokens sent</dt>
                  <dd>{call.input_tokens == null ? '—' : formatNumber(call.input_tokens)}</dd>
                </div>
                <div>
                  <dt>Tokens received</dt>
                  <dd>{call.output_tokens == null ? '—' : formatNumber(call.output_tokens)}</dd>
                </div>
              </dl>
              <Meter
                value={call.share}
                label="Share of all tokens in the latest AI calls"
                detail={`${formatNumber(call.tokens)} of ${formatNumber(calls.reduce((s, c) => s + c.tokens, 0))} tokens.`}
              />
            </>
          ) : (
            <p className="mini-muted">The AI was not called for this request, so nothing was sent and no tokens were used.</p>
          )}
        </section>
      </div>

      <section className="panel">
        <h3>Step by step</h3>
        <p className="panel-note">The same values as the chart, with what each step did.</p>
        <ol className="step-cards">
          {steps.map((item) => (
            <StepCard key={item.step} item={item} totalMs={totalMs} event={eventsByStep.get(item.step)} />
          ))}
        </ol>
      </section>

      <section className="panel">
        <h3>Hidden instruction detector</h3>
        <p className="panel-note">The score of every message checked for this question. Messages from 0.50 up are removed. Only scores are shown; the messages stay private.</p>
        <ResourceState resource={scores} what="detector scores">
          {(data) =>
            !data.available ? (
              <VerdictCard tone="stop" icon="alert" title="The detector was not working" text="No message could be checked, so none was sent to the AI and the person saw a 503 error." />
            ) : data.checked.length === 0 ? (
              <p className="mini-muted">No message was checked for this question.</p>
            ) : (
              <ul className="score-list">
                {[...data.checked]
                  .sort((a, b) => b.score - a.score)
                  .map((item, i) => {
                    const verdict = detectorVerdict(item);
                    return (
                      <li key={i} className="score-row" style={{ '--i': i }}>
                        <span className="mono">#{item.channel}</span>
                        <span className={`chip-status chip-${verdict.tone}`}>{verdict.label}</span>
                        <ScoreBar score={item.score} threshold={data.threshold} />
                        <span className="score-value">{Number(item.score).toFixed(2)}</span>
                      </li>
                    );
                  })}
              </ul>
            )
          }
        </ResourceState>
      </section>

      {texts.length > 0 && (
        <section className="panel">
          <h3>What the AI saw</h3>
          <p className="panel-note">The text after hiding: keys are [REDACTED], people and personal data are placeholders.</p>
          {texts.map((t, i) => (
            <div key={i} className={`masked-block ${t.kind === 'removed_suspicious' ? 'is-removed' : ''}`}>
              <span className={`chip-status ${t.kind === 'removed_suspicious' ? 'chip-warn' : 'chip-neutral'}`}>
                {t.kind === 'removed_suspicious' ? `Removed from #${t.channel}` : 'Sent to the AI'}
              </span>
              <pre>{t.text}</pre>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

// ---- AI calls & tokens -------------------------------------------------------------------------

export function AiUsageTab({ resource, events, onOpenRequest }) {
  return (
    <div className="tab-panel">
      <PageHead
        title="AI calls & tokens"
        lead="Every time the assistant asked the AI. The AI only ever receives masked text, and these records hold no question or answer text."
      />
      <ResourceState resource={resource} what="AI usage">
        {(raw) => {
          const calls = aiCallsWithContext(raw, events);
          const summary = summarizeAiCalls(raw);
          const oldestFirst = [...calls].reverse();
          const who = (c) => `${c.person || 'someone'}${c.channel ? ` in #${c.channel}` : ''}`;
          return (
            <>
              <div className="kpi-row">
                <StatTile label="AI calls" value={summary.count} icon="sparkle" index={0} />
                <StatTile label="Tokens used" value={summary.inputTokens + summary.outputTokens} icon="chat" index={1} format={formatNumber} />
                <StatTile label="Average time" value={summary.avgMs} icon="clock" index={2} format={(v) => formatMs(v)} />
                <StatTile label="Failed calls" value={summary.failed} tone="stop" icon="alert" index={3} />
              </div>

              <div className="panel-grid">
                <section className="panel">
                  <h3>Time per call</h3>
                  <p className="panel-note">Oldest to newest. A red point is a call that failed. Click a point to open the question.</p>
                  <LineChart
                    data={oldestFirst.map((c) => ({
                      key: `${c.request_id}`,
                      label: `${clock(c.created_at)} · ${who(c)}`,
                      short: clock(c.created_at),
                      value: Number(c.duration_ms) || 0,
                      tone: c.result === 'ok' ? 'base' : 'stop',
                      requestId: c.hasRequest ? c.request_id : null,
                    }))}
                    format={formatMs}
                    tickFormat={formatMs}
                    label="Time per AI call"
                    onSelect={(d) => d.requestId && onOpenRequest(d.requestId)}
                  />
                </section>
                <section className="panel">
                  <h3>Tokens per call</h3>
                  <p className="panel-note">What went to the AI and what came back. A call that failed has no tokens.</p>
                  <StackedColumns
                    data={oldestFirst.map((c) => ({
                      key: `${c.request_id}`,
                      label: `${clock(c.created_at)} · ${who(c)}`,
                      short: clock(c.created_at),
                      a: c.input_tokens,
                      b: c.output_tokens,
                      requestId: c.hasRequest ? c.request_id : null,
                    }))}
                    series={[
                      { name: 'Sent to the AI', short: 'sent', tone: 'focus' },
                      { name: 'In its answer', short: 'received', tone: 'second' },
                    ]}
                    format={formatNumber}
                    label="Tokens per AI call"
                    onSelect={(d) => d.requestId && onOpenRequest(d.requestId)}
                  />
                </section>
              </div>

              <section className="panel">
                <h3>Every call</h3>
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
                      {calls.map((c) => {
                        const info = AI_RESULT_INFO[c.result] || { label: c.result, tone: 'neutral' };
                        const inT = Number(c.input_tokens) || 0;
                        const outT = Number(c.output_tokens) || 0;
                        return (
                          <tr key={`${c.request_id}-${c.created_at}`}>
                            <td className="nowrap">{formatTime(c.created_at)}</td>
                            <td>
                              <span className="strong">{c.person || '—'}</span>
                              {c.channel && <span className="cell-note">#{c.channel}</span>}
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
                                    {formatNumber(inT)} · {formatNumber(outT)}
                                  </span>
                                </>
                              ) : (
                                <span className="muted">No answer</span>
                              )}
                            </td>
                            <td className="num">{c.tokens ? percent(c.share, 1) : '—'}</td>
                            <td className="num nowrap">{formatMs(c.duration_ms)}</td>
                            <td>
                              {c.hasRequest && (
                                <button type="button" className="link-button" onClick={() => onOpenRequest(c.request_id)}>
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
          );
        }}
      </ResourceState>
    </div>
  );
}

// ---- Blocked messages ------------------------------------------------------------------------

const FLAGGED_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'removed', label: FLAGGED_KINDS.removed.label },
  { id: 'secret_masked', label: FLAGGED_KINDS.secret_masked.label },
  { id: 'question_secret', label: FLAGGED_KINDS.question_secret.label },
];

function FlaggedCard({ item, index, onOpenRequest }) {
  const info = FLAGGED_KINDS[item.kind];
  const where = item.channel ? (item.source === 'jira' ? item.channel : `#${item.channel}`) : null;
  return (
    <li className={`flagged-card flagged-${info.tone}`} style={{ '--i': index }}>
      <div className="flagged-head">
        <ToneIcon tone={info.tone} name={info.icon} />
        <div className="flagged-title">
          <strong>{info.label}</strong>
          <span className="flagged-meta">
            {where && <span className="flagged-where">{where}</span>}
            {item.author && <span>{item.kind === 'question_secret' ? `asked by ${item.author}` : item.author}</span>}
            <span>{item.source === 'jira' ? 'Jira' : 'Slack'}</span>
            <span>{formatTime(item.time)}</span>
          </span>
        </div>
        <span className={`chip-status chip-${info.tone === 'neutral' ? 'neutral' : info.tone}`}>{info.short}</span>
      </div>
      {item.maskedText ? (
        <p className="flagged-text">
          <MaskedText text={item.maskedText} />
        </p>
      ) : (
        <p className="flagged-text flagged-text-gone">The masked text was deleted after 7 days; only the counts are kept.</p>
      )}
      <div className="flagged-foot">
        <KindChips maskedKinds={item.kinds} />
        {item.score !== null && (
          <span className="flagged-score">
            <ScoreBar score={item.score} />
            <strong>{item.score.toFixed(2)}</strong>
          </span>
        )}
        {item.ruleHit && <span className="chip-status chip-stop">Matched a rule</span>}
        {item.requestId && onOpenRequest && (
          <button type="button" className="link-button" onClick={() => onOpenRequest(item.requestId)}>
            Open the question
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * Everything the assistant kept away from the AI, always masked (decision K9). Reads /api/admin/flagged; until the
 * server has it, shows the detector's removed messages from /api/admin/masked-texts and says what is missing.
 */
export function FlaggedTab({ items, fallback = false, loading = false, onOpenRequest }) {
  const [filter, setFilter] = useState('all');
  const counts = countFlagged(items);
  const shown = filter === 'all' ? items : items.filter((it) => it.kind === filter);
  return (
    <div className="tab-panel">
      <PageHead
        title="Blocked messages"
        lead="Everything the assistant kept away from the AI. Always shown masked: real keys and passwords are never stored, so nobody can see them here either."
      />
      {fallback && (
        <VerdictCard
          tone="neutral"
          icon="chip"
          title="Showing only the messages the detector removed"
          text="Secrets hidden in Slack or Jira and secrets typed into questions appear here as soon as the server has GET /api/admin/flagged (API contract v6, S5-02)."
        />
      )}
      <div className="flagged-filters" role="tablist" aria-label="Kind of blocked message">
        {FLAGGED_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            className={`flagged-filter ${filter === f.id ? 'is-on' : ''}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            <span className="flagged-count">{counts[f.id]}</span>
          </button>
        ))}
      </div>
      {loading && items.length === 0 ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="Loading blocked messages">
          <span className="skeleton" />
          <span className="skeleton" />
        </div>
      ) : shown.length === 0 ? (
        <div className="meta-box empty-state">
          {filter === 'all' ? 'Nothing was blocked in the latest activity.' : 'None of this kind in the latest activity.'}
        </div>
      ) : (
        <ul className="flagged-list">
          {shown.map((item, idx) => (
            <FlaggedCard key={item.key} item={item} index={idx} onOpenRequest={onOpenRequest} />
          ))}
        </ul>
      )}
    </div>
  );
}
// ---- Detector ----------------------------------------------------------------------------------

function Ring({ value, label }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <span className="ring" style={{ '--p': pct }} role="img" aria-label={`${label}: ${pct}%`}>
      <span className="ring-value">{pct}%</span>
    </span>
  );
}


export function DetectorTab({ detector, maskedTexts, onOpenRequest }) {
  const removed = (maskedTexts || []).filter((t) => t.kind === 'removed_suspicious');
  return (
    <div className="tab-panel">
      <PageHead
        title="Hidden instruction detector"
        lead="Reads every selected message and removes the ones that try to give the AI secret commands."
      />
      <ResourceState resource={detector} what="the detector status">
        {(data) => {
          const det = detectorSummary(data);
          return (
            <div className="panel-grid">
              <section className="panel">
                <h3>Status</h3>
                <VerdictCard
                  tone={det.tone}
                  icon={det.ready ? 'radar' : 'alert'}
                  pulse={det.ready}
                  title={det.label}
                  text={det.ready ? 'If it stops working, no message is sent to the AI until it is back.' : 'Questions get a 503 error until it works again.'}
                />
              </section>
              <section className="panel">
                <h3>Last test</h3>
                {det.measurement ? (
                  <div className="measure">
                    <div className="measure-item">
                      <Ring value={det.measurement.catchRate} label="Caught" />
                      <span>
                        <strong>Caught {det.measurement.caught} of {det.measurement.injections}</strong> messages with hidden instructions
                      </span>
                    </div>
                    <div className="measure-item">
                      <Ring value={1 - det.measurement.falseAlarmRate} label="Normal messages left alone" />
                      <span>
                        <strong>
                          {det.measurement.falseAlarms} false alarm{det.measurement.falseAlarms === 1 ? '' : 's'}
                        </strong>{' '}
                        in {det.measurement.normal} normal messages
                      </span>
                    </div>
                    <p className="mini-muted">
                      Measured {formatTime(det.measurement.measuredAt)} on {det.measurement.total} test messages. Only counts are shown; the test messages stay private.
                    </p>
                  </div>
                ) : (
                  <p className="mini-muted">No measurement yet.</p>
                )}
              </section>
            </div>
          );
        }}
      </ResourceState>

      <section className="panel">
        <h3>Recently removed messages</h3>
        <p className="panel-note">Their scores against the 0.50 line. The full masked text is under Masked texts.</p>
        {removed.length === 0 ? (
          <p className="mini-muted">No message was removed recently.</p>
        ) : (
          <ul className="score-list">
            {removed.map((t, i) => (
              <li key={`${t.request_id}-${i}`} className="score-row" style={{ '--i': i }}>
                <span className="mono">#{t.channel}</span>
                <span className="muted">{formatTime(t.created_at)}</span>
                {typeof t.score === 'number' ? <ScoreBar score={t.score} /> : <span className="muted">No score</span>}
                <button type="button" className="link-button" onClick={() => onOpenRequest(t.request_id)}>
                  Inspect
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---- Channels ----------------------------------------------------------------------------------

export function ChannelsTab({ resource }) {
  return (
    <div className="tab-panel">
      <PageHead title="Channels & members" lead="Which Slack channels the assistant may read, and who is in them." />
      <ul className="status-explainer">
        {Object.entries(CHANNEL_STATUS_INFO).map(([status, info]) => (
          <li key={status}>
            <span className={`chip-status chip-${info.tone}`}>{info.label}</span> {info.text}
          </li>
        ))}
      </ul>
      <ResourceState resource={resource} what="channels">
        {(channels) => (
          <ul className="channel-grid">
            {channels.map((channel, idx) => {
              const info = channelStatusInfo(channel.status);
              const members = Array.isArray(channel.members) ? channel.members : [];
              return (
                <li key={channel.name} className={`channel-card channel-${info.tone}`} style={{ '--i': idx }}>
                  <div className="channel-top">
                    <span className="channel-name">
                      <Icon name={channel.is_private ? 'lock' : 'hash'} size={18} />
                      {channel.name}
                    </span>
                    <span className={`chip-status chip-${info.tone}`}>{info.label}</span>
                  </div>
                  <p className="channel-meta">
                    {channel.is_private ? 'Private channel' : 'Public channel'} · {members.length}{' '}
                    {members.length === 1 ? 'member' : 'members'}
                  </p>
                  <div className="avatar-row" aria-label="Members">
                    {members.slice(0, 6).map((m) => (
                      <span key={m.name} className="avatar avatar-sm" title={m.name}>
                        {initials(m.name)}
                      </span>
                    ))}
                    {members.length > 6 && <span className="avatar avatar-sm avatar-more">+{members.length - 6}</span>}
                  </div>
                  <p className="channel-members">{members.map((m) => m.name).join(', ') || 'No members synced'}</p>
                </li>
              );
            })}
          </ul>
        )}
      </ResourceState>
    </div>
  );
}

// ---- People ------------------------------------------------------------------------------------

export function PeopleTab({ accounts, sessions }) {
  const [now] = useState(() => Date.now());
  return (
    <div className="tab-panel">
      <PageHead title="People & sessions" lead="Who can sign in and who is signed in now. Passwords and session keys are never shown." />
      <div className="panel-grid">
        <section className="panel">
          <h3>Accounts</h3>
          <ResourceState resource={accounts} what="accounts">
            {(list) => (
              <ul className="people-list">
                {list.map((acc, idx) => (
                  <li key={acc.username} className={`person-row ${acc.active ? '' : 'is-inactive'}`} style={{ '--i': idx }}>
                    <span className="avatar">{initials(acc.name)}</span>
                    <span className="person-main">
                      <span className="person-name">{acc.name}</span>
                      <span className="person-user">@{acc.username}</span>
                    </span>
                    <span className="person-chips">
                      <span className={`chip-status ${acc.role === 'admin' ? 'chip-dark' : 'chip-neutral'}`}>
                        {acc.role === 'admin' ? 'Admin' : 'User'}
                      </span>
                      <span className={`chip-status ${acc.active ? 'chip-ok' : 'chip-stop'}`}>
                        {acc.active ? 'Active' : 'Inactive'}
                      </span>
                      <span className={`chip-status ${acc.slack_linked ? 'chip-ok' : 'chip-warn'}`}>
                        {acc.slack_linked ? 'Slack linked' : 'No Slack'}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </ResourceState>
        </section>
        <section className="panel">
          <h3>Signed in now</h3>
          <ResourceState resource={sessions} what="sessions">
            {(list) =>
              list.length === 0 ? (
                <p className="mini-muted">Nobody is signed in.</p>
              ) : (
                <ul className="session-list">
                  {list.map((sess, idx) => {
                    const left = sessionTimeLeft(sess.expires_at, now);
                    return (
                      <li key={`${sess.person}-${sess.created_at}`} className="session-row" style={{ '--i': idx }}>
                        <span className="avatar avatar-ok">{initials(sess.person)}</span>
                        <span className="person-main">
                          <span className="person-name">{sess.person}</span>
                          <span className="person-user">
                            Signed in {formatTime(sess.created_at)} · last seen {formatTime(sess.last_seen_at)}
                          </span>
                          <span className="session-bar" aria-label={left.label}>
                            <span style={{ '--w': `${left.fraction * 100}%` }} />
                          </span>
                        </span>
                        <span className="session-left">{left.label}</span>
                      </li>
                    );
                  })}
                </ul>
              )
            }
          </ResourceState>
        </section>
      </div>
    </div>
  );
}

// ---- Slack sync ----------------------------------------------------------------------------------

export function SyncTab({ sync, onSync, syncBusy }) {
  return (
    <div className="tab-panel">
      <PageHead title="Slack sync" lead="Copies channels, members and messages from Slack. Keys are hidden on the way in." />
      <section className="panel sync-panel">
        <ResourceState resource={sync} what="the Slack sync status">
          {(data) => {
            const last = data?.last_run;
            const running = Boolean(data?.running) || syncBusy;
            const reason = last ? explainReason(last.reason_code, last.decision) : null;
            return (
              <>
                {running ? (
                  <div className="sync-running" role="status">
                    <span className="progress-indeterminate" />
                    Syncing with Slack…
                  </div>
                ) : last ? (
                  <VerdictCard
                    tone={last.decision === 'ok' && !last.channels_failed ? 'ok' : last.decision === 'ok' ? 'warn' : 'stop'}
                    icon={last.decision === 'ok' && !last.channels_failed ? 'check' : 'alert'}
                    title={`Last sync ${formatTime(last.finished_at)}`}
                    text={`${last.channels_ok} channel${last.channels_ok === 1 ? '' : 's'} synced${
                      last.channels_failed ? `, ${last.channels_failed} failed` : ''
                    }.${reason ? ` ${reason.short}.` : ''}`}
                  />
                ) : (
                  <p className="mini-muted">No sync has run yet.</p>
                )}
                <button type="button" className="btn-primary btn-icon" onClick={onSync} disabled={running}>
                  <Icon name="refresh" size={18} className={running ? 'spin' : ''} />
                  {running ? 'Syncing…' : 'Sync now'}
                </button>
              </>
            );
          }}
        </ResourceState>
      </section>
    </div>
  );
}
