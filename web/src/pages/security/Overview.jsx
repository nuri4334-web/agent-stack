import { useRef, useState } from 'react';
import Icon from '../../Icon';
import Avatar from '../../components/Avatar';
import Button from '../../components/Button';
import EmptyState from '../../components/EmptyState';
import ErrorBox from '../../components/ErrorBox';
import StatTile from '../../components/StatTile';
import { formatDuration, formatShortTime as formatTime } from '../../format';
import {
  OVERVIEW_FILTERS,
  detectorSummary,
  filterActivityGroups,
  formatNumber,
  isGatewayStep,
  isStoppedDecision,
  isSyncRunActive,
  normalizeAiCallsData,
  requestHeadline,
  stoppedByStep,
  summarizeAiCalls,
  summarizeEvents,
} from '../../explain';
import { groupEventsByRequestId } from '../../security';
import { DonutChart, RankedBars } from '../../Charts';
import { MiniSteps, RequestExplanation, ToneIcon, VerdictCard } from '../../SecurityExplain';
import { SECURITY_PAGE_TEXTS } from '../../redesignTexts';
import { InitialAvatar, StatusPill } from '../../ui';
import { PageHead } from './shared';

const isGatewayGroup = (group) => group.steps.some((ev) => isGatewayStep(ev.step));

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

const PILL_TONE = { ok: 'ok', warn: 'warn', stop: 'stop', neutral: 'neutral' };

/** One row of the recent-activity table; a gateway request opens its page, any other row opens its explanation below. */
function RequestRow({ group, expanded, onOpen, onToggle }) {
  const headline = requestHeadline(group);
  const gateway = isGatewayGroup(group) && group.request_id;
  const activate = gateway ? onOpen : onToggle;
  return (
    <>
      <tr
        className={`is-clickable request-row request-row-${headline.tone}`}
        tabIndex={0}
        aria-expanded={gateway ? undefined : expanded}
        onClick={activate}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        }}
      >
        <td className="nowrap">{formatTime(group.latest_at)}</td>
        <td>
          <span className="cell-person">
            <InitialAvatar name={group.person || ''} size="sm" />
            <span className="cell-person-name">{group.person || '—'}</span>
          </span>
        </td>
        <td>
          <span className="request-title">{headline.title}</span>
          <span className="request-reason">{headline.reason}</span>
        </td>
        <td>
          <StatusPill tone={PILL_TONE[headline.tone] || 'neutral'}>{headline.chip}</StatusPill>
        </td>
        <td>{gateway ? <MiniSteps steps={group.steps} group={group} /> : null}</td>
        <td className="nowrap mono">{formatDuration(group.duration_ms)}</td>
        <td className="request-chevron" aria-hidden="true">
          <Icon name="chevron" size={18} />
        </td>
      </tr>
      {expanded && !gateway && (
        <tr className="request-row-detail">
          <td colSpan={7}>
            <RequestExplanation group={group} />
          </td>
        </tr>
      )}
    </>
  );
}

