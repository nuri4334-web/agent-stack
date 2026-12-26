import { useCallback, useEffect, useRef, useState } from 'react';
import { approveAction, askQuestion, getChannels, getSlackMessages, refreshBrowse } from '../api';
import ActionCard from '../components/ActionCard';
import BrowseText from '../components/BrowseText';
import Card from '../components/Card';
import Mascot from '../components/Mascot';
import PageShell from '../components/PageShell';
import TabSearch from '../components/TabSearch';
import { BROWSE_TEXTS, slackPostCommand } from '../browse';
import { formatLocalTime } from '../format';
import Icon from '../Icon';
import { SLACK_TEXTS } from '../redesignTexts';
import { InitialAvatar, ProviderIcon, SideMenuGroup } from '../ui';
import { useQuietReload } from '../useQuietReload';

const MESSAGE_MAX = 1000; // the same limit as the server (and the text box)

/** Messages of a channel, newest first (plain text; a link only in a message found clean). */
export function SlackMessageList({ messages = [] }) {
  return (
    <ul className="browse-list browse-messages slack-messages">
      {messages.map((message) => (
        <li key={message.ts} className="browse-message slack-message" data-testid={`slack-message-${message.ts}`}>
          <InitialAvatar name={message.author} />
          <div className="slack-message-main">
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
          </div>
        </li>
      ))}
    </ul>
  );
}

function isApproved(result) {
  return result?.status === 'done' || result?.action?.status === 'done';
}

