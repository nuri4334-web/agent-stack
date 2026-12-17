import { useEffect, useRef, useState } from 'react';
import { getGithubFile, proposeGithubEdit } from '../api';
import {
  BROWSE_TEXTS,
  GITHUB_FILE_TEXTS,
  blockTouchesRedacted,
  changedBlock,
  editRefusalText,
  numberedLines,
} from '../browse';
import Icon from '../Icon';
import ActionCard from './ActionCard';

/** Brings a line (from a search result) to the middle of the view; where the browser cannot scroll, nothing happens. */
function scrollToCenter(element) {
  if (element && typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'center' });
}

const MARK_MS = 4000;

/**
 * The lines of a file with their numbers: plain text only (text nodes, no HTML, no link, no image).
 * `focusLine` (1-based, from a search result) is scrolled into view; `marked` adds the highlight class to it.
 * A line number beyond the file matches no line: nothing is scrolled or marked.
 */
export function FileLines({ lines = [], focusLine = null, marked = false }) {
  return (
    <pre className="github-file-code mono" data-testid="github-file-lines">
      {numberedLines(lines).map((line) => (
        <span
          key={line.no}
          ref={line.no === focusLine ? scrollToCenter : undefined}
          className={`github-file-line${line.no === focusLine && marked ? ' github-file-line-focus' : ''}`}
          data-testid={`github-file-line-${line.no}`}
          data-focus={line.no === focusLine ? 'true' : undefined}
        >
          <span className="github-file-no" aria-hidden="true">
            {line.no}
          </span>
          <span className="github-file-text">{line.text}</span>
          {'\n'}
        </span>
      ))}
    </pre>
  );
}

/**
 * One file of a repository (S6-28): its stored, masked text with line numbers, and, for a person with write access,
 * a change that becomes a pull request through the approval card. The screen never talks to GitHub: it reads the file
 * from the server, proposes a change to the server and approves with the usual approve call (ActionCard).
 */
