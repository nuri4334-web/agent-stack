const VARIANT_CLASS = {
  default: 'card',
  panel: 'panel',
  large: 'card card-large',
  elevated: 'card card-large',
  dark: 'card card-dark',
};

/** Rounded surface container (light paper or dark surface, plus roomy admin panels). */
export function Card({
  children,
  title,
  subtitle,
  headerAction,
  variant = 'default',
  as: Tag = 'section',
  className = '',
  ...rest
}) {
  const baseClass = VARIANT_CLASS[variant] || VARIANT_CLASS.default;
  const HeadingTag = variant === 'panel' ? 'h3' : 'h2';

  return (
    <Tag className={[baseClass, className].filter(Boolean).join(' ')} {...rest}>
      {(title || headerAction) && (
        <div className="section-head">
          <div>
            {title && <HeadingTag>{title}</HeadingTag>}
            {subtitle && <p className={variant === 'panel' ? 'panel-note' : 'section-note'}>{subtitle}</p>}
          </div>
          {headerAction}
        </div>
      )}
      {!title && !headerAction && subtitle && (
        <p className={variant === 'panel' ? 'panel-note' : 'section-note'}>{subtitle}</p>
      )}
      {children}
    </Tag>
  );
}

export default Card;
