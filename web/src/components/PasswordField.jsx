import { useState } from 'react';
import Icon from '../Icon';
import { AUTH_TEXTS } from '../redesignTexts';

/**
 * Password input with a lock icon and a show/hide button (S6-30). Same contract as Input: `id`, `label`, `hint`,
 * `error` (shown with role="alert"). The value is never stored anywhere but the parent's state.
 */
export default function PasswordField({ id, label, hint, error, className = '', ...rest }) {
  const [visible, setVisible] = useState(false);
  const errorId = id && error ? `${id}-error` : undefined;
  const hintId = id && hint ? `${id}-hint` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={['field', 'password-field-wrap', className].filter(Boolean).join(' ')}>
      {label && <label htmlFor={id}>{label}</label>}
      <div className={`password-field ${error ? 'has-error' : ''}`}>
        <Icon name="lock" size={18} />
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          className="password-input"
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          {...rest}
        />
        <button
          type="button"
          className="password-toggle"
          aria-label={visible ? AUTH_TEXTS.hidePassword : AUTH_TEXTS.showPassword}
          aria-pressed={visible}
          onClick={() => setVisible((v) => !v)}
        >
          <Icon name={visible ? 'eyeOff' : 'eye'} size={18} />
        </button>
      </div>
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
