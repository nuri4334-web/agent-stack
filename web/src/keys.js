/** True while an input method (IME) is composing: that Enter belongs to the composition, not to us. */
export function isComposingKey(event) {
  return Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.keyCode === 229);
}
