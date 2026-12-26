import { useCallback, useEffect, useRef, useState } from 'react';
import { dismissAssistantNotification, getAssistantFeed, approveAction, cancelAction } from '../api';
import {
  FEED_REFRESH_MS,
  badgeText,
  feedCount,
  keepOrder,
  notificationText,
  notificationTextIsLong,
  withKeptCards,
} from '../assistant';
import Icon from '../Icon';
import { onActionApproved } from '../actionEvents';
import { ActionCard } from './ActionCard';
import {
  ASSISTANT_DISMISS_ERROR,
  ASSISTANT_EMPTY_TEXT,
  ASSISTANT_LOAD_ERROR,
  LOADING_TEXT,
  TRY_AGAIN_LABEL,
} from '../uiTexts';

export { ASSISTANT_DISMISS_ERROR, ASSISTANT_EMPTY_TEXT, ASSISTANT_LOAD_ERROR };

const EMPTY_FEED = { notifications: [], suggestions: [] };

/** The robot (SVG of the design: forest body, lime antenna). Decorative: the button has the label. */
export function RobotIcon({ size = 40 }) {
  return (
    <svg
      className="assistant-robot-svg"
      viewBox="0 0 130 150"
      width={size}
      height={(size * 150) / 130}
      aria-hidden="true"
      focusable="false"
    >
      <line x1="65" y1="10" x2="65" y2="28" stroke="currentColor" strokeWidth="5" />
      <circle className="assistant-ant" cx="65" cy="9" r="8" />
      <rect x="18" y="28" width="94" height="68" rx="24" fill="currentColor" />
      <rect x="30" y="40" width="70" height="44" rx="16" className="assistant-robot-face" />
      <g className="assistant-eye">
        <circle cx="52" cy="62" r="7.5" fill="currentColor" />
        <circle cx="78" cy="62" r="7.5" fill="currentColor" />
      </g>
      <path d="M56 73 Q65 79 74 73" stroke="currentColor" strokeWidth="3.5" fill="none" strokeLinecap="round" />
      <rect x="34" y="100" width="62" height="42" rx="15" className="assistant-robot-body" />
      <circle cx="65" cy="121" r="7.5" className="assistant-ant" />
    </svg>
  );
}

/**
 * The assistant robot in the lower right corner (S6-05): a count badge, and a panel with the notifications
 * ("You have a new task: DEV-11") and the suggestions (ActionCard, variant "assistant").
 *
 * Every text from the server is rendered as plain text (no HTML, no auto-link). Nothing is stored in the browser.
 */