function SlackTabInner({ target, onSelectTarget, onSessionLost, onAskQuestion }) {
  const [channels, setChannels] = useState(null);
  const [channelsError, setChannelsError] = useState(false);
  const [view, setView] = useState({ phase: target ? 'loading' : 'idle', messages: [], nextBefore: null });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [proposed, setProposed] = useState(null);
  const [note, setNote] = useState('');
  const [askDraft, setAskDraft] = useState('');
  const [asideSignal, setAsideSignal] = useState(0);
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

  // S7-03: after an approved post the channel is read again until the message is there.
  const [reloadQuietly, stopReload] = useQuietReload({
    view,
    setView,
    field: 'messages',
    load: () => getSlackMessages(target),
    keyOf: (message) => message.ts,
    timeOf: (message) => message.ts,
    onError: (err) => {
      if (err?.status === 404) setView({ phase: 'notFound', messages: [], nextBefore: null });
      return err?.status === 404 || lostSession(err);
    },
  });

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

  // A reload by the person (retry, refresh): show "Loading…" first.
  const reload = () => {
    stopReload();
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
        setAsideSignal((n) => n + 1);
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
      if (view.phase === 'ready') reloadQuietly();
      else reload();
    }
    return result;
  };

  const channelList = Array.isArray(channels) ? channels : [];

  const ask = (text) => {
    const body = typeof text === 'string' ? text.trim() : '';
    if (!target || !body) return;
    onAskQuestion?.(`#${target} ${body}`);
  };

  const sidebar = (
    <>
      <h2 className="side-heading shell-title">
        <ProviderIcon provider="slack" size={26} />
        Slack
      </h2>
      <TabSearch tab="slack" onPick={(result) => onSelectTarget?.(result.channel)} onSessionLost={onSessionLost} />
      <SideMenuGroup
        title={SLACK_TEXTS.channelsTitle}
        ariaLabel={SLACK_TEXTS.channelsLabel}
        className="browse-targets"
        items={channelList.map((channel) => ({
          id: channel.name,
          label: channel.name,
          leading: <Icon name="hash" size={18} />,
          active: channel.name === target,
          onSelect: () => onSelectTarget?.(channel.name),
          attrs: { 'data-testid': `slack-channel-${channel.name}` },
        }))}
      />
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
    </>
  );

  const aside = (
    <>
      <div className="aside-head">
        <Mascot pose="shield" size={56} />
        <div>
          <h2 className="aside-title">{SLACK_TEXTS.assistantLabel}</h2>
          <p className="aside-sub">{proposed ? SLACK_TEXTS.pendingTitle : SLACK_TEXTS.pendingNone}</p>
        </div>
      </div>
      {proposed && (
        <div data-testid="slack-action" className="aside-action">
          <ActionCard action={proposed} variant="chat" onApprove={approve} onSessionLost={onSessionLost} />
        </div>
      )}
      {target && (
        <section className="aside-card" aria-label={SLACK_TEXTS.askTitle}>
          <h3 className="aside-card-title">{SLACK_TEXTS.askTitle}</h3>
          <p className="aside-card-note">{SLACK_TEXTS.askHint}</p>
          <ul className="ask-list">
            {SLACK_TEXTS.askSuggestions.map((text) => (
              <li key={text}>
                <button type="button" className="ask-suggestion" data-testid="slack-ask-suggestion" onClick={() => ask(text)}>
                  <Icon name="chat" size={18} />
                  <span>{text}</span>
                  <Icon name="arrowRight" size={16} />
                </button>
              </li>
            ))}
          </ul>
          <div className="ask-box">
            <input
              type="text"
              className="ask-input"
              data-testid="slack-ask-input"
              placeholder={SLACK_TEXTS.askPlaceholder}
              aria-label={SLACK_TEXTS.askPlaceholder}
              value={askDraft}
              maxLength={300}
              onChange={(event) => setAskDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  ask(askDraft);
                }
              }}
            />
            <button
              type="button"
              className="ask-go"
              data-testid="slack-ask-go"
              disabled={askDraft.trim() === ''}
              onClick={() => ask(askDraft)}
            >
              <Icon name="arrowRight" size={16} />
              <span className="sr-only">{SLACK_TEXTS.askButton}</span>
            </button>
          </div>
        </section>
      )}
    </>
  );

  return (
    <div data-testid="slack-tab">
      <PageShell
        sidebar={sidebar}
        aside={aside}
        sidebarLabel={SLACK_TEXTS.channelsLabel}
        asideLabel={SLACK_TEXTS.assistantLabel}
        asideSignal={asideSignal}
        className="browse-shell"
      >
        <Card className="browse-main slack-main">
          {!target ? (
            <div className="browse-empty">
              <Mascot pose="wave" size={120} />
              <h2 className="browse-title">{SLACK_TEXTS.pickTitle}</h2>
              <p className="browse-note">{BROWSE_TEXTS.chooseChannel}</p>
            </div>
          ) : (
            <>
              <div className="browse-head">
                <h2 className="browse-title">
                  <span className="browse-hash" aria-hidden="true">#</span>
                  {target}
                </h2>
                <button type="button" className="btn-ghost btn-sm" data-testid="slack-refresh" onClick={() => reload()}>
                  <Icon name="refresh" size={16} />
                  {SLACK_TEXTS.refresh}
                </button>
              </div>
              {view.phase === 'loading' && <p className="browse-note">{BROWSE_TEXTS.loading}</p>}
              {view.phase === 'notFound' && <p className="browse-note">{BROWSE_TEXTS.notFound}</p>}
              {view.phase === 'error' && (
                <p className="browse-note" role="alert">
                  {BROWSE_TEXTS.loadError}{' '}
                  <button type="button" className="link-button" data-testid="slack-retry" onClick={() => reload()}>
                    {BROWSE_TEXTS.retry}
                  </button>
                </p>
              )}
              {view.nextBefore && (
                <button
                  type="button"
                  className="load-older-bar"
                  data-testid="slack-load-older"
                  disabled={loadingOlder}
                  onClick={loadOlder}
                >
                  <Icon name="arrowUp" size={16} />
                  {BROWSE_TEXTS.loadOlder}
                </button>
              )}
              {view.phase === 'ready' && view.messages.length === 0 && (
                <p className="browse-note">{BROWSE_TEXTS.slackEmpty}</p>
              )}
              {view.messages.length > 0 && <SlackMessageList messages={view.messages} />}

              {view.phase !== 'notFound' && (
                <div className="slack-compose">
                  <textarea
                    className="slack-compose-input"
                    data-testid="slack-compose-input"
                    placeholder={BROWSE_TEXTS.composePlaceholder}
                    aria-label={BROWSE_TEXTS.composePlaceholder}
                    value={draft}
                    maxLength={MESSAGE_MAX}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <div className="slack-compose-bar">
                    <span className="slack-compose-count" aria-live="off">
                      {draft.length} / {MESSAGE_MAX}
                    </span>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      data-testid="slack-compose-send"
                      disabled={draft.trim() === '' || sending}
                      onClick={send}
                    >
                      <Icon name="send" size={16} />
                      {BROWSE_TEXTS.send}
                    </button>
                  </div>
                </div>
              )}
              <p className="browse-note slack-compose-hint">{SLACK_TEXTS.composeHint}</p>
              {note && (
                <p className="browse-note" data-testid="slack-compose-note">
                  {note}
                </p>
              )}
            </>
          )}
        </Card>
      </PageShell>
    </div>
  );
}

/** The tab of one channel: a new channel starts from a clean state (the key). */
export default function SlackTab({ target = null, onSelectTarget, onSessionLost, onAskQuestion }) {
  return (
    <SlackTabInner
      key={target || ''}
      target={target}
      onSelectTarget={onSelectTarget}
      onSessionLost={onSessionLost}
      onAskQuestion={onAskQuestion}
    />
  );
}
