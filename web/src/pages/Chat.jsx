import { useEffect, useRef, useState } from 'react';
import { askQuestion } from '../api';
import Icon from '../Icon';
import ActionCard from '../components/ActionCard';
import Badge from '../components/Badge';
import Banner from '../components/Banner';
import Button from '../components/Button';
import Card from '../components/Card';
import ConnectCard from '../components/ConnectCard';
import ErrorBox from '../components/ErrorBox';
import StepTrack from '../components/StepTrack';
import TargetPicker from '../components/TargetPicker';
import { HowItWorks, MaskedText, SecurityChecklist } from '../SecurityExplain';
import { clearConnectParams, parseConnectQuery } from '../connectErrors';
import { formatLocalTime } from '../format';
import { getCurrentSearch } from '../router';
import {
  SECRET_ALARM_WARNING,
  canSubmitQuestion,
  getSuspiciousWarning,
  maskQuestionForDisplay,
  normalizeChannelList,
  normalizeSecuritySummary,
} from '../security';
import {
  ALARM_EXPLANATION,
  NO_ACCESS_EXPLANATION,
  REMOVED_LIST_NOTE,
  buildVerdict,
  heldBackNote,
  removedMessagesOf,
  sourcesNote,
  suspiciousExplanation,
  wasAiCalled,
} from '../explain';
import { stepsFromResponse } from '../steps';
import {
  TARGET_PICKER_HINT,
  TARGET_SOURCES,
  appendTargetChip,
  completeTargetSelection,
  formatSourceMeta,
  getActiveTargetQuery,
  normalizePeopleList,
  normalizeProjectList,
  resolveTargetPickerKey,
  tokenizeQuestionTargets,
  uniqueTargetSources,
} from '../targets';

const NEEDS_TARGET_DEFAULT = 'Which channel, project or repository? Pick one with #, @ or repo:.';