export default function GitHubFile({ repo, path, focusLine = null, onBack, onSessionLost }) {
  const [state, setState] = useState({ phase: 'loading', file: null });
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState('');
  const [proposed, setProposed] = useState(null);
  const [marked, setMarked] = useState(focusLine !== null); // the highlight of a search result line, for a few seconds
  const lostRef = useRef(onSessionLost);
  useEffect(() => {
    lostRef.current = onSessionLost;
  });

  useEffect(() => {
    let cancelled = false;
    getGithubFile(repo, path).then(
      (file) => {
        if (!cancelled) setState({ phase: 'ready', file });
      },
      (err) => {
        if (cancelled) return;
        if (err?.status === 401) {
          lostRef.current?.();
          return;
        }
        setState({ phase: err?.status === 404 ? 'notFound' : 'error', file: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [repo, path, tick]);

  useEffect(() => {
    if (focusLine === null) return undefined;
    const timer = setTimeout(() => setMarked(false), MARK_MS);
    return () => clearTimeout(timer);
  }, [focusLine]);

  const file = state.file;

  const reload = () => {
    setState({ phase: 'loading', file: null });
    setTick((value) => value + 1);
  };

  const startEdit = () => {
    setDraft(file.lines.join('\n'));
    setNote('');
    setProposed(null);
    setEditing(true);
  };

  const stopEdit = () => {
    setEditing(false);
    setNote('');
  };

  const propose = async () => {
    if (!file || sending) return;
    const block = changedBlock(file.lines, draft.split('\n'));
    if (block.error) {
      const texts = {
        same: GITHUB_FILE_TEXTS.noChange,
        empty: GITHUB_FILE_TEXTS.emptyFile,
        ambiguous: GITHUB_FILE_TEXTS.ambiguous,
      };
      setNote(texts[block.error] || GITHUB_FILE_TEXTS.ambiguous);
      return;
    }
    if (blockTouchesRedacted(block)) {
      setNote(GITHUB_FILE_TEXTS.redactedLines);
      return;
    }
    setSending(true);
    setNote('');
    setProposed(null);
    try {
      const answer = await proposeGithubEdit(repo, { path, old: block.old, new: block.new });
      if (answer.status === 'action_proposed' && answer.action) {
        setProposed(answer.action);
        setEditing(false);
      } else {
        setNote(BROWSE_TEXTS.loadError);
      }
    } catch (err) {
      if (err?.status === 401) lostRef.current?.();
      else if (err?.status === 429) setNote(GITHUB_FILE_TEXTS.tooMany);
      else if (err?.status === 422 && err?.code && err.code !== 'INVALID_REQUEST') setNote(editRefusalText(err.code));
      else if (err?.status === 404) setNote(BROWSE_TEXTS.notFound);
      else setNote(BROWSE_TEXTS.loadError);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="github-file" data-testid="github-file">
      <button type="button" className="link-button github-file-back" data-testid="github-file-back" onClick={onBack}>
        <Icon name="arrowLeft" size={16} />
        {GITHUB_FILE_TEXTS.back}
      </button>
      <h3 className="browse-title mono github-file-title" data-testid="github-file-path">
        <Icon name="file" size={18} />
        {path}
      </h3>
      {state.phase === 'loading' && <p className="browse-note">{BROWSE_TEXTS.loading}</p>}
      {state.phase === 'notFound' && <p className="browse-note">{BROWSE_TEXTS.notFound}</p>}
      {state.phase === 'error' && (
        <p className="browse-note" role="alert">
          {BROWSE_TEXTS.loadError}{' '}
          <button type="button" className="link-button" data-testid="github-file-retry" onClick={reload}>
            {BROWSE_TEXTS.retry}
          </button>
        </p>
      )}
      {state.phase === 'ready' && file && file.status === 'withheld' && (
        <p className="browse-note github-file-withheld" data-testid="github-file-withheld">
          <Icon name="lock" size={16} />
          {GITHUB_FILE_TEXTS.withheld}
        </p>
      )}
      {state.phase === 'ready' && file && file.status === 'skipped' && (
        <p className="browse-note" data-testid="github-file-skipped">
          {file.edit_note || BROWSE_TEXTS.notFound}
        </p>
      )}
      {state.phase === 'ready' && file && file.status === 'ok' && (
        <>
          {!editing && (
            <div className="github-file-bar">
              {file.can_edit ? (
                <button type="button" className="btn-ghost btn-sm" data-testid="github-file-edit" onClick={startEdit}>
                  <Icon name="edit" size={16} />
                  {GITHUB_FILE_TEXTS.edit}
                </button>
              ) : (
                file.edit_note && (
                  <p className="browse-note" data-testid="github-file-edit-note">
                    {file.edit_note}
                  </p>
                )
              )}
            </div>
          )}
          {editing ? (
            <div className="github-file-editor-wrap" data-testid="github-file-editor-wrap">
              <textarea
                className="browse-input github-file-editor mono"
                data-testid="github-file-editor"
                aria-label={GITHUB_FILE_TEXTS.editorLabel}
                value={draft}
                spellCheck={false}
                wrap="off"
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="browse-compose">
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  data-testid="github-file-propose"
                  disabled={sending}
                  onClick={propose}
                >
                  {sending ? GITHUB_FILE_TEXTS.working : GITHUB_FILE_TEXTS.propose}
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  data-testid="github-file-cancel-edit"
                  disabled={sending}
                  onClick={stopEdit}
                >
                  {GITHUB_FILE_TEXTS.cancelEdit}
                </button>
              </div>
            </div>
          ) : (
            <FileLines lines={file.lines} focusLine={focusLine} marked={marked} />
          )}
          {note && (
            <p className="browse-note" role="alert" data-testid="github-file-note">
              {note}
            </p>
          )}
          {proposed && (
            <div data-testid="github-file-action">
              <ActionCard action={proposed} variant="chat" onSessionLost={onSessionLost} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
