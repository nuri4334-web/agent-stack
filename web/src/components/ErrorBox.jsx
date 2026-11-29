import { explainError } from '../explain';
import Banner from './Banner';
import Button from './Button';

/** Accessible error card: icon, plain-language title & detail, server message, and optional retry. */
export function ErrorBox({
  code = '',
  title,
  message = '',
  detail,
  tone = 'danger',
  onRetry,
  retryLabel = 'Try again',
  children,
  className = '',
  ...rest
}) {
  const info = explainError(code);
  const resolvedTitle = title || info.title;
  const resolvedDetail = detail ?? info.detail;
  const bannerTone = tone === 'neutral' ? 'neutral' : 'stop';

  return (
    <Banner
      tone={bannerTone}
      icon={bannerTone === 'neutral' ? 'lock' : 'alert'}
      title={resolvedTitle}
      text={resolvedDetail}
      role="alert"
      data-error-code={code || ''}
      className={['error-box', className].filter(Boolean).join(' ')}
      {...rest}
    >
      {message && <div className="verdict-server">Server message: {message}</div>}
      {children}
      {onRetry && (
        <div className="error-box-actions">
          <Button variant="secondary" size="sm" icon="refresh" onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      )}
    </Banner>
  );
}

export default ErrorBox;
