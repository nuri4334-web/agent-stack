import { useRef, useState } from 'react';
import Icon from './Icon';
import Avatar from './components/Avatar';
import Button from './components/Button';
import EmptyState from './components/EmptyState';
import ScoreBar from './components/ScoreBar';
import SideNav from './components/SideNav';
import StatTile from './components/StatTile';
import { formatClock as clock, formatShortTime as formatTime } from './format';
import {
  AI_RESULT_INFO,
  CHANNEL_STATUS_INFO,
  OVERVIEW_FILTERS,
  STOPPED_CATEGORIES,
  aiCallsWithContext,
  FLAGGED_KINDS,
  channelStatusInfo,
  countFlagged,
  detectorSummary,
  detectorVerdict,
  explainReason,
  explainRequest,
  extractStoppedRequests,
  filterActivityGroups,
  filterStoppedRequests,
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
  summarizeTokenUsage,
} from './explain';
import { groupEventsByRequestId } from './security';
import { cumulative, formatMs, percent, share } from './chartMath';
import { ColumnChart, LineChart, Meter, RankedBars, SegmentedBar, StackedColumns } from './Charts';
import {
  KindChips,
  MiniSteps,
  RequestExplanation,
  MaskedText,
  RequestTimeline,
  ToneIcon,
  VerdictCard,
} from './SecurityExplain';

const isGatewayGroup = (group) => group.steps.some((ev) => isGatewayStep(ev.step));

// ---- Sidebar ---------------------------------------------------------------------------------

