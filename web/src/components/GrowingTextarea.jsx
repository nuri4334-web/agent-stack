import { useLayoutEffect, useRef } from 'react';
import { isComposingKey } from '../keys';

function fitToText(el, onResize) {
  if (!el?.style) return;
  el.style.height = 'auto';
  // A box inside a closed drawer has no height to measure; the observer below measures it when it opens.
  if (el.scrollHeight) el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  onResize?.(el);
}

/**
 * A text box that starts one line high and grows with its text (S7-02). The largest height is set in CSS
 * (`.growing-textarea`), after which the box scrolls inside.
 *
 * `singleLine`: no line breaks (pasted ones become spaces) and Enter calls `onSubmit`.
 * `onResize(element)` runs after every re-measure.
 */
export default function GrowingTextarea({
  value,
  onChange,
  onKeyDown,
  onSubmit,
  onResize,
  singleLine = false,
  inputRef = null,
  className = '',
  ...rest
}) {
  const ownRef = useRef(null);
  const ref = inputRef || ownRef;

  useLayoutEffect(() => {
    fitToText(ref.current, onResize);
  }, [ref, onResize, value]);

  // The same text wraps differently when the box gets narrower or wider.
  useLayoutEffect(() => {
    const el = ref.current;
    if (typeof ResizeObserver === 'undefined' || !el?.style) return undefined;
    let width = el.offsetWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth === width) return;
      width = el.offsetWidth;
      // In the next frame: changing the height inside the callback raises a browser "ResizeObserver loop" error.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitToText(el, onResize));
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [ref, onResize]);

  const handleChange = (event) => {
    const next = event.target.value;
    if (singleLine && /[\r\n]/.test(next)) event.target.value = next.replace(/[\r\n]+/g, ' ');
    onChange?.(event);
  };

  const handleKeyDown = (event) => {
    onKeyDown?.(event);
    if (!singleLine || event.key !== 'Enter') return;
    event.preventDefault();
    if (!isComposingKey(event)) onSubmit?.();
  };

  return (
    <textarea
      {...rest}
      ref={ref}
      rows={1}
      className={['growing-textarea', className].filter(Boolean).join(' ')}
      value={value}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
    />
  );
}
