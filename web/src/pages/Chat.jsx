import { useEffect, useRef, useState } from 'react';
import { askQuestion, getChannels } from '../api';
import Icon from '../Icon';
import Badge from '../components/Badge';
import Banner from '../components/Banner';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorBox from '../components/ErrorBox';
import StepTrack from '../components/StepTrack';
import { HowItWorks, MaskedText, SecurityChecklist } from '../SecurityExplain';
import { formatLocalTime } from '../format';
import {
  CHANNEL_PICKER_HINT,
  SECRET_ALARM_WARNING,
  applyChannelSelection,
  canSubmitQuestion,
  filterChannels,
  getActiveChannelQuery,
  getDisplayedQuestion,
  getSuspiciousWarning,
  normalizeChannelList,
  normalizeSecuritySummary,
  tokenizeQuestionChannels,
} from '../security';
import {
  ALARM_EXPLANATION,
  NO_ACCESS_EXPLANATION,
  REMOVED_LIST_NOTE,
  buildVerdict,
  removedMessagesOf,
  sourcesNote,
  suspiciousExplanation,
  wasAiCalled,
} from '../explain';

/** Renders an answer, security alerts, 7-step safety track, sources, and summary badges. */
export function ChatAnswerView({ answerData, isAdmin = false }) {
  if (!answerData) return null;

  const isNoAccess = answerData.status === 'no_access';
  const sources = Array.isArray(answerData.sources) ? answerData.sources : [];
  const security = normalizeSecuritySummary(answerData.security);
  const suspiciousWarning = getSuspiciousWarning(security);
  const removedMessages = removedMessagesOf(answerData);
  const aiCalled = wasAiCalled(answerData);
  const verdict = buildVerdict(answerData);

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
        >
          {removedMessages.length > 0 && (
            <>
              <ul className="removed-list" aria-label="Messages not sent to the AI">
                {removedMessages.map((m, idx) => (
                  <li key={m.key} className="removed-item" style={{ '--i': idx }}>
                    <Icon name="eyeOff" size={15} />
                    <span className="removed-author">{m.author}</span>
                    <span className="removed-where">
                      {m.source === 'jira' ? m.channel : `#${m.channel}`}
                    </span>
                    <span className="removed-time">{formatLocalTime(m.time)}</span>
                    <span className="removed-tag">Not sent to the AI</span>
                  </li>
                ))}
              </ul>
              <p className="removed-note">{REMOVED_LIST_NOTE}</p>
            </>
          )}
        </Banner>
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
      ) : (
        <div className="answer-bubble">
          <span className="answer-avatar" aria-hidden="true">
            <Icon name="sparkle" size={18} />
          </span>
          <div className="answer-text">
            <MaskedText text={answerData.answer} />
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
            {sources.map((s, idx) => (
              <li key={s.id} className="source-item" style={{ '--i': idx }}>
                <div className="source-meta">
                  <span className="source-channel">#{s.channel}</span>
                  <span className="strong">{s.author}</span>
                  <span className="muted">{formatLocalTime(s.time)}</span>
                </div>
                <div className="source-text">
                  <MaskedText text={s.text} />
                </div>
              </li>
            ))}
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

/** Main chat page: channel picker, question input, safety checks, answer, and how-it-works guide. */
export function Chat({ currentUser = null, onSessionLost }) {
  const [question, setQuestion] = useState('');
  const [sentQuestion, setSentQuestion] = useState('');
  const [typing, setTyping] = useState(false);
  const [answerData, setAnswerData] = useState(null);
  const [errorInfo, setErrorInfo] = useState(null);

  const [channels, setChannels] = useState([]);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const [pickerDismissed, setPickerDismissed] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const submittingRef = useRef(false);
  const questionInputRef = useRef(null);
  const cursorPosRef = useRef(0);

  const isAdmin = currentUser?.role === 'admin';

  // Fetch accessible channels once when the user is signed in
  useEffect(() => {
    if (!currentUser) return undefined;
    let cancelled = false;
    async function loadChannels() {
      try {
        const list = await getChannels();
        if (!cancelled) {
          setChannels(normalizeChannelList(list));
          setChannelsLoaded(true);
        }
      } catch {
        if (!cancelled) {
          setChannels([]);
          setChannelsLoaded(false);
        }
      }
    }
    loadChannels();
    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  const effectiveChannels = currentUser ? channels : [];
  const activeChannelQuery = getActiveChannelQuery(question, cursorPos);
  const filteredChannels =
    activeChannelQuery && channelsLoaded
      ? filterChannels(effectiveChannels, activeChannelQuery.query)
      : [];
  const isPickerOpen = Boolean(
    currentUser &&
      channelsLoaded &&
      activeChannelQuery &&
      !pickerDismissed &&
      filteredChannels.length > 0,
  );
  const safeHighlightedIndex =
    filteredChannels.length > 0
      ? Math.min(highlightedIndex, filteredChannels.length - 1)
      : 0;
  const questionSegments = tokenizeQuestionChannels(question, effectiveChannels);
  const hasUnknownChannel = questionSegments.some((s) => s.color === 'red');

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

  const handleSelectChannel = (channelName) => {
    const currentCursor = cursorPosRef.current || question.length;
    const active = getActiveChannelQuery(question, currentCursor);
    if (!active) return;
    const cleaned = channelName.trim().replace(/^#+/, '').toLowerCase();
    const nextValue = applyChannelSelection(question, cleaned, currentCursor);
    const nextCursor = active.start + cleaned.length + 2;
    cursorPosRef.current = nextCursor;
    setQuestion(nextValue);
    setCursorPos(nextCursor);
    setPickerDismissed(false);
    setHighlightedIndex(0);
    questionInputRef.current?.focus();
  };

  const handleQuestionKeyDown = (e) => {
    if (!isPickerOpen) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % filteredChannels.length);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex(
        (prev) => (prev - 1 + filteredChannels.length) % filteredChannels.length,
      );
      return;
    }

    if (e.key === 'Enter') {
      const selected = filteredChannels[safeHighlightedIndex];
      if (selected) {
        e.preventDefault();
        handleSelectChannel(selected);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setPickerDismissed(true);
    }
  };

  const sendQuestion = async (e) => {
    e.preventDefault();
    if (!canSubmitQuestion(question, typing || submittingRef.current)) return;

    submittingRef.current = true;
    const trimmed = question.trim();

    cursorPosRef.current = 0;
    setSentQuestion(trimmed);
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
        setSentQuestion('[REDACTED]');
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
  const displayedQuestion = getDisplayedQuestion(sentQuestion, security);

  return (
    <div className="chat-layout">
      <section className="chat-hero">
        <h1>Ask about your team&apos;s Slack</h1>
        <p className="page-lead">
          Answers come only from channels you can see. Secrets and personal data are hidden before
          the AI reads anything.
        </p>
      </section>

      <Card variant="large" className="chat-card">
        {!displayedQuestion && !typing && !errorInfo && !answerData && (
          <div className="chat-empty">
            <span className="chat-empty-icon" aria-hidden="true">
              <Icon name="chat" size={28} />
            </span>
            <p>
              Try <span className="example">What happened in #dev this week?</span>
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
          <ErrorBox code={errorInfo.code} message={errorInfo.message} />
        )}

        {answerData && !typing && <ChatAnswerView answerData={answerData} isAdmin={isAdmin} />}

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
                    className={`channel-token channel-token-${seg.color}`}
                    data-testid={`channel-token-${seg.color}`}
                    data-channel={seg.channel}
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
              placeholder="Type your question... (e.g. summarize #dev)"
              value={question}
              onChange={handleQuestionChange}
              onKeyDown={handleQuestionKeyDown}
              autoComplete="off"
              spellCheck={false}
              aria-label="Your question"
            />

            {isPickerOpen && (
              <ul
                className="channel-picker-dropdown"
                role="listbox"
                aria-label="Channels"
                data-testid="channel-picker"
              >
                {filteredChannels.map((ch, idx) => (
                  <li
                    key={ch}
                    role="option"
                    aria-selected={idx === safeHighlightedIndex}
                    className={`channel-picker-item ${
                      idx === safeHighlightedIndex ? 'active' : ''
                    }`}
                    data-testid={`channel-option-${ch}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectChannel(ch);
                    }}
                    onClick={() => handleSelectChannel(ch)}
                  >
                    {ch}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <Button type="submit" variant="primary" icon="send" className="btn-send" disabled={typing}>
            Send
          </Button>
        </form>

        <p className="channel-picker-hint" data-testid="channel-picker-hint">
          {CHANNEL_PICKER_HINT}
        </p>

        {hasUnknownChannel && (
          <p className="channel-picker-hint text-danger">
            A red channel name is not in your list. You can still send it, but the answer will be
            &quot;no access&quot;; whether the channel exists is not revealed on purpose.
          </p>
        )}
      </Card>

      <HowItWorks />
    </div>
  );
}

export default Chat;