export function AdminSidebar({ active, onChange, counts = {}, onRefresh, refreshing }) {
  return (
    <SideNav
      active={active}
      onChange={onChange}
      counts={counts}
      onRefresh={onRefresh}
      refreshing={refreshing}
    />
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
        <Avatar name={group.person || ''} tone={headline.tone} />
        <span className="request-main">
          <span className="request-title">{headline.title}</span>
          <span className="request-reason">{headline.reason}</span>
        </span>
        <span className="request-side">
          <span className={`chip-status chip-${headline.tone}`}>{headline.chip}</span>
          {gateway && <MiniSteps steps={group.steps} group={group} />}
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

export function RequestFeed({
  events,
  limit = 6,
  filterKey = null,
  onClearFilter,
  onOpenRequest,
}) {
  const [open, setOpen] = useState({});
  const allGroups = filterActivityGroups(events, filterKey);
  const groups = limit ? allGroups.slice(0, limit) : allGroups;
  if (groups.length === 0) {
    if (filterKey) {
      const meta = OVERVIEW_FILTERS[filterKey];
      return (
        <EmptyState
          icon="shield"
          title={`No matching items for "${meta?.label || filterKey}"`}
          text="There are no events matching this status in the latest activity."
        >
          {onClearFilter && (
            <Button variant="secondary" size="sm" onClick={onClearFilter}>
              Show all activity
            </Button>
          )}
        </EmptyState>
      );
    }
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
  const [kpiFilter, setKpiFilter] = useState(null);
  const activityRef = useRef(null);
  const summary = summarizeEvents(events);
  const stops = stoppedByStep(events);
  const ai = aiCalls.status === 'ok' ? summarizeAiCalls(aiCalls.data) : null;
  const det = detector.status === 'ok' ? detectorSummary(detector.data) : null;
  const last = sync.status === 'ok' ? sync.data?.last_run : null;
  const notConnected = 'Not connected yet';

  const filteredMatches = kpiFilter ? filterActivityGroups(events, kpiFilter) : null;
  const activeFilterMeta = kpiFilter ? OVERVIEW_FILTERS[kpiFilter] : null;

  const toggleKpiFilter = (key) => {
    setKpiFilter((prev) => {
      const next = prev === key ? null : key;
      if (next && activityRef.current?.scrollIntoView) {
        activityRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return next;
    });
  };

  return (
    <div className="tab-panel">
      <PageHead
        title="Overview"
        lead="What the assistant protected in the latest activity. Click any summary card to filter activity, or open a question to inspect every step."
      />

      <div className="kpi-row">
        <StatTile
          label="Questions asked"
          value={summary.requests}
          note={kpiFilter === 'questions' ? 'Filtering latest activity' : 'click to filter'}
          icon="chat"
          index={0}
          selected={kpiFilter === 'questions'}
          onClick={() => toggleKpiFilter('questions')}
        />
        <StatTile
          label="Stopped"
          value={summary.stoppedRequests}
          note={kpiFilter === 'stopped' ? 'Filtering latest activity' : 'blocked at a safety check'}
          tone="stop"
          icon="x"
          index={1}
          selected={kpiFilter === 'stopped'}
          onClick={() => toggleKpiFilter('stopped')}
        />
        <StatTile
          label="Secrets in questions"
          value={summary.alarms}
          note={kpiFilter === 'alarms' ? 'Filtering latest activity' : 'hidden before the AI'}
          tone="stop"
          icon="alert"
          index={2}
          selected={kpiFilter === 'alarms'}
          onClick={() => toggleKpiFilter('alarms')}
        />
        <StatTile
          label="Values hidden"
          value={summary.masked}
          note={kpiFilter === 'masked' ? 'Filtering latest activity' : 'keys, personal data, names'}
          icon="eyeOff"
          index={3}
          selected={kpiFilter === 'masked'}
          onClick={() => toggleKpiFilter('masked')}
        />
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

      <section className="panel" ref={activityRef}>
        <div className="section-head">
          <h3>{activeFilterMeta ? `Latest activity · ${activeFilterMeta.label}` : 'Latest activity'}</h3>
          <div className="section-actions">
            {kpiFilter === 'stopped' && (
              <button type="button" className="link-button" onClick={() => onOpen('stopped')}>
                Open Stopped requests
              </button>
            )}
            <button type="button" className="link-button" onClick={() => onOpen('activity')}>
              See the full log
            </button>
          </div>
        </div>
        {activeFilterMeta && (
          <div className="activity-filter-bar" role="status" data-testid="overview-active-filter">
            <span className="chip-status chip-dark">
              Filter: {activeFilterMeta.label} ({filteredMatches.length})
            </span>
            <button
              type="button"
              className="link-button"
              onClick={() => setKpiFilter(null)}
            >
              Clear filter
            </button>
          </div>
        )}
        <RequestFeed
          events={events}
          limit={kpiFilter ? 50 : 6}
          filterKey={kpiFilter}
          onClearFilter={() => setKpiFilter(null)}
          onOpenRequest={onOpenRequest}
        />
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
  const tokenStats = aiCalls.status === 'ok' ? summarizeTokenUsage(aiCalls.data, { requestId }) : null;
  const texts = (maskedTexts || []).filter((t) => t.request_id === requestId);
  const requestTokenColumns =
    call && tokenStats
      ? [
          {
            key: 'req-in',
            label: 'Sent (req)',
            value: Number(call.input_tokens) || 0,
            tone: 'base',
            showValue: true,
          },
          {
            key: 'req-out',
            label: 'Received (req)',
            value: Number(call.output_tokens) || 0,
            tone: 'base',
            showValue: true,
          },
          {
            key: 'req-total',
            label: 'This request',
            value: tokenStats.requestTokens,
            tone: 'focus',
            showValue: true,
          },
          {
            key: 'today-total',
            label: 'Used today',
            value: tokenStats.todayTokens,
            tone: 'base',
            showValue: true,
          },
          {
            key: 'all-total',
            label: 'All total',
            value: tokenStats.totalTokens,
            tone: 'base',
            showValue: true,
          },
        ]
      : [];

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
        <Avatar name={group.person || ''} tone={headline.tone} size="lg" />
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
              <div className="token-summary-strip" data-testid="request-token-summary">
                <span className="token-stat-pill token-stat-focus">
                  <span className="token-stat-label">This request</span>
                  <strong>{formatNumber(tokenStats?.requestTokens ?? call.tokens)}</strong>
                </span>
                <span className="token-stat-pill">
                  <span className="token-stat-label">Used today</span>
                  <strong>{formatNumber(tokenStats?.todayTokens ?? 0)}</strong>
                </span>
                <span className="token-stat-pill">
                  <span className="token-stat-label">Total tokens</span>
                  <strong>{formatNumber(tokenStats?.totalTokens ?? call.tokens)}</strong>
                </span>
              </div>
              {requestTokenColumns.length > 0 && (
                <div className="request-token-chart" data-testid="request-token-chart">
                  <ColumnChart
                    data={requestTokenColumns}
                    format={formatNumber}
                    tickFormat={formatNumber}
                    height={150}
                    label="Tokens used by this request compared with today and total"
                  />
                </div>
              )}
              <Meter
                value={call.share}
                label="Share of all tokens in the latest AI calls"
                detail={`${formatNumber(call.tokens)} of ${formatNumber(tokenStats?.totalTokens ?? calls.reduce((s, c) => s + c.tokens, 0))} total tokens${
                  tokenStats && tokenStats.todayTokens > 0
                    ? ` · ${percent(tokenStats.requestShareOfToday, 1)} of today's ${formatNumber(tokenStats.todayTokens)} tokens`
                    : ''
                }.`}
              />
            </>
          ) : (
            <>
              <p className="mini-muted">The AI was not called for this request, so nothing was sent and no tokens were used.</p>
              {tokenStats && tokenStats.totalTokens > 0 && (
                <div className="token-summary-strip" data-testid="request-token-summary">
                  <span className="token-stat-pill">
                    <span className="token-stat-label">This request</span>
                    <strong>0</strong>
                  </span>
                  <span className="token-stat-pill">
                    <span className="token-stat-label">Used today</span>
                    <strong>{formatNumber(tokenStats.todayTokens)}</strong>
                  </span>
                  <span className="token-stat-pill">
                    <span className="token-stat-label">Total tokens</span>
                    <strong>{formatNumber(tokenStats.totalTokens)}</strong>
                  </span>
                </div>
              )}
            </>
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

// ---- Stopped requests --------------------------------------------------------------------------

export function StoppedRequestsTab({ events, maskedTexts = [], loading = false, onOpenRequest }) {
  const [category, setCategory] = useState('all');
  const [personFilter, setPersonFilter] = useState('');
  const [channelFilter, setChannelFilter] = useState('');
  const [query, setQuery] = useState('');

  const allStopped = extractStoppedRequests(events, maskedTexts);
  const categoryCounts = { all: allStopped.length };
  for (const cat of STOPPED_CATEGORIES) {
    if (cat.id !== 'all') {
      categoryCounts[cat.id] = allStopped.filter((item) => item.category === cat.id).length;
    }
  }
  const people = [...new Set(allStopped.map((item) => item.person || 'Anonymous'))].sort();
  const channels = [...new Set(allStopped.map((item) => item.channel).filter(Boolean))].sort();
  const shown = filterStoppedRequests(allStopped, {
    category,
    person: personFilter,
    channel: channelFilter,
    query,
  });
  const hasFilters = category !== 'all' || Boolean(personFilter) || Boolean(channelFilter) || Boolean(query.trim());

  const clearFilters = () => {
    setCategory('all');
    setPersonFilter('');
    setChannelFilter('');
    setQuery('');
  };

  return (
    <div className="tab-panel" data-testid="stopped-requests-tab">
      <PageHead
        title="Stopped requests"
        lead="Every request blocked before or during AI handling: who asked, what channel or action was requested, which safety check stopped it, and why."
      />

      <div className="kpi-row">
        <StatTile
          label="Total stopped"
          value={allStopped.length}
          note="click to show all"
          tone="stop"
          icon="x"
          index={0}
          selected={category === 'all' && !personFilter && !channelFilter && !query}
          onClick={clearFilters}
        />
        <StatTile
          label="Access denied"
          value={categoryCounts.access || 0}
          note="channel or account rules"
          tone="stop"
          icon="lock"
          index={1}
          selected={category === 'access'}
          onClick={() => setCategory((prev) => (prev === 'access' ? 'all' : 'access'))}
        />
        <StatTile
          label="Sign-in & session"
          value={categoryCounts.auth || 0}
          note="unauthenticated or locked"
          tone="warn"
          icon="user"
          index={2}
          selected={category === 'auth'}
          onClick={() => setCategory((prev) => (prev === 'auth' ? 'all' : 'auth'))}
        />
        <StatTile
          label="Safety / detector"
          value={categoryCounts.safety || 0}
          note="detector down or blocked"
          tone="warn"
          icon="radar"
          index={3}
          selected={category === 'safety'}
          onClick={() => setCategory((prev) => (prev === 'safety' ? 'all' : 'safety'))}
        />
      </div>

      <div className="stopped-controls">
        <div className="flagged-filters" role="tablist" aria-label="Stopped request category">
          {STOPPED_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={category === cat.id}
              className={`flagged-filter ${category === cat.id ? 'is-on' : ''}`}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label}
              <span className="flagged-count">{categoryCounts[cat.id] || 0}</span>
            </button>
          ))}
        </div>

        <div className="stopped-filter-inputs">
          <input
            type="search"
            className="text-input stopped-search"
            placeholder="Filter by person, #channel, or reason…"
            aria-label="Filter stopped requests"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {people.length > 0 && (
            <select
              className="text-input stopped-select"
              aria-label="Filter by person"
              value={personFilter}
              onChange={(e) => setPersonFilter(e.target.value)}
            >
              <option value="">All people</option>
              {people.map((p) => (
                <option key={p} value={p === 'Anonymous' ? 'anonymous' : p}>
                  {p}
                </option>
              ))}
            </select>
          )}
          {channels.length > 0 && (
            <select
              className="text-input stopped-select"
              aria-label="Filter by channel"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
            >
              <option value="">All channels</option>
              {channels.map((ch) => (
                <option key={ch} value={ch}>
                  #{ch}
                </option>
              ))}
            </select>
          )}
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      </div>

      {loading && allStopped.length === 0 ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="Loading stopped requests">
          <span className="skeleton" />
          <span className="skeleton" />
        </div>
      ) : shown.length === 0 ? (
        <EmptyState
          icon="shieldCheck"
          title={allStopped.length === 0 ? 'No stopped requests' : 'No stopped requests match these filters'}
          text={
            allStopped.length === 0
              ? 'No question or sign-in was blocked in the latest activity.'
              : 'Try clearing one of the filters above.'
          }
        >
          {hasFilters && (
            <Button variant="secondary" size="sm" onClick={clearFilters}>
              Show all stopped requests
            </Button>
          )}
        </EmptyState>
      ) : (
        <ul className="stopped-list">
          {shown.map((item, idx) => (
            <li key={item.key} className="flagged-card flagged-stop stopped-card" style={{ '--i': idx }}>
              <div className="flagged-head">
                <Avatar name={item.person || ''} tone="stop" />
                <div className="flagged-title">
                  <strong>{item.attemptedAction}</strong>
                  <span className="flagged-meta">
                    {item.target && <span className="flagged-where">{item.target}</span>}
                    <span>Stopped at: {item.stepLabel}</span>
                    <span>{formatTime(item.createdAt)}</span>
                  </span>
                </div>
                <div className="stopped-card-right">
                  <span className="chip-status chip-stop">{item.reasonCode || 'STOPPED'}</span>
                  {item.isGateway && <MiniSteps steps={item.group.steps} group={item.group} />}
                </div>
              </div>

              <div className="stopped-detail">
                <p className="stopped-reason-line">
                  <strong>Why it stopped:</strong> {item.reasonShort}
                  {item.reasonDetail ? ` — ${item.reasonDetail}` : ''}
                </p>
                {item.maskedText ? (
                  <div className="masked-block">
                    <span className="chip-status chip-neutral">Masked text</span>
                    <pre>
                      <MaskedText text={item.maskedText} />
                    </pre>
                  </div>
                ) : (
                  <p className="stopped-privacy-note">
                    <Icon name="lock" size={14} /> Question text is never stored when a request is
                    stopped before sanitization; only the requester, target channel/project, stopping
                    check, and reason are recorded.
                  </p>
                )}
              </div>

              <div className="flagged-foot">
                <span className={`chip-status ${item.aiCalled ? 'chip-warn' : 'chip-neutral'}`}>
                  {item.aiCalled ? 'AI called before stop' : 'AI was not called'}
                </span>
                {item.requestId && <span className="chip-status chip-neutral mono">Request {item.requestId}</span>}
                {item.requestId && item.isGateway && onOpenRequest && (
                  <button type="button" className="link-button" onClick={() => onOpenRequest(item.requestId)}>
                    Inspect request →
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- AI calls & tokens -------------------------------------------------------------------------

export function AiUsageTab({ resource, events, onOpenRequest }) {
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
          const calls = aiCallsWithContext(raw, events);
          const summary = summarizeAiCalls(raw);
          const tokenStats = summarizeTokenUsage(raw);
          const shownCalls = failedOnly ? calls.filter((c) => c.result !== 'ok') : calls;
          const oldestFirst = [...shownCalls].reverse();
          const who = (c) => `${c.person || 'someone'}${c.channel ? ` in #${c.channel}` : ''}`;
          const avgTokens = summary.count ? Math.round(tokenStats.totalTokens / summary.count) : 0;
          return (
            <>
              <div className="kpi-row kpi-row-five">
                <StatTile
                  label="AI calls"
                  value={summary.count}
                  note={failedOnly ? 'click to show all' : `${summary.ok} answered`}
                  icon="sparkle"
                  index={0}
                  selected={!failedOnly}
                  onClick={() => setFailedOnly(false)}
                />
                <StatTile
                  label="Total tokens"
                  value={tokenStats.totalTokens}
                  note={`${formatNumber(tokenStats.totalInput)} sent · ${formatNumber(tokenStats.totalOutput)} received`}
                  icon="chat"
                  index={1}
                  format={formatNumber}
                />
                <StatTile
                  label="Used today"
                  value={tokenStats.todayTokens}
                  note={`${tokenStats.todayCalls} ${tokenStats.todayCalls === 1 ? 'call' : 'calls'} today · ${percent(tokenStats.todayShare)} of total`}
                  icon="clock"
                  index={2}
                  format={formatNumber}
                />
                <StatTile label="Average time" value={summary.avgMs} icon="clock" index={3} format={(v) => formatMs(v)} />
                <StatTile
                  label="Failed calls"
                  value={summary.failed}
                  note={failedOnly ? 'showing failed only' : 'click to filter'}
                  tone="stop"
                  icon="alert"
                  index={4}
                  selected={failedOnly}
                  onClick={() => setFailedOnly((prev) => !prev)}
                />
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
                      <strong>{formatNumber(tokenStats.totalTokens)}</strong>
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
                        key: `${c.request_id}`,
                        label: `${clock(c.created_at)} · ${who(c)} (${formatNumber(c.tokens)} total)`,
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
                  )}
                </section>
              </div>

              <section className="panel">
                <div className="section-head">
                  <h3>{failedOnly ? `Failed calls (${shownCalls.length})` : 'Every call'}</h3>
                  {failedOnly && (
                    <button type="button" className="link-button" onClick={() => setFailedOnly(false)}>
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
        <EmptyState
          icon="shield"
          text={filter === 'all' ? 'Nothing was blocked in the latest activity.' : 'None of this kind in the latest activity.'}
        />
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
                      <Avatar key={m.name} name={m.name} size="sm" />
                    ))}
                    {members.length > 6 && (
                      <Avatar initials={`+${members.length - 6}`} size="sm" tone="more" />
                    )}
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
                    <Avatar name={acc.name} />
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
                        <Avatar name={sess.person} tone="ok" />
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
                <Button variant="primary" icon="refresh" loading={running} onClick={onSync}>
                  {running ? 'Syncing…' : 'Sync now'}
                </Button>
              </>
            );
          }}
        </ResourceState>
      </section>
    </div>
  );
}
