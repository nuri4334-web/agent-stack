import { textSegments } from '../browse';

/**
 * Plain text of a Slack message or Jira task (S6-09). Text nodes only: no HTML, no Markdown, no image.
 * A link is made only when `allowLinks` is true (a message the detector checked and found clean).
 */
export function BrowseText({ text, allowLinks = false }) {
  const segments = textSegments(text, allowLinks);
  return (
    <span className="browse-text">
      {segments.map((segment, index) =>
        segment.type === 'link' ? (
          <a key={index} href={segment.value} target="_blank" rel="noopener noreferrer">
            {segment.value}
          </a>
        ) : (
          segment.value
        ),
      )}
    </span>
  );
}

export default BrowseText;
