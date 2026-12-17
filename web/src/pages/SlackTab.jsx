import { useCallback, useEffect, useRef, useState } from 'react';
import { approveAction, askQuestion, getChannels, getSlackMessages, refreshBrowse } from '../api';
import ActionCard from '../components/ActionCard';
import BrowseText from '../components/BrowseText';
import Card from '../components/Card';
import TabSearch from '../components/TabSearch';
import { BROWSE_TEXTS, slackPostCommand } from '../browse';
import { formatLocalTime } from '../format';

/** Messages of a channel, newest first (plain text; a link only in a message found clean). */
export function SlackMessageList({ messages = [] }) {
  return (
    <ul className="browse-list browse-messages">
      {messages.map((message) => (
        <li key={message.ts} className="browse-message" data-testid={`slack-message-${message.ts}`}>
          <div className="browse-meta">
            <span className="browse-author">{message.author}</span>
            <span className="browse-time">{formatLocalTime(message.sent_at)}</span>
            {message.suspicious === true && (
              <span className="browse-badge" data-testid="suspicious-badge">
                {BROWSE_TEXTS.suspicious}
              </span>
            )}
          </div>
          <div className="browse-body">
            <BrowseText text={message.text} allowLinks={message.suspicious === false} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function isApproved(result) {
  return result?.status === 'done' || result?.action?.status === 'done';
}

function SlackTabInner({ target, onSelectTarget, onSessionLost }) {
  const [channels, setChannels] = useState(null);
  const [channelsError, setChannelsError] = useState(false);
  const [view, setView] = useState({ phase: target ? 'loading' : 'idle', messages: [], nextBefore: null });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [proposed, setProposed] = useState(null);
  const [note, setNote] = useState('');
  const requestRef = useRef(0);

  const lostSession = useCallback(
    (err) => {
      if (err?.status === 401) {
        onSessionLost?.();
        return true;
      }
      return false;
    },
    [onSessionLost],
  );

  const [listTick, setListTick] = useState(0);
  const [pageTick, setPageTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getChannels().then(
      (list) => {
        if (!cancelled) setChannels(list);
      },
      (err) => {
        if (!cancelled && !lostSession(err)) setChannelsError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [listTick, lostSession]);

  const retryList = () => {
    setChannelsError(false);
    setListTick((tick) => tick + 1);
  };

  useEffect(() => {
    if (!target) return undefined;
    let cancelled = false;
    getSlackMessages(target).then(
      (page) => {
        if (cancelled) return;
        requestRef.current += 1;
        setView({ phase: 'ready', messages: page.messages, nextBefore: page.next_before });
      },
      (err) => {
        if (cancelled || lostSession(err)) return;
        requestRef.current += 1;
        setView({ phase: err?.status === 404 ? 'notFound' : 'error', messages: [], nextBefore: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target, pageTick, lostSession]);

  // A reload by the person (retry, or after an approved action): show "Loading…" first.
  const reload = () => {
    setView({ phase: 'loading', messages: [], nextBefore: null });
    setPageTick((tick) => tick + 1);
  };

  const loadOlder = async () => {
    if (!target || !view.nextBefore || loadingOlder) return;
    const id = requestRef.current;
    setLoadingOlder(true);
    try {
      const page = await getSlackMessages(target, { before: view.nextBefore });
      if (requestRef.current !== id) return;
      setView((current) => ({
        phase: 'ready',
        messages: [...current.messages, ...page.messages],
        nextBefore: page.next_before,
      }));
    } catch (err) {
      if (!lostSession(err)) setView((current) => ({ ...current, phase: 'error' }));
    } finally {
      setLoadingOlder(false);
    }
  };

  const send = async () => {
    const command = slackPostCommand(target, draft);
    if (!command || sending) return;
    setSending(true);
    setNote('');
    setProposed(null);
    try {
      const response = await askQuestion(command);
      if (response?.status === 'action_proposed' && response.action && typeof response.action === 'object') {
        setProposed(response.action);
        setDraft('');
      } else {
        setNote(typeof response?.answer === 'string' ? response.answer : '');
      }
    } catch (err) {
      if (!lostSession(err)) setNote(err?.message || BROWSE_TEXTS.loadError);
    } finally {
      setSending(false);
    }
  };

  const approve = async (action) => {
    const result = await approveAction(action.id);
    if (isApproved(result)) {
      try {
        await refreshBrowse('slack', target);
      } catch {
        // A limit (429) or an error is ignored: the list is reloaded anyway.
      }
      reload();
    }
    return result;
  };

  const channelList = Array.isArray(channels) ? channels : [];

  return (
    <div className="browse-page" data-testid="slack-tab">
      <aside className="browse-side">
        <h2 className="browse-title">Slack</h2>
        <ul className="browse-targets">
          {channelList.map((channel) => (
            <li key={channel.name}>
              <button
                type="button"
                className={`browse-target ${channel.name === target ? 'browse-target-active' : ''}`}
                aria-current={channel.name === target ? 'true' : undefined}
                data-testid={`slack-channel-${channel.name}`}
                onClick={() => onSelectTarget?.(channel.name)}
              >
                #{channel.name}
              </button>
            </li>
          ))}
        </ul>
        <select
          className="browse-select"
          aria-label="Channel"
          data-testid="slack-channel-select"
          value={target || ''}
          onChange={(event) => event.target.value && onSelectTarget?.(event.target.value)}
        >
          <option value="">{BROWSE_TEXTS.chooseChannel}</option>
          {channelList.map((channel) => (
            <option key={channel.name} value={channel.name}>
              #{channel.name}
            </option>
          ))}
        </select>
        {channels !== null && channelList.length === 0 && <p className="browse-note">{BROWSE_TEXTS.noChannels}</p>}
        {channelsError && (
          <p className="browse-note" role="alert">
            {BROWSE_TEXTS.loadError}{' '}
            <button type="button" className="link-button" onClick={retryList}>
              {BROWSE_TEXTS.retry}
            </button>
          </p>
        )}
      </aside>

      <Card className="browse-main">
        <TabSearch tab="slack" onPick={(result) => onSelectTarget?.(result.channel)} onSessionLost={onSessionLost} />
        {!target ? (
          <p className="browse-note">{BROWSE_TEXTS.chooseChannel}</p>
        ) : (
          <>
            <h2 className="browse-title">#{target}</h2>
            {view.phase === 'loading' && <p className="browse-note">{BROWSE_TEXTS.loading}</p>}
            {view.phase === 'notFound' && <p className="browse-note">{BROWSE_TEXTS.notFound}</p>}
            {view.phase === 'error' && (
              <p className="browse-note" role="alert">
                {BROWSE_TEXTS.loadError}{' '}
                <button
                  type="button"
                  className="link-button"
                  data-testid="slack-retry"
                  onClick={() => reload()}
                >
                  {BROWSE_TEXTS.retry}
                </button>
              </p>
            )}
            {view.phase === 'ready' && view.messages.length === 0 && (
              <p className="browse-note">{BROWSE_TEXTS.slackEmpty}</p>
            )}
            {view.messages.length > 0 && <SlackMessageList messages={view.messages} />}
            {view.nextBefore && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                data-testid="slack-load-older"
                disabled={loadingOlder}
                onClick={loadOlder}
              >
                {BROWSE_TEXTS.loadOlder}
              </button>
            )}

            {view.phase !== 'notFound' && (
              <div className="browse-compose">
                <textarea
                  className="browse-input"
                  data-testid="slack-compose-input"
                  placeholder={BROWSE_TEXTS.composePlaceholder}
                  aria-label={BROWSE_TEXTS.composePlaceholder}
                  value={draft}
                  maxLength={1000}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="slack-compose-send"
                  disabled={draft.trim() === '' || sending}
                  onClick={send}
                >
                  {BROWSE_TEXTS.send}
                </button>
              </div>
            )}
            {note && (
              <p className="browse-note" data-testid="slack-compose-note">
                {note}
              </p>
            )}
            {proposed && (
              <div data-testid="slack-action">
                <ActionCard
                  action={proposed}
                  variant="chat"
                  onApprove={approve}
                  onSessionLost={onSessionLost}
                />
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

/** The tab of one channel: a new channel starts from a clean state (the key). */
export default function SlackTab({ target = null, onSelectTarget, onSessionLost }) {
  return (
    <SlackTabInner key={target || ''} target={target} onSelectTarget={onSelectTarget} onSessionLost={onSessionLost} />
  );
}
