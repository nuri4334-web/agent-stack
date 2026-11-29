import Icon from '../Icon';

const VARIANT_CLASS = {
  primary: 'btn-primary',
  secondary: 'btn-ghost',
  ghost: 'btn-ghost',
  outline: 'btn-ghost',
  link: 'link-button',
  danger: 'btn-danger',
};

/** Pill button (Wise primary lime fill, outlined secondary, link, or danger). */
export function Button({
  children,
  variant = 'primary',
  size = 'md',
  block = false,
  active = false,
  icon,
  loading = false,
  type = 'button',
  disabled = false,
  className = '',
  onClick,
  ...rest
}) {
  const variantClass = VARIANT_CLASS[variant] || VARIANT_CLASS.primary;
  const sizeClass = size === 'sm' ? 'btn-sm' : size === 'lg' ? 'btn-lg' : '';

  return (
    <button
      type={type}
      className={[
        variantClass,
        sizeClass,
        block ? 'btn-block' : '',
        active ? 'active' : '',
        icon ? 'btn-icon' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      onClick={onClick}
      {...rest}
    >
      {icon && <Icon name={icon} size={size === 'sm' ? 15 : 18} className={loading ? 'spin' : ''} />}
      {children}
    </button>
  );
}

export default Button;
