import { useRef, useState } from 'react';
import { searchTab } from '../api';
import { BROWSE_TEXTS, SEARCH_TEXTS, searchQuery, searchResultKey } from '../browse';
import { formatLocalTime } from '../format';
import Icon from '../Icon';
import BrowseText from './BrowseText';

/** One search result as a button (plain text only: text nodes, no HTML, no link). */
export function SearchResultRow({ tab, result, onPick }) {
  let body;
  if (tab === 'slack' && result.type === 'channel') {
    body = (
      <>
        <span className="browse-author">#{result.channel}</span>
        <span className="browse-time">{SEARCH_TEXTS.channelResult}</span>
      </>
    );
  } else if (tab === 'slack') {
    body = (
      <>
        <span className="browse-meta">
          <span className="browse-author">#{result.channel}</span>
          <span className="browse-author">{result.author}</span>
          <span className="browse-time">{formatLocalTime(result.sent_at)}</span>
        </span>
        <span className="browse-body">
          <BrowseText text={result.text} />
        </span>
      </>
    );
  } else if (tab === 'jira') {
    body = (
      <>
        <span className="browse-item-key">{result.key}</span>
        <span className="browse-item-title">{result.title}</span>
        <span className="browse-item-status">{result.status || BROWSE_TEXTS.noStatus}</span>
      </>
    );
  } else if (result.type === 'file') {
    body = (
      <>
        <span className="browse-author">{result.repo}</span>
        <span className="browse-map-path">{result.path}</span>
      </>
    );
  } else {
    body = (
      <>
        <span className="browse-author">{result.repo}</span>
        <span className="browse-map-path">
          {result.path}
          {result.line_no ? `:${result.line_no}` : ''}
        </span>
        <span className="browse-body">
          <BrowseText text={result.text} />
        </span>
      </>
    );
  }
  return (
    <button type="button" className="tab-search-result" onClick={() => onPick?.(result)}>
      {body}
    </button>
  );
}

/**
 * The search box of a tab (S6-29): a box, Search (Enter too; no form, so nothing is ever submitted by the browser) and Clear, and the list of results under it.
 * The server decides what may be searched; the screen only shows its answer. `onPick(result)` goes to the result.
 */
export default function TabSearch({ tab, onPick, onSessionLost }) {
  const [value, setValue] = useState('');
  const [state, setState] = useState({ phase: 'idle', results: [], truncated: false });
  const requestRef = useRef(0);

  const clear = () => {
    requestRef.current += 1;
    setValue('');
    setState({ phase: 'idle', results: [], truncated: false });
  };

  const submit = async () => {
    const query = searchQuery(value);
    requestRef.current += 1;
    const id = requestRef.current;
    if (query === null) {
      setState({ phase: 'short', results: [], truncated: false });
      return;
    }
    setState({ phase: 'loading', results: [], truncated: false });
    try {
      const found = await searchTab(tab, query);
      if (requestRef.current === id) setState({ phase: 'done', ...found });
    } catch (err) {
      if (requestRef.current !== id) return;
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setState({ phase: err?.status === 429 ? 'limited' : 'error', results: [], truncated: false });
    }
  };

  const { phase, results, truncated } = state;
  return (
    <div className="tab-search" data-testid={`${tab}-search`}>
      <div className="tab-search-box" role="search">
        <Icon name="search" size={18} />
        <input
          type="text"
          className="tab-search-input"
          data-testid={`${tab}-search-input`}
          placeholder={SEARCH_TEXTS.placeholder}
          aria-label={SEARCH_TEXTS.search}
          value={value}
          maxLength={100}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
        />
        {phase !== 'idle' && (
          <button type="button" className="tab-search-icon-btn" data-testid={`${tab}-search-clear`} onClick={clear}>
            <Icon name="x" size={16} />
            <span className="sr-only">{SEARCH_TEXTS.clear}</span>
          </button>
        )}
        <button type="button" className="tab-search-go" data-testid={`${tab}-search-submit`} onClick={submit}>
          <Icon name="arrowRight" size={16} />
          <span className="sr-only">{SEARCH_TEXTS.search}</span>
        </button>
      </div>
      {phase === 'loading' && <p className="browse-note">{SEARCH_TEXTS.searching}</p>}
      {phase === 'short' && <p className="browse-note">{SEARCH_TEXTS.tooShort}</p>}
      {phase === 'limited' && (
        <p className="browse-note" role="alert">
          {SEARCH_TEXTS.tooMany}
        </p>
      )}
      {phase === 'error' && (
        <p className="browse-note" role="alert">
          {BROWSE_TEXTS.loadError}
        </p>
      )}
      {phase === 'done' && results.length === 0 && (
        <p className="browse-note" data-testid={`${tab}-search-empty`}>
          {SEARCH_TEXTS.noResults}
        </p>
      )}
      {phase === 'done' && results.length > 0 && (
        <ul className="browse-list tab-search-results" data-testid={`${tab}-search-results`}>
          {results.map((result) => (
            <li key={searchResultKey(tab, result)} className="browse-item">
              <SearchResultRow tab={tab} result={result} onPick={onPick} />
            </li>
          ))}
        </ul>
      )}
      {phase === 'done' && truncated && <p className="browse-note">{SEARCH_TEXTS.moreResults}</p>}
    </div>
  );
}
