import { useMemo, useState } from 'react';

/**
 * State shared by the top-bar bell and the assistant panel (S6-30): whether the panel is open and the real
 * notification count. The Assistant component owns the data; the bell only shows the count and toggles the panel.
 */
export function useAssistantBell() {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  return useMemo(() => ({ open, setOpen, count, setCount }), [open, count]);
}

export default useAssistantBell;
