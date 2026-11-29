import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { applyTheme, currentTheme, nextTheme, readSavedTheme } from './theme';

/** Round header button: switches between the light and the dark theme. */
export function ThemeToggle() {
  const [theme, setTheme] = useState(() => currentTheme());
  const manualChoiceRef = useRef(false);

  // Without a saved or in-session manual choice, follow the system setting when it changes.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => {
      if (!manualChoiceRef.current && !readSavedTheme()) {
        setTheme(e.matches ? 'dark' : 'light');
      }
    };
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  const target = nextTheme(theme);
  const label = target === 'dark' ? 'Switch to dark theme' : 'Switch to light theme';

  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={label}
      title={label}
      onClick={() => {
        manualChoiceRef.current = true;
        applyTheme(target);
        setTheme(target);
      }}
    >
      <Icon name={target === 'dark' ? 'moon' : 'sun'} size={18} />
    </button>
  );
}

export default ThemeToggle;
