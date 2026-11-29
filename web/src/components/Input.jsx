import Icon from '../Icon';

/** Styled form input with optional label, helper hint, and accessible error text. */
export function Input({
  id,
  label,
  error,
  hint,
  type = 'text',
  className = '',
  inputClassName = '',
  inputRef,
  ...rest
}) {
  const errorId = id && error ? `${id}-error` : undefined;
  const hintId = id && hint ? `${id}-hint` : undefined;
  const describedBy = [rest['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined;

  const inputEl = (
    <input
      ref={inputRef}
      id={id}
      type={type}
      className={['text-input', error ? 'text-input-error' : '', inputClassName]
        .filter(Boolean)
        .join(' ')}
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={describedBy}
      {...rest}
    />
  );

  if (!label && !error && !hint) {
    return inputEl;
  }

  return (
    <div className={['field', className].filter(Boolean).join(' ')}>
      {label && <label htmlFor={id}>{label}</label>}
      {inputEl}
      {hint && (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="field-error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

export default Input;
