import { useEffect, useRef, useState } from 'react';
import { approveAction, askQuestion, getJiraTransitions, refreshBrowse } from '../api';
import { BROWSE_TEXTS, jiraCommentCommand, jiraTransitionCommand } from '../browse';
import ActionCard from './ActionCard';

function isApproved(result) {
  return result?.status === 'done' || result?.action?.status === 'done';
}

/**
 * Status change and comment of one opened Jira task (S6-10, v7 F3). It only builds the `/api/ask` command text
 * (`move DEV-11 to In Progress`, `comment on DEV-11: ...`), so every write goes through the same gate, the approval
 * card and the server's checks. Plain text only; nothing here talks to Jira.
 */
export default function JiraItemActions({ item, projectKey, onSessionLost, onDone }) {
  const issueKey = item?.key || '';
  const [names, setNames] = useState([]);
  const [statusError, setStatusError] = useState(false);
  const [status, setStatus] = useState('');
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [proposed, setProposed] = useState(null);
  const [note, setNote] = useState('');
  const lostRef = useRef(onSessionLost);
  useEffect(() => {
    lostRef.current = onSessionLost;
  });

  useEffect(() => {
    if (!issueKey) return undefined;
    let cancelled = false;
    getJiraTransitions(issueKey).then(
      (list) => {
        if (cancelled) return;
        setNames(list.map((entry) => entry.name));
        setStatusError(false);
      },
      (err) => {
        if (cancelled) return;
        if (err?.status === 401) {
          lostRef.current?.();
          return;
        }
        setStatusError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [issueKey]);

  const send = async (command, afterProposed) => {
    if (!command || sending) return;
    setSending(true);
    setNote('');
    setProposed(null);
    try {
      const response = await askQuestion(command);
      if (response?.status === 'action_proposed' && response.action && typeof response.action === 'object') {
        setProposed(response.action);
        afterProposed?.();
      } else {
        setNote(typeof response?.answer === 'string' ? response.answer : '');
      }
    } catch (err) {
      if (err?.status === 401) onSessionLost?.();
      else setNote(err?.message || BROWSE_TEXTS.loadError);
    } finally {
      setSending(false);
    }
  };

  const statusCommand = jiraTransitionCommand(issueKey, status);
  const commentCommand = jiraCommentCommand(issueKey, comment);

  const approve = async (action) => {
    const result = await approveAction(action.id);
    if (isApproved(result)) {
      try {
        await refreshBrowse('jira', projectKey);
      } catch {
        // A limit (429) or an error is ignored: the list is reloaded anyway.
      }
      onDone?.();
    }
    return result;
  };

  return (
    <div className="browse-actions" data-testid={`jira-item-actions-${issueKey}`}>
      <div className="browse-compose">
        {statusError ? (
          <p className="browse-note" role="alert" data-testid="jira-status-error">
            {BROWSE_TEXTS.statusesError}
          </p>
        ) : (
          <>
            <select
              className="browse-select-inline"
              aria-label={BROWSE_TEXTS.changeStatus}
              data-testid={`jira-status-select-${issueKey}`}
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">{BROWSE_TEXTS.changeStatus}</option>
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-ghost btn-sm"
              data-testid="jira-status-submit"
              disabled={!statusCommand || sending}
              onClick={() => send(statusCommand, () => setStatus(''))}
            >
              {BROWSE_TEXTS.changeStatus}
            </button>
          </>
        )}
      </div>
      <div className="browse-compose">
        <textarea
          className="browse-input"
          data-testid="jira-comment-input"
          aria-label={BROWSE_TEXTS.commentPlaceholder}
          placeholder={BROWSE_TEXTS.commentPlaceholder}
          value={comment}
          maxLength={1000}
          onChange={(event) => setComment(event.target.value)}
        />
        <button
          type="button"
          className="btn-ghost btn-sm"
          data-testid="jira-comment-submit"
          disabled={!commentCommand || sending}
          onClick={() => send(commentCommand, () => setComment(''))}
        >
          {BROWSE_TEXTS.addComment}
        </button>
      </div>
      {note && (
        <p className="browse-note" data-testid="jira-item-note">
          {note}
        </p>
      )}
      {proposed && (
        <div data-testid="jira-item-action">
          <ActionCard action={proposed} variant="chat" onApprove={approve} onSessionLost={onSessionLost} />
        </div>
      )}
    </div>
  );
}
