// S7-03: "an action was approved" — every approval (chat, tabs, panel) goes through api.approveAction, which says so
// here, and the assistant reads its feed at once. No DOM, no storage.

const listeners = new Set();

/** Registers a listener; returns the function that removes it. */
export function onActionApproved(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function announceActionApproved() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A listener must never change the answer of the approval.
    }
  }
}