/** Renders an answer, security alerts, 7-step safety track, sources, and summary badges. */
export function ChatAnswerView({
  answerData,
  isAdmin = false,
  channels = [],
  projects = [],
  onPickTarget,
  onApproveAction,
  onCancelAction,
  onSessionLost,
}) {
  if (!answerData) return null;

  const isNoAccess = answerData.status === 'no_access';
  const isNeedsTarget = answerData.status === 'needs_target';
  const isActionProposed =
    answerData.status === 'action_proposed' &&
    Boolean(answerData.action && typeof answerData.action === 'object');
  const sources = Array.isArray(answerData.sources) ? answerData.sources : [];
  const security = normalizeSecuritySummary(answerData.security);
  const suspiciousWarning = getSuspiciousWarning(security);
  const removedMessages = removedMessagesOf(answerData);
  const heldBack = heldBackNote(removedMessages.length);
  const aiCalled = wasAiCalled(answerData);
  const verdict = buildVerdict(answerData);
  const chipChannels = normalizeChannelList(channels);
  const chipProjects = normalizeProjectList(projects);

  return (
    <div className="answer-view" key={answerData.request_id}>
      {security.alarm && (
        <Banner
          tone="stop"
          icon="alert"
          pulse
          className="alarm-warning-box"
          role="alert"
          title={SECRET_ALARM_WARNING}
          text={ALARM_EXPLANATION}
        />
      )}

      {suspiciousWarning && (
        <Banner
          tone="warn"
          icon="shield"
          className="suspicious-warning-box"
          role="alert"
          title={suspiciousWarning}
          text={suspiciousExplanation(!aiCalled)}
        />
      )}

      {verdict && (
        <Banner tone={verdict.tone} title={verdict.title} text={verdict.text} role="status" />
      )}

      {isNoAccess ? (
        <Banner
          tone="dark"
          icon="lock"
          className="no-access-box"
          role="status"
          title={
            <>
              <strong>Access Restricted: </strong>
              {answerData.answer}
            </>
          }
          text={NO_ACCESS_EXPLANATION}
        />
      ) : isNeedsTarget ? (
        <Banner
          tone="neutral"
          icon="info"
          className="needs-target-box"
          role="status"
          data-testid="needs-target-card"
          title={answerData.answer || NEEDS_TARGET_DEFAULT}
          text="Choose one of your Slack channels or Jira projects below to add it to your question."
        >
          {(chipChannels.length > 0 || chipProjects.length > 0) && (
            <div className="target-chips" role="group" aria-label="Available channels and projects">
              {chipChannels.map((ch) => (
                <button
                  key={`slack-${ch}`}
                  type="button"
                  className="target-chip target-chip-slack"
                  data-testid={`target-chip-slack-${ch}`}
                  onClick={() => onPickTarget?.('slack', ch)}
                >
                  #{ch}
                </button>
              ))}
              {chipProjects.map((proj) => (
                <button
                  key={`jira-${proj.key}`}
                  type="button"
                  className="target-chip target-chip-jira"
                  data-testid={`target-chip-jira-${proj.key}`}
                  onClick={() => onPickTarget?.('jira', proj.key)}
                >
                  @{proj.key}
                </button>
              ))}
            </div>
          )}
        </Banner>
      ) : isActionProposed ? (
        <div className="action-proposed-wrap" data-testid="action-proposed-wrap">
          {typeof answerData.answer === 'string' && answerData.answer.trim() && (
            <p className="action-proposed-note">
              <MaskedText text={answerData.answer} />
            </p>
          )}
          <ActionCard
            action={answerData.action}
            variant="chat"
            onApprove={onApproveAction}
            onCancel={onCancelAction}
            onSessionLost={onSessionLost}
          />
        </div>
      ) : (
        <div className="answer-bubble">
          <span className="answer-avatar" aria-hidden="true">
            <Icon name="sparkle" size={18} />
          </span>
          <div className="answer-body">
            <div className="answer-text">
              <MaskedText text={answerData.answer} />
            </div>
            {heldBack && (
              <p className="held-back-note" data-testid="held-back-note">
                {heldBack}
              </p>
            )}
            {removedMessages.length > 0 && (
              <details className="held-back-box" data-testid="held-back-box">
                <summary className="held-back-summary">{`Held-back messages (${removedMessages.length})`}</summary>
                <ul className="removed-list" aria-label="Messages not sent to the AI">
                  {removedMessages.map((m, idx) => (
                    <li key={m.key} className="removed-item" style={{ '--i': idx }}>
                      <Icon name="eyeOff" size={15} />
                      <span className="removed-author">{m.author}</span>
                      <span className="removed-where">
                        {m.source === 'jira' ? m.channel : m.source === 'github' ? `repo:${m.channel}` : `#${m.channel}`}
                      </span>
                      <span className="removed-time">{formatLocalTime(m.time)}</span>
                      <span className="removed-tag">Not sent to the AI</span>
                      {m.text && (
                        <p className="removed-text">
                          <MaskedText text={m.text} />
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="removed-note">{REMOVED_LIST_NOTE}</p>
              </details>
            )}
          </div>
        </div>
      )}

      <section className="answer-section">
        <h4>Safety checks</h4>
        <StepTrack answerData={answerData} variant="journey" />
      </section>

      <section className="answer-section">
        <h4>Messages It Is Based On (Sources)</h4>
        <p className="section-note">{sourcesNote(answerData)}</p>
        {sources.length === 0 ? (
          <div className="muted small">No sources</div>
        ) : (
          <ul className="sources-list">
            {sources.map((s, idx) => {
              const meta = formatSourceMeta(s);
              return (
                <li
                  key={s.id}
                  className="source-item"
                  data-source={meta.source}
                  style={{ '--i': idx }}
                >
                  <div className="source-meta">
                    <span
                      className={`source-channel ${meta.isJira ? 'source-jira' : 'source-slack'}`}
                    >
                      {meta.badge}
                    </span>
                    {meta.source !== 'github' && <span className="strong">{s.author}</span>}
                    <span className="muted">{formatLocalTime(s.time)}</span>
                  </div>
                  {meta.source === 'github' ? (
                    <div className="source-file" data-testid="source-github">
                      <div className="source-path mono">
                        {`${s.path ?? ''} · lines ${s.start_line}\u2013${s.end_line}`}
                      </div>
                      <pre className="source-code">{s.text}</pre>
                    </div>
                  ) : (
                    <div className="source-text">
                      <MaskedText text={s.text} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <details className="answer-details">
        <summary>
          <Icon name="chevron" size={16} className="details-chevron" />
          What each safety check did
        </summary>
        <SecurityChecklist answerData={answerData} />
      </details>

      <div
        className="security-badges"
        role="group"
        aria-label={`Security summary: Blocked: ${security.blocked} | Masked: ${security.masked} | Suspicious: ${security.suspicious}`}
      >
        <Badge tone={security.blocked > 0 ? 'warn' : 'neutral'}>
          Blocked: {security.blocked}
        </Badge>
        <Badge tone="neutral">Masked: {security.masked}</Badge>
        <Badge tone={security.suspicious > 0 ? 'warn' : 'neutral'}>
          Suspicious: {security.suspicious}
        </Badge>
        {isAdmin && answerData.request_id && (
          <Badge tone="neutral" className="mono">
            Request ID {answerData.request_id}
          </Badge>
        )}
      </div>
    </div>
  );
}

function resolveInitialItemsForTrigger(
  trigger,
  { initialChannels, initialProjects, initialPeople, initialTargets },
) {
  if (initialTargets && typeof initialTargets === 'object' && trigger in initialTargets) {
    return initialTargets[trigger];
  }
  if (trigger === '#') return initialChannels;
  if (trigger === '@') return initialProjects;
  if (trigger === '+') return initialPeople;
  return null;
}

function buildInitialSourceState(sources, initialProps) {
  const map = {};
  if (!Array.isArray(sources)) return map;
  for (const src of sources) {
    if (!src || typeof src.trigger !== 'string') continue;
    const preloaded = resolveInitialItemsForTrigger(src.trigger, initialProps);
    if (preloaded !== null && preloaded !== undefined) {
      map[src.trigger] = { items: Array.isArray(preloaded) ? preloaded : [], loaded: true };
    }
  }
  // Preloaded lists of a contextual source (keyed by its cacheKey, e.g. `/:{"repo":"payments"}`).
  const preloadedTargets = initialProps?.initialTargets;
  if (preloadedTargets && typeof preloadedTargets === 'object') {
    for (const [key, list] of Object.entries(preloadedTargets)) {
      if (!(key in map) && Array.isArray(list)) {
        map[key] = { items: list, loaded: true };
      }
    }
  }
  return map;
}

function prepareQuestionBubbleState(rawQuestion) {
  if (typeof rawQuestion !== 'string' || !rawQuestion) {
    return { text: '', hadKnownSecret: false };
  }
  const masked = maskQuestionForDisplay(rawQuestion);
  return {
    text: masked,
    hadKnownSecret: masked !== rawQuestion,
  };
}

/** Main chat page: Connect Slack/Jira cards, target picker (#/@/+), question input, safety checks, and answer. */
export function Chat({
  currentUser = null,
  onSessionLost,
  initialSearch = null,
  initialChannels = null,
  initialProjects = null,
  initialPeople = null,
  initialTargets = null,
  initialQuestion = '',
  initialCursor = null,
  initialSentQuestion = '',
  initialAnswerData = null,
  sources = TARGET_SOURCES,
  questionRequest = null,
}) {
  const startQuestion = typeof initialQuestion === 'string' ? initialQuestion : '';
  const startCursor =
    typeof initialCursor === 'number' && !Number.isNaN(initialCursor)
      ? initialCursor
      : startQuestion.length;

  const [question, setQuestion] = useState(startQuestion);
  // S6-05: `questionRequest = { text, nonce }`: when the nonce changes the box holds `text` (never sent by itself).
  const [handledNonce, setHandledNonce] = useState(null);
  const [sentBubble, setSentBubble] = useState(() =>
    prepareQuestionBubbleState(initialSentQuestion),
  );
  const [typing, setTyping] = useState(false);
  const [answerData, setAnswerData] = useState(initialAnswerData);
  const [errorInfo, setErrorInfo] = useState(null);

  const [connectNotice, setConnectNotice] = useState(
    () => parseConnectQuery(initialSearch ?? getCurrentSearch()).notice,
  );

  const [sourceState, setSourceState] = useState(() =>
    buildInitialSourceState(sources, {
      initialChannels,
      initialProjects,
      initialPeople,
      initialTargets,
    }),
  );

  const [cursorPos, setCursorPos] = useState(startCursor);
  const [pickerDismissed, setPickerDismissed] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const requestNonce = questionRequest && typeof questionRequest === 'object' ? questionRequest.nonce : null;
  if (requestNonce !== null && requestNonce !== undefined && requestNonce !== handledNonce) {
    // A new request of the assistant robot: the box holds its text now (adjusted while rendering, no extra effect).
    setHandledNonce(requestNonce);
    if (typeof questionRequest.text === 'string') {
      setQuestion(questionRequest.text);
      setCursorPos(questionRequest.text.length);
      setPickerDismissed(true);
      setHighlightedIndex(0);
    }
  }

  const submittingRef = useRef(false);
  const questionInputRef = useRef(null);
  const cursorPosRef = useRef(startCursor);
  const pendingSelectionRef = useRef(null);
  const contextRequestsRef = useRef(new Set());

  useEffect(() => {
    if (requestNonce === null || requestNonce === undefined) return;
    const el = questionInputRef.current;
    if (!el) return;
    el.focus?.();
    const end = typeof el.value === 'string' ? el.value.length : 0;
    cursorPosRef.current = end;
    try {
      el.setSelectionRange?.(end, end);
    } catch {
      // Not every input type supports a selection range.
    }
  }, [requestNonce]);

  const isAdmin = currentUser?.role === 'admin';
  const triggersKey = Array.isArray(sources)
    ? sources.map((s) => s?.trigger || '').join('\0')
    : '';

  // Clean ?connected= / ?connect_error= from the address bar once read (History replaceState).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    clearConnectParams(window);
  }, []);

  // Restore input caret position after replacing a target fragment with `<trigger><value> `.
  useEffect(() => {
    if (pendingSelectionRef.current === null) return;
    const nextCursor = pendingSelectionRef.current;
    pendingSelectionRef.current = null;
    const el = questionInputRef.current;
    if (!el) return;
    if (typeof el.setSelectionRange === 'function') {
      try {
        el.setSelectionRange(nextCursor, nextCursor);
      } catch {
        // Ignore environments that do not support setSelectionRange.
      }
    } else {
      el.selectionStart = nextCursor;
      el.selectionEnd = nextCursor;
    }
  }, [question, cursorPos]);

  // Fetch every configured target source once when the user is signed in.
  useEffect(() => {
    if (!currentUser || !Array.isArray(sources)) return undefined;
    let cancelled = false;
    let sessionLostSignaled = false;

    async function loadTargets() {
      await Promise.all(
        uniqueTargetSources(sources).map(async (src) => {
          if (!src || typeof src.trigger !== 'string' || typeof src.load !== 'function') {
            return;
          }
          // Contextual sources (e.g. `/`) load on first need for their cacheKey, see below.
          if (typeof src.contextOf === 'function') {
            return;
          }
          const preloaded = resolveInitialItemsForTrigger(src.trigger, {
            initialChannels,
            initialProjects,
            initialPeople,
            initialTargets,
          });
          if (preloaded !== null && preloaded !== undefined) {
            return;
          }
          try {
            const list = await src.load();
            if (!cancelled) {
              setSourceState((prev) => ({
                ...prev,
                [src.trigger]: { items: Array.isArray(list) ? list : [], loaded: true },
              }));
            }
          } catch (err) {
            if (!cancelled) {
              if (err?.status === 401) {
                if (!sessionLostSignaled) {
                  sessionLostSignaled = true;
                  onSessionLost?.();
                }
                return;
              }
              const treatAsEmptyLoaded = err?.status === 404;
              setSourceState((prev) => ({
                ...prev,
                [src.trigger]: { items: [], loaded: treatAsEmptyLoaded },
              }));
            }
          }
        }),
      );
    }

    loadTargets();
    return () => {
      cancelled = true;
    };
  }, [
    currentUser,
    initialChannels,
    initialProjects,
    initialPeople,
    initialTargets,
    onSessionLost,
    sources,
    triggersKey,
  ]);

  const effectiveChannels = currentUser
    ? normalizeChannelList(sourceState['#']?.items ?? [])
    : [];
  const effectiveProjects = currentUser
    ? normalizeProjectList(sourceState['@']?.items ?? [])
    : [];
  const effectivePeople = currentUser
    ? normalizePeopleList(sourceState['+']?.items ?? [])
    : [];

  const activeQuery = getActiveTargetQuery(question, cursorPos, sources, sourceState);
  const activeSource = activeQuery?.source || null;
  const activeKey = activeQuery?.cacheKey || null;
  const activeEntry = activeKey ? sourceState[activeKey] : null;
  const activeListLoaded = Boolean(activeEntry?.loaded);
  const activeRawItems = currentUser && activeListLoaded ? activeEntry.items : [];

  // A contextual source (e.g. `/` folders of `repo:<name>`) loads the first time its cacheKey is needed.
  // No repeated request while loading or after a failure in the same session.
  const activeContext = activeQuery?.context || null;
  useEffect(() => {
    const requests = contextRequestsRef.current;
    return () => requests.clear();
  }, [currentUser]);
  useEffect(() => {
    if (!currentUser || !activeSource || !activeContext || !activeKey) return undefined;
    if (typeof activeSource.load !== 'function') return undefined;
    if (sourceState[activeKey] || contextRequestsRef.current.has(activeKey)) return undefined;
    contextRequestsRef.current.add(activeKey);
    // Not cancelled when the person keeps typing: the answer is kept for this key.
    (async () => {
      try {
        const list = await activeSource.load(activeContext);
        setSourceState((prev) => ({
          ...prev,
          [activeKey]: { items: Array.isArray(list) ? list : [], loaded: true },
        }));
      } catch (err) {
        if (err?.status === 401) {
          onSessionLost?.();
          return;
        }
        // Any failure (404 included): the list does not open for this key, no error text.
        setSourceState((prev) => ({ ...prev, [activeKey]: { items: [], loaded: false } }));
      }
    })();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, activeKey, activeSource, onSessionLost]);

  const allActiveItems =
    activeSource && activeListLoaded ? activeSource.filter(activeRawItems, '') : [];
  const filteredTargets =
    activeSource && activeListLoaded
      ? activeSource.filter(activeRawItems, activeQuery.query)
      : [];
  const activeHasAnyItems = allActiveItems.length > 0;

  const isPickerOpen = Boolean(
    currentUser &&
      activeQuery &&
      activeSource &&
      activeListLoaded &&
      !pickerDismissed &&
      (filteredTargets.length > 0 || !activeHasAnyItems),
  );
  const safeHighlightedIndex =
    filteredTargets.length > 0 ? Math.min(highlightedIndex, filteredTargets.length - 1) : 0;

  const effectiveRepos = currentUser ? (sourceState['repo:']?.items ?? []) : [];
  const questionSegments = tokenizeQuestionTargets(question, {
    channels: effectiveChannels,
    projects: effectiveProjects,
    people: effectivePeople,
    repos: effectiveRepos,
  });
  const hasUnknownTarget = questionSegments.some((s) => s.color === 'red');

  const handleQuestionChange = (e) => {
    const nextValue = e.target.value;
    const rawSelection = e.target.selectionStart;
    const nextCursor =
      typeof rawSelection === 'number' && rawSelection > 0 ? rawSelection : nextValue.length;
    cursorPosRef.current = nextCursor;
    setQuestion(nextValue);
    setCursorPos(nextCursor);
    setPickerDismissed(false);
    setHighlightedIndex(0);
  };

  const handleSelectTarget = (value) => {
    const currentCursor = cursorPosRef.current || question.length;
    const active = getActiveTargetQuery(question, currentCursor, sources, sourceState);
    if (!active) return;
    const { text: nextValue, cursor: nextCursor } = completeTargetSelection(
      question,
      value,
      currentCursor,
      sources,
      sourceState,
    );
    cursorPosRef.current = nextCursor;
    pendingSelectionRef.current = nextCursor;
    setQuestion(nextValue);
    setCursorPos(nextCursor);
    setPickerDismissed(false);
    setHighlightedIndex(0);
    const el = questionInputRef.current;
    el?.focus?.();
    if (el && typeof el.setSelectionRange === 'function') {
      try {
        el.setSelectionRange(nextCursor, nextCursor);
      } catch {
        // Applied after render in useEffect.
      }
    }
  };

  const handlePickTargetChip = (kind, value) => {
    const nextValue = appendTargetChip(question, kind, value);
    const nextCursor = nextValue.length;
    cursorPosRef.current = nextCursor;
    pendingSelectionRef.current = nextCursor;
    setQuestion(nextValue);
    setCursorPos(nextCursor);
    setPickerDismissed(true);
    setHighlightedIndex(0);
    questionInputRef.current?.focus?.();
  };

  const handleQuestionKeyDown = (e) => {
    const decision = resolveTargetPickerKey(e.key, {
      open: isPickerOpen,
      shiftKey: Boolean(e.shiftKey),
      items: filteredTargets,
      highlightedIndex: safeHighlightedIndex,
      source: activeSource,
    });
    if (!decision.handled) {
      // Tab in an empty list: close the picker, let the browser move the focus (S6-07).
      if (decision.action === 'close') setPickerDismissed(true);
      return;
    }

    e.preventDefault();
    if (decision.action === 'close') {
      setPickerDismissed(true);
    } else if (decision.action === 'move') {
      setHighlightedIndex(decision.index);
    } else if (decision.action === 'select') {
      handleSelectTarget(decision.value);
    }
  };

  const sendQuestion = async (e) => {
    e.preventDefault();
    if (!canSubmitQuestion(question, typing || submittingRef.current)) return;

    submittingRef.current = true;
    const trimmed = question.trim();
    const preparedBubble = prepareQuestionBubbleState(trimmed);

    cursorPosRef.current = 0;
    setSentBubble(preparedBubble);
    setQuestion('');
    setCursorPos(0);
    setPickerDismissed(false);
    setHighlightedIndex(0);
    setTyping(true);
    setAnswerData(null);
    setErrorInfo(null);

    try {
      const result = await askQuestion(trimmed);
      if (result?.security?.alarm === true) {
        const alarmText = maskQuestionForDisplay(trimmed, result.security);
        setSentBubble({
          text: alarmText,
          hadKnownSecret: alarmText !== '[REDACTED]' || trimmed === '[REDACTED]',
        });
      }
      setAnswerData(result);
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setErrorInfo({
        status: err?.status || 0,
        code: err?.code || 'ERROR',
        message: err?.message || 'Could not reach the server.',
      });
    } finally {
      submittingRef.current = false;
      setTyping(false);
    }
  };

  const security = normalizeSecuritySummary(answerData?.security);
  const displayedQuestion = !sentBubble.text
    ? ''
    : security.alarm && !sentBubble.hadKnownSecret
      ? '[REDACTED]'
      : sentBubble.text;
  const errorSteps = errorInfo ? stepsFromResponse(null, errorInfo) : [];

  return (
    <div className="chat-layout">
      <section className="chat-hero">
        <h1>Ask about your team&apos;s Slack and Jira</h1>
        <p className="page-lead">
          Answers come only from channels and projects you can see. Secrets and personal data are
          hidden before the AI reads anything.
        </p>
      </section>

      <ConnectCard
        currentUser={currentUser}
        notice={connectNotice}
        onDismissNotice={() => setConnectNotice(null)}
      />

      <Card variant="large" className="chat-card">
        {!displayedQuestion && !typing && !errorInfo && !answerData && (
          <div className="chat-empty">
            <span className="chat-empty-icon" aria-hidden="true">
              <Icon name="chat" size={28} />
            </span>
            <p>
              Try <span className="example">What happened in #dev this week?</span> or{' '}
              <span className="example">Open tasks in @DEV</span>
            </p>
          </div>
        )}

        {displayedQuestion && (
          <div className="question-row">
            <span className="question-bubble">
              <MaskedText text={displayedQuestion} />
            </span>
          </div>
        )}

        {typing && <StepTrack waiting />}

        {errorInfo && !typing && (
          <>
            <ErrorBox code={errorInfo.code} message={errorInfo.message} />
            {errorSteps.length > 0 && (
              <section className="answer-section">
                <h4>Safety checks</h4>
                <StepTrack steps={errorSteps} variant="journey" />
              </section>
            )}
          </>
        )}

        {answerData && !typing && (
          <ChatAnswerView
            answerData={answerData}
            isAdmin={isAdmin}
            channels={effectiveChannels}
            projects={effectiveProjects}
            onPickTarget={handlePickTargetChip}
            onSessionLost={onSessionLost}
          />
        )}

        <form className="input-row" onSubmit={sendQuestion}>
          <div className="question-input-wrapper">
            <div
              className="question-highlight-layer"
              data-testid="question-highlight"
              aria-hidden="true"
            >
              {questionSegments.map((seg, idx) =>
                seg.color ? (
                  <span
                    key={`${idx}-${seg.text}`}
                    className={`channel-token channel-token-${seg.color} target-token target-token-${seg.color}`}
                    data-testid={`channel-token-${seg.color}`}
                    data-target-kind={seg.kind}
                    data-channel={seg.channel || undefined}
                    data-project={seg.project || undefined}
                    data-person={seg.person || undefined}
                    data-color={seg.color}
                  >
                    {seg.text}
                  </span>
                ) : (
                  <span key={`${idx}-${seg.text}`}>{seg.text}</span>
                ),
              )}
            </div>

            <input
              ref={questionInputRef}
              type="text"
              className={`text-input ${
                questionSegments.some((s) => s.color) ? 'has-channel-tokens' : ''
              }`}
              placeholder="Type your question… (e.g. #dev, @DEV or repo:payments)"
              value={question}
              onChange={handleQuestionChange}
              onKeyDown={handleQuestionKeyDown}
              autoComplete="off"
              spellCheck={false}
              aria-label="Your question"
            />

            <TargetPicker
              open={isPickerOpen}
              source={activeSource}
              sources={sources}
              trigger={activeSource?.trigger || ''}
              filteredItems={filteredTargets}
              highlightedIndex={safeHighlightedIndex}
              onSelect={handleSelectTarget}
            />
          </div>
          <Button type="submit" variant="primary" icon="send" className="btn-send" disabled={typing}>
            Send
          </Button>
        </form>

        <p className="channel-picker-hint" data-testid="channel-picker-hint">
          {TARGET_PICKER_HINT}
        </p>

        {hasUnknownTarget && (
          <p className="channel-picker-hint text-danger">
            A red name is not in your list (Jira project keys must be UPPERCASE, like @DEV). You can
            still send it, but unrecognized channels or projects get no access.
          </p>
        )}
      </Card>

      <HowItWorks />
    </div>
  );
}

export default Chat;