function RequestTable({ groups, open, setOpen, onOpenRequest }) {
  return (
    <div className="data-table-wrap">
      <table className="data-table request-table" data-testid="recent-activity-table">
        <caption className="sr-only">{SECURITY_PAGE_TEXTS.recentTitle}</caption>
        <thead>
          <tr>
            <th scope="col">{SECURITY_PAGE_TEXTS.colTime}</th>
            <th scope="col">{SECURITY_PAGE_TEXTS.colUser}</th>
            <th scope="col">{SECURITY_PAGE_TEXTS.colSource}</th>
            <th scope="col">{SECURITY_PAGE_TEXTS.colResult}</th>
            <th scope="col">{SECURITY_PAGE_TEXTS.colChecks}</th>
            <th scope="col">{SECURITY_PAGE_TEXTS.colDuration}</th>
            <th scope="col" className="sr-only">
              {SECURITY_PAGE_TEXTS.colOpen}
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <RequestRow
              key={group.groupKey}
              group={group}
              expanded={Boolean(open[group.groupKey])}
              onOpen={() => onOpenRequest?.(group.request_id)}
              onToggle={() => setOpen((prev) => ({ ...prev, [group.groupKey]: !prev[group.groupKey] }))}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RequestFeed({
  events,
  limit = 6,
  filterKey = null,
  onClearFilter,
  onOpenRequest,
  variant = 'cards',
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
    return (
      <VerdictCard
        tone="neutral"
        icon="clock"
        title="Nothing happened yet"
        text="Questions, sign-ins and syncs will appear here."
      />
    );
  }
  if (variant === 'table') {
    return <RequestTable groups={groups} open={open} setOpen={setOpen} onOpenRequest={onOpenRequest} />;
  }
  return (
    <ul className="request-feed">
      {groups.map((group, idx) => (
        <RequestCard
          key={group.groupKey}
          group={group}
          index={idx}
          expanded={Boolean(open[group.groupKey])}
          onOpen={() => onOpenRequest?.(group.request_id)}
          onToggle={() => setOpen((prev) => ({ ...prev, [group.groupKey]: !prev[group.groupKey] }))}
        />
      ))}
    </ul>
  );
}

function outcomePartsFromEvents(events) {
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

function outcomePartsFromSummary(data) {
  const questions = Number(data?.questions) || 0;
  const answered = Number(data?.answered) || 0;
  const refused = Number(data?.refused) || 0;
  const needsTarget = Number(data?.needs_target) || 0;
  const errors = Number(data?.errors) || 0;
  const otherStopped = Math.max(0, questions - answered - refused - needsTarget - errors);
  const parts = [
    { key: 'answered', label: 'Answered', value: answered, tone: 'ok' },
    { key: 'refused', label: 'Refused', value: refused, tone: 'stop' },
    { key: 'needs_target', label: 'Needs target', value: needsTarget, tone: 'warn' },
    { key: 'errors', label: 'Errors', value: errors, tone: 'stop' },
  ];
  if (otherStopped > 0) {
    parts.push({ key: 'other_stopped', label: 'Other stopped', value: otherStopped, tone: 'stop' });
  }
  return parts;
}

function latestSyncHealth(sources, legacySync) {
  if (sources) {
    if (sources.status === 'loading' || sources.status === 'idle') {
      return { tone: 'neutral', value: 'Loading…' };
    }
    if (sources.status === 'error') {
      return { tone: 'stop', value: 'Could not load' };
    }
    if (sources.status === 'unavailable') {
      return { tone: 'neutral', value: 'Not connected yet' };
    }
    const slackRun = sources.data?.slack?.last_sync || null;
    const jiraRun = sources.data?.jira?.configured !== false ? sources.data?.jira?.last_sync || null : null;
    const runs = [slackRun, jiraRun].filter(Boolean);
    if (runs.some((r) => isSyncRunActive(r))) {
      return { tone: 'neutral', value: 'Syncing…' };
    }
    if (runs.length === 0) {
      return { tone: 'neutral', value: 'No sync yet' };
    }
    const latest = [...runs].sort((a, b) => {
      const ta = new Date(a.finished_at || a.started_at || 0).getTime();
      const tb = new Date(b.finished_at || b.started_at || 0).getTime();
      return tb - ta;
    })[0];
    const hasError = runs.some((r) => r.result === 'error' || Number(r.failed_count) > 0);
    return {
      tone: hasError ? 'warn' : 'ok',
      value: formatTime(latest.finished_at || latest.started_at),
    };
  }
  const last = legacySync?.status === 'ok' ? legacySync.data?.last_run : null;
  if (!last) return { tone: 'neutral', value: 'Not connected yet' };
  return {
    tone: last.decision === 'ok' && !last.channels_failed ? 'ok' : 'warn',
    value: formatTime(last.finished_at),
  };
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

export function OverviewTab({
  summary,
  events = [],
  eventsLoading = false,
  eventsError = '',
  eventsErrorCode = '',
  aiCalls = { status: 'idle', data: null },
  detector = { status: 'idle', data: null },
  sources,
  sync,
  onOpen,
  onOpenRequest,
}) {
  const [kpiFilter, setKpiFilter] = useState(null);
  const activityRef = useRef(null);

  const hasSummaryResource = summary !== undefined && summary !== null;
  const summaryReady =
    hasSummaryResource && (summary.status === 'ok' || (summary.status === 'refreshing' && Boolean(summary.data)));
  const summaryLoading =
    hasSummaryResource && (summary.status === 'loading' || summary.status === 'idle') && !summary.data;
  const summaryError =
    hasSummaryResource && (summary.status === 'error' || summary.status === 'unavailable');

  const eventSummary = summarizeEvents(events);
  const kpiValues = summaryReady
    ? {
        questions: Number(summary.data?.questions) || 0,
        stopped: Math.max(
          0,
          (Number(summary.data?.questions) || 0) - (Number(summary.data?.answered) || 0),
        ),
        alarms: Number(summary.data?.alarms) || 0,
        masked: Number(summary.data?.masked) || 0,
      }
    : {
        questions: eventSummary.requests,
        stopped: eventSummary.stoppedRequests,
        alarms: eventSummary.alarms,
        masked: eventSummary.masked,
      };

  const stops = stoppedByStep(events);
  let aiValue = 'Not connected yet';
  if (aiCalls?.status === 'ok' || (aiCalls?.status === 'refreshing' && aiCalls.data)) {
    const { calls, totals } = normalizeAiCallsData(aiCalls.data);
    if (totals) {
      aiValue = `${totals.calls} ${totals.calls === 1 ? 'call' : 'calls'} · ${formatNumber(totals.tokens)} tokens`;
    } else {
      const ai = summarizeAiCalls(calls);
      aiValue = `${ai.count} calls · ${formatNumber(ai.inputTokens + ai.outputTokens)} tokens`;
    }
  } else if (aiCalls?.status === 'loading' || aiCalls?.status === 'idle') {
    aiValue = 'Loading…';
  } else if (aiCalls?.status === 'error') {
    aiValue = 'Could not load';
  }

  const det =
    detector?.status === 'ok' || (detector?.status === 'refreshing' && detector.data)
      ? detectorSummary(detector.data)
      : null;
  const detValue = det
    ? det.ready
      ? 'Ready'
      : 'Not working'
    : detector?.status === 'loading' || detector?.status === 'idle'
      ? 'Loading…'
      : detector?.status === 'error'
        ? 'Could not load'
        : 'Not connected yet';

  const syncHealth = latestSyncHealth(sources, sync);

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

  const endedParts = summaryReady ? outcomePartsFromSummary(summary.data) : outcomePartsFromEvents(events);
  const endedTotal = endedParts.reduce((sum, p) => sum + (Number(p.value) || 0), 0);

  return (
    <div className="tab-panel">
      <PageHead
        title="Overview"
        lead="What the assistant protected in the last 24 hours. Click any summary card to filter activity, or open a question to inspect every step."
      />

      {summaryLoading ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="Loading summary">
          <span className="skeleton" />
          <span className="skeleton skeleton-short" />
        </div>
      ) : summaryError ? (
        <ErrorBox
          code={summary.error?.code || 'SERVER_ERROR'}
          title="Could not load summary"
          message={summary.error?.message || 'Could not load security summary.'}
        />
      ) : (
        <div className="kpi-row">
          <StatTile
            label="Questions asked"
            value={kpiValues.questions}
            note={kpiFilter === 'questions' ? 'Filtering latest activity' : 'click to filter'}
            icon="chat"
            index={0}
            selected={kpiFilter === 'questions'}
            onClick={() => toggleKpiFilter('questions')}
          />
          <StatTile
            label="Stopped"
            value={kpiValues.stopped}
            note={kpiFilter === 'stopped' ? 'Filtering latest activity' : 'blocked at a safety check'}
            tone="stop"
            icon="x"
            index={1}
            selected={kpiFilter === 'stopped'}
            onClick={() => toggleKpiFilter('stopped')}
          />
          <StatTile
            label="Secrets in questions"
            value={kpiValues.alarms}
            note={kpiFilter === 'alarms' ? 'Filtering latest activity' : 'hidden before the AI'}
            tone="stop"
            icon="alert"
            index={2}
            selected={kpiFilter === 'alarms'}
            onClick={() => toggleKpiFilter('alarms')}
          />
          <StatTile
            label="Values hidden"
            value={kpiValues.masked}
            note={
              kpiFilter === 'masked'
                ? 'Filtering latest activity'
                : summaryReady && Number(summary.data?.suspicious) > 0
                  ? `${Number(summary.data.suspicious)} suspicious removed`
                  : 'keys, personal data, names'
            }
            icon="eyeOff"
            index={3}
            selected={kpiFilter === 'masked'}
            onClick={() => toggleKpiFilter('masked')}
          />
        </div>
      )}

      <div className="panel-grid">
        <section className="panel">
          <h3>How questions ended</h3>
          <p className="panel-note">
            {hasSummaryResource
              ? 'Every question in the last 24 hours, by what happened to it.'
              : 'Every question in the latest activity, by what happened to it.'}
          </p>
          {summaryLoading || (!hasSummaryResource && eventsLoading && events.length === 0) ? (
            <span className="skeleton" aria-busy="true" />
          ) : summaryError ? (
            <p className="mini-muted">Summary counts could not be loaded.</p>
          ) : endedTotal === 0 ? (
            <p className="mini-muted">No questions recorded yet.</p>
          ) : (
            <DonutChart parts={endedParts} label="How questions ended" centerLabel={SECURITY_PAGE_TEXTS.resultsCenter} />
          )}
        </section>
        <section className="panel">
          <h3>Where questions were stopped</h3>
          <p className="panel-note">The safety check that stopped each blocked question.</p>
          {eventsLoading && events.length === 0 ? (
            <span className="skeleton" aria-busy="true" />
          ) : stops.length === 0 ? (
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
              <button type="button" className="link-button" onClick={() => onOpen?.('stopped')}>
                Open Stopped requests
              </button>
            )}
            <button type="button" className="link-button" onClick={() => onOpen?.('activity')}>
              See the full log
            </button>
          </div>
        </div>
        {activeFilterMeta && (
          <div className="activity-filter-bar" role="status" data-testid="overview-active-filter">
            <span className="chip-status chip-dark">
              Filter: {activeFilterMeta.label} ({filteredMatches.length})
            </span>
            <button type="button" className="link-button" onClick={() => setKpiFilter(null)}>
              Clear filter
            </button>
          </div>
        )}
        {eventsError ? (
          <ErrorBox code={eventsErrorCode} message={eventsError} />
        ) : (
          <RequestFeed
            events={events}
            limit={kpiFilter ? 50 : 6}
            variant="table"
            filterKey={kpiFilter}
            onClearFilter={() => setKpiFilter(null)}
            onOpenRequest={onOpenRequest}
          />
        )}
      </section>

      <div className="health-row">
        <HealthItem
          icon="sparkle"
          tone={aiCalls?.status === 'error' ? 'stop' : 'neutral'}
          title="AI calls"
          value={aiValue}
          onOpen={() => onOpen?.('ai')}
        />
        <HealthItem
          icon="radar"
          tone={det ? det.tone : detector?.status === 'error' ? 'stop' : 'neutral'}
          title="Hidden instruction detector"
          value={detValue}
          onOpen={() => onOpen?.('detector')}
        />
        <HealthItem
          icon="refresh"
          tone={syncHealth.tone}
          title="Last sync"
          value={syncHealth.value}
          onOpen={() => onOpen?.('sync')}
        />
      </div>
    </div>
  );
}

export default OverviewTab;