export default function Assistant({ currentUser, onAskQuestion, onSessionLost, bell = null }) {
  // With `bell` (S6-30) the top-bar bell opens the same panel and shows the same count; the floating robot stays.
  const [innerOpen, setInnerOpen] = useState(false);
  const open = bell ? bell.open : innerOpen;
  const setOpen = bell ? bell.setOpen : setInnerOpen;
  const [feed, setFeed] = useState(EMPTY_FEED);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  // Suggestions decided while the panel is open stay on screen (with their result) until it closes.
  const [kept, setKept] = useState({});
  // Notifications whose message is shown in full ("Show less" is offered).
  const [expanded, setExpanded] = useState({});
  const sessionLostRef = useRef(onSessionLost);
  const mountedRef = useRef(true);

  useEffect(() => {
    sessionLostRef.current = onSessionLost;
  }, [onSessionLost]);

  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  // S7-03: one feed request at a time; a change made meanwhile (approval, dismiss) asks for one more afterwards.
  const loadingRef = useRef(false);
  const againRef = useRef(false);

  const readFeed = useCallback(async () => {
    try {
      const next = await getAssistantFeed();
      if (!mountedRef.current) return;
      setFeed((current) =>
        openRef.current ? { ...next, suggestions: keepOrder(current.suggestions, next.suggestions) } : next,
      );
      setLoadError('');
      setLoaded(true);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err?.status === 401) {
        sessionLostRef.current?.();
        return;
      }
      setLoadError(ASSISTANT_LOAD_ERROR);
      setLoaded(true);
    }
  }, []);

  const refresh = useCallback(
    async ({ afterChange = false } = {}) => {
      if (loadingRef.current) {
        if (afterChange) againRef.current = true;
        return;
      }
      loadingRef.current = true;
      try {
        do {
          againRef.current = false;
          await readFeed();
        } while (againRef.current && mountedRef.current);
      } finally {
        loadingRef.current = false;
      }
    },
    [readFeed],
  );

  useEffect(() => onActionApproved(() => refresh({ afterChange: true })), [refresh]);

  const username = currentUser?.username || '';
  useEffect(() => {
    mountedRef.current = true;
    let timer = null;
    const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
    const tick = () => {
      if (visible()) refresh();
    };
    queueMicrotask(refresh); // the first read, right after mount
    timer = setInterval(tick, FEED_REFRESH_MS);
    const onVisibility = () => {
      if (visible()) refresh();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh, username]);

  const closePanel = useCallback(() => {
    setOpen(false);
    setKept({});
    setExpanded({});
  }, [setOpen]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') closePanel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, closePanel]);

  const handleNotificationClick = (notification) => {
    closePanel();
    if (typeof notification?.question === 'string' && notification.question) {
      onAskQuestion?.(notification.question);
    }
  };

  const handleDismiss = async (notification) => {
    try {
      await dismissAssistantNotification(notification.id);
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      if (err?.status !== 404) {
        setLoadError(ASSISTANT_DISMISS_ERROR);
        return;
      }
    }
    setFeed((current) => ({
      ...current,
      notifications: current.notifications.filter((n) => n.id !== notification.id),
    }));
    refresh({ afterChange: true });
  };

  // S7-03: a card is kept (at its place) from the click on, so a feed read while it works cannot remove it.
  const keep = (action) => {
    const index = shownSuggestions.findIndex((s) => s.id === action.id);
    setKept((current) => ({ ...current, [action.id]: { action, index: Math.max(index, 0) } }));
  };

  const handleApprove = async (action) => {
    keep(action);
    return approveAction(action.id); // a success is announced there and reads the feed again
  };

  const handleCancel = async (action, reason) => {
    keep(action);
    await cancelAction(action.id, reason);
    refresh({ afterChange: true });
  };

  const notifications = Array.isArray(feed.notifications) ? feed.notifications : [];
  const suggestions = Array.isArray(feed.suggestions) ? feed.suggestions : [];
  const shownSuggestions = withKeptCards(suggestions, kept);
  const count = feedCount(feed);
  const badge = badgeText(count);
  const empty = notifications.length === 0 && shownSuggestions.length === 0;
  const bellRef = useRef(bell);
  useEffect(() => {
    bellRef.current = bell;
  });
  useEffect(() => {
    bellRef.current?.setCount(count);
  }, [count]);
  useEffect(
    () => () => {
      bellRef.current?.setCount(0);
      bellRef.current?.setOpen(false);
    },
    [],
  );

  return (
    <div className={bell ? 'assistant assistant-bell' : 'assistant'} data-testid="assistant">
      {open && (
        <section
          className="assistant-panel"
          data-testid="assistant-panel"
          role="dialog"
          aria-label="Assistant"
        >
          <header className="assistant-panel-head">
            <h2 className="assistant-panel-title">Assistant</h2>
            <button
              type="button"
              className="assistant-panel-close"
              aria-label="Close the assistant"
              onClick={closePanel}
            >
              <Icon name="x" size={18} />
            </button>
          </header>

          {!loaded && !loadError && (
            <p className="assistant-empty" data-testid="assistant-loading">
              {LOADING_TEXT}
            </p>
          )}

          {loadError && (
            <div className="assistant-error" role="alert" data-testid="assistant-error">
              <p className="assistant-error-text">{loadError}</p>
              <button
                type="button"
                className="btn-ghost btn-sm assistant-retry"
                data-testid="assistant-retry"
                onClick={() => {
                  setLoadError('');
                  refresh();
                }}
              >
                {TRY_AGAIN_LABEL}
              </button>
            </div>
          )}

          {notifications.length > 0 && (
            <ul className="assistant-list">
              {notifications.map((notification) => (
                <li
                  key={notification.id}
                  className="assistant-item"
                  data-testid={`assistant-notification-${notification.id}`}
                >
                  <button
                    type="button"
                    className="assistant-item-main"
                    onClick={() => handleNotificationClick(notification)}
                  >
                    <span className="assistant-item-source" aria-hidden="true">
                      {notification.source === 'jira' ? 'J' : 'S'}
                    </span>
                    <span className="assistant-item-label">{String(notification.label ?? '')}</span>
                  </button>
                  {notificationText(notification) && (
                    <div className="assistant-item-body">
                      <p
                        className={`assistant-item-text${expanded[notification.id] ? ' is-open' : ''}`}
                        data-testid={`assistant-notification-text-${notification.id}`}
                      >
                        {notificationText(notification)}
                      </p>
                      {notificationTextIsLong(notificationText(notification)) && (
                        <button
                          type="button"
                          className="assistant-item-more"
                          data-testid={`assistant-notification-more-${notification.id}`}
                          aria-expanded={Boolean(expanded[notification.id])}
                          onClick={() =>
                            setExpanded((current) => ({ ...current, [notification.id]: !current[notification.id] }))
                          }
                        >
                          {expanded[notification.id] ? 'Show less' : 'Show more'}
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    className="assistant-item-dismiss"
                    data-testid={`assistant-dismiss-${notification.id}`}
                    aria-label="Dismiss"
                    onClick={() => handleDismiss(notification)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}

          {shownSuggestions.length > 0 && (
            <div className="assistant-suggestions">
              {shownSuggestions.map((action) => (
                <ActionCard
                  key={action.id}
                  action={action}
                  variant="assistant"
                  onApprove={handleApprove}
                  onCancel={(reason) => handleCancel(action, reason)}
                  onSessionLost={onSessionLost}
                />
              ))}
            </div>
          )}

          {loaded && !loadError && empty && (
            <p className="assistant-empty" data-testid="assistant-empty">
              {ASSISTANT_EMPTY_TEXT}
            </p>
          )}

          <p className="assistant-lock">
            <Icon name="lock" size={14} /> Nothing is done until you approve it.
          </p>
        </section>
      )}

      <button
        type="button"
        className="assistant-robot"
        data-testid="assistant-robot"
        aria-label="Assistant"
        aria-expanded={open}
        onClick={() => (open ? closePanel() : setOpen(true))}
      >
        <RobotIcon size={34} />
        {badge && (
          <span className="assistant-badge" data-testid="assistant-badge" aria-label={`${count} new`}>
            {badge}
          </span>
        )}
      </button>
    </div>
  );
}
