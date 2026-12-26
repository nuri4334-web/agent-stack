import { useState } from 'react';
import Icon from '../../Icon';
import Avatar from '../../components/Avatar';
import ErrorBox from '../../components/ErrorBox';
import ScoreBar from '../../components/ScoreBar';
import { formatShortTime as formatTime } from '../../format';
import {
  AI_RESULT_INFO,
  aiCallsWithContext,
  detectorVerdict,
  explainReason,
  explainRequest,
  findRequestGroup,
  formatNumber,
  formatTargetLabel,
  normalizeAiCallsData,
  requestHeadline,
  requestStepDurations,
  summarizeTokenUsage,
} from '../../explain';
import { groupEventsByRequestId } from '../../security';
import { cumulative, formatMs, percent, share } from '../../chartMath';
import { ColumnChart, LineChart, Meter } from '../../Charts';
import { KindChips, MaskedText, RequestTimeline, VerdictCard } from '../../SecurityExplain';
import { ResourceState } from './shared';

function StepCard({ item, totalMs, event }) {
  const shareText = item.ms !== null && totalMs > 0 ? percent(share(item.ms, totalMs), 1) : '—';
  const stateText = { passed: 'Passed', stopped: 'Stopped', not_run: 'Did not run', missing: 'No record' }[
    item.state
  ];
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

function DetectorScoresList({ items, threshold = 0.5 }) {
  if (!Array.isArray(items) || items.length === 0) {
    return <p className="mini-muted">No message was checked for this question.</p>;
  }
  const sorted = [...items].sort((a, b) => {
    const sa = typeof a?.score === 'number' ? a.score : -1;
    const sb = typeof b?.score === 'number' ? b.score : -1;
    return sb - sa;
  });
  return (
    <ul className="score-list">
      {sorted.map((item, i) => {
        const verdict = detectorVerdict(item);
        const hasScore = typeof item?.score === 'number' && Number.isFinite(item.score);
        const target = formatTargetLabel(item?.channel, item?.source) || '—';
        const sourceLabel = item?.source === 'jira' ? 'Jira' : item?.source === 'slack' ? 'Slack' : item?.source === 'github' ? 'GitHub' : null;
        return (
          <li key={`${item?.created_at || ''}-${item?.channel || ''}-${i}`} className="score-row" style={{ '--i': i }}>
            <span className="score-target">
              {sourceLabel && (
                <span className={`chip-status ${item.source === 'jira' ? 'source-jira' : 'chip-neutral'}`}>
                  {sourceLabel}
                </span>
              )}
              <span className="mono">{target}</span>
            </span>
            <span className={`chip-status chip-${verdict.tone}`}>{verdict.label}</span>
            {hasScore ? (
              <ScoreBar score={item.score} threshold={threshold} />
            ) : (
              <span className="muted">No score</span>
            )}
            <span className="score-value">{hasScore ? item.score.toFixed(2) : '—'}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function RequestDetail({
  requestId,
  requestResource,
  detail,
  resource,
  events = [],
  aiCalls,
  maskedTexts = [],
  scores,
  onBack,
}) {
  const [mode, setMode] = useState('step');
  const rawResource = requestResource ?? detail ?? resource ?? null;
  const resolvedResource =
    rawResource && typeof rawResource === 'object'
      ? 'status' in rawResource
        ? rawResource
        : { status: 'ok', data: rawResource, error: null }
      : null;
  const useV6Detail = resolvedResource !== null;

  if (useV6Detail) {
    if (resolvedResource.status === 'loading' || resolvedResource.status === 'idle') {
      return (
        <div className="tab-panel request-detail">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevron" size={16} className="flip" /> Back
          </button>
          <div className="skeleton-stack" aria-busy="true" aria-label="Loading request details">
            <span className="skeleton" />
            <span className="skeleton" />
            <span className="skeleton skeleton-short" />
          </div>
        </div>
      );
    }

    if (resolvedResource.status === 'error') {
      const isNotFound =
        resolvedResource.error?.status === 404 || resolvedResource.error?.code === 'NOT_FOUND';
      return (
        <div className="tab-panel request-detail">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevron" size={16} className="flip" /> Back
          </button>
          {isNotFound ? (
            <VerdictCard
              tone="neutral"
              icon="clock"
              role="alert"
              title="Request not found"
              text={
                resolvedResource.error?.message ||
                'There is no request with this ID. It may not exist or may have been deleted.'
              }
            />
          ) : (
            <ErrorBox
              code={resolvedResource.error?.code || 'SERVER_ERROR'}
              title="Could not load request"
              message={resolvedResource.error?.message || 'Try again with Refresh.'}
            />
          )}
        </div>
      );
    }
  }

  const detailData = useV6Detail ? resolvedResource.data || {} : null;
  const detailEvents = useV6Detail
    ? Array.isArray(detailData.events)
      ? detailData.events
      : []
    : events;
  const group = useV6Detail
    ? findRequestGroup(detailEvents, requestId) || groupEventsByRequestId(detailEvents)[0] || null
    : findRequestGroup(detailEvents, requestId);

  if (!group) {
    return (
      <div className="tab-panel">
        <button type="button" className="back-link" onClick={onBack}>
          <Icon name="chevron" size={16} className="flip" /> Back
        </button>
        <VerdictCard
          tone="neutral"
          icon="clock"
          title={useV6Detail ? 'Request not found' : 'This request is no longer in the latest activity'}
          text="Refresh, or open it again from the Activity log."
        />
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

  const aiCallsReady = aiCalls && (aiCalls.status === 'ok' || (aiCalls.status === 'refreshing' && aiCalls.data));
  const rawCallsList = aiCallsReady ? normalizeAiCallsData(aiCalls.data).calls : [];
  const callsWithCtx = aiCallsReady ? aiCallsWithContext(rawCallsList, detailEvents) : [];

  let call = null;
  if (useV6Detail) {
    if (detailData.ai_call) {
      const inT = Number(detailData.ai_call.input_tokens) || 0;
      const outT = Number(detailData.ai_call.output_tokens) || 0;
      const ctxMatch = callsWithCtx.find((c) => c.request_id === requestId);
      call = {
        ...detailData.ai_call,
        request_id: requestId,
        tokens: inT + outT,
        share: ctxMatch?.share ?? 0,
      };
    }
  } else if (aiCallsReady) {
    call = callsWithCtx.find((c) => c.request_id === requestId) || null;
  }

  const tokenStats = aiCallsReady ? summarizeTokenUsage(rawCallsList, { requestId }) : null;
  const callInput = Number(call?.input_tokens) || 0;
  const callOutput = Number(call?.output_tokens) || 0;
  const callTokens = callInput + callOutput;

  const requestTokenColumns = call
    ? tokenStats && tokenStats.totalTokens > 0
      ? [
          { key: 'req-in', label: 'Sent (req)', value: callInput, tone: 'base', showValue: true },
          { key: 'req-out', label: 'Received (req)', value: callOutput, tone: 'base', showValue: true },
          {
            key: 'req-total',
            label: 'This request',
            value: tokenStats.requestFound ? tokenStats.requestTokens : callTokens,
            tone: 'focus',
            showValue: true,
          },
          { key: 'today-total', label: 'Used today', value: tokenStats.todayTokens, tone: 'base', showValue: true },
          { key: 'all-total', label: 'All total', value: tokenStats.totalTokens, tone: 'base', showValue: true },
        ]
      : [
          { key: 'req-in', label: 'Sent', value: callInput, tone: 'base', showValue: true },
          { key: 'req-out', label: 'Received', value: callOutput, tone: 'base', showValue: true },
          { key: 'req-total', label: 'Total', value: callTokens, tone: 'focus', showValue: true },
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
  const line = ran.map((s, i) => ({
    key: s.step,
    label: `${s.label} (running total)`,
    short: s.label,
    value: running[i],
    tone: s.state === 'stopped' ? 'stop' : 'base',
  }));

  const detectorDownInRequest = group.steps.some(
    (ev) => ev.step === 'sanitization' && ev.reason_code === 'SECURITY_CHECK_UNAVAILABLE',
  );
  const v6DetectorScores =
    useV6Detail && Array.isArray(detailData.detector_scores) ? detailData.detector_scores : [];

  const legacyTexts = useV6Detail ? [] : (maskedTexts || []).filter((t) => t.request_id === requestId);
  const v6MaskedText =
    useV6Detail && typeof detailData.masked_text === 'string' ? detailData.masked_text : null;
  const v6Removed = useV6Detail && Array.isArray(detailData.removed) ? detailData.removed : [];
  // S7-04: a text is written before every AI call and for every removed message, so its absence means it was deleted.
  const sentTextDeleted = useV6Detail && Boolean(detailData.ai_call) && !v6MaskedText;
  const removedTextDeleted = useV6Detail && Number(group.suspicious_count) > 0 && v6Removed.length === 0;
  const hasWhatAiSaw = useV6Detail
    ? Boolean(v6MaskedText) || v6Removed.length > 0 || sentTextDeleted || removedTextDeleted
    : legacyTexts.length > 0;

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
            <span className="chip-status chip-neutral mono">Request {group.request_id || requestId}</span>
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
          {!useV6Detail && !aiCallsReady ? (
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
                  <strong>{formatNumber(tokenStats?.requestFound ? tokenStats.requestTokens : callTokens)}</strong>
                </span>
                {tokenStats && (
                  <>
                    <span className="token-stat-pill">
                      <span className="token-stat-label">Used today</span>
                      <strong>{formatNumber(tokenStats.todayTokens)}</strong>
                    </span>
                    <span className="token-stat-pill">
                      <span className="token-stat-label">Total tokens</span>
                      <strong>{formatNumber(tokenStats.totalTokens)}</strong>
                    </span>
                  </>
                )}
              </div>
              {requestTokenColumns.length > 0 && (
                <div className="request-token-chart" data-testid="request-token-chart">
                  <ColumnChart
                    data={requestTokenColumns}
                    format={formatNumber}
                    tickFormat={formatNumber}
                    height={150}
                    label="Tokens used by this request"
                  />
                </div>
              )}
              {tokenStats && tokenStats.totalTokens > 0 && (
                <Meter
                  value={callTokens / tokenStats.totalTokens}
                  label="Share of all tokens in the latest AI calls"
                  detail={`${formatNumber(callTokens)} of ${formatNumber(tokenStats.totalTokens)} total tokens${
                    tokenStats.todayTokens > 0
                      ? ` · ${percent(tokenStats.requestFound ? tokenStats.requestShareOfToday : callTokens / tokenStats.todayTokens, 1)} of today's ${formatNumber(tokenStats.todayTokens)} tokens`
                      : ''
                  }.`}
                />
              )}
            </>
          ) : (
            <>
              <p className="mini-muted">
                The AI was not called for this request, so nothing was sent and no tokens were used.
              </p>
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
        <p className="panel-note">
          The score of every message checked for this question. Messages from 0.50 up are removed.
          Only scores are shown; the messages stay private.
        </p>
        {useV6Detail ? (
          detectorDownInRequest ? (
            <VerdictCard
              tone="stop"
              icon="alert"
              title="The detector was not working"
              text="No message could be checked, so none was sent to the AI and the person saw a 503 error."
            />
          ) : (
            <DetectorScoresList items={v6DetectorScores} threshold={0.5} />
          )
        ) : (
          <ResourceState resource={scores} what="detector scores">
            {(data) =>
              !data.available ? (
                <VerdictCard
                  tone="stop"
                  icon="alert"
                  title="The detector was not working"
                  text="No message could be checked, so none was sent to the AI and the person saw a 503 error."
                />
              ) : (
                <DetectorScoresList items={data.checked} threshold={data.threshold} />
              )
            }
          </ResourceState>
        )}
      </section>

      {hasWhatAiSaw && (
        <section className="panel">
          <h3>What the AI saw</h3>
          <p className="panel-note">
            The text after hiding: keys are [REDACTED], people and personal data are placeholders.
          </p>
          {useV6Detail ? (
            <>
              {v6Removed.map((item, i) => {
                const where = formatTargetLabel(item.channel, item.source);
                return (
                  <div key={`removed-${i}`} className="masked-block is-removed">
                    <span className="chip-status chip-warn">
                      Removed from {where || 'source'}
                      {item.author ? ` · ${item.author}` : ''}
                    </span>
                    <pre>
                      {item.masked_text ? (
                        <MaskedText text={item.masked_text} />
                      ) : (
                        'This text was deleted; texts are kept 7 days by default.'
                      )}
                    </pre>
                  </div>
                );
              })}
              {(sentTextDeleted || removedTextDeleted) && (
                <p className="mini-muted" data-testid="request-text-deleted">
                  {sentTextDeleted
                    ? 'The text sent to the AI was deleted'
                    : 'The text of the removed messages was deleted'}: texts are kept 7 days by default. The counts
                  are still shown.
                </p>
              )}
              {v6MaskedText && (
                <div className="masked-block">
                  <span className="chip-status chip-neutral">Sent to the AI</span>
                  <pre>
                    <MaskedText text={v6MaskedText} />
                  </pre>
                </div>
              )}
            </>
          ) : (
            legacyTexts.map((t, i) => (
              <div key={i} className={`masked-block ${t.kind === 'removed_suspicious' ? 'is-removed' : ''}`}>
                <span
                  className={`chip-status ${t.kind === 'removed_suspicious' ? 'chip-warn' : 'chip-neutral'}`}
                >
                  {t.kind === 'removed_suspicious' ? `Removed from #${t.channel}` : 'Sent to the AI'}
                </span>
                <pre>
                  <MaskedText text={t.text} />
                </pre>
              </div>
            ))
          )}
        </section>
      )}
    </div>
  );
}

export default RequestDetail;
