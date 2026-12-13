/** Call these only from user actions. LAN HTTP pages often have no async clipboard. */
export function canReadBrowserText(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function';
}

/** Give WebKit a visible, editable target for its native paste prompt. The
 * browser's input event, never the command's return value, updates the draft. */
export function requestBrowserPaste(field: HTMLTextAreaElement): void {
  field.focus();
  if (document.activeElement !== field) return;
  try {
    document.execCommand('paste');
  } catch {
    // Manual paste still works in the focused field.
  }
}

export async function copyBrowserText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      // Respect explicit denials. A missing or broken implementation can still
      // use the same click-driven compatibility path as pairing links.
      if (error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)) return false;
    }
  }

  // With no Clipboard API, run synchronously within the original click.
  if (typeof document === 'undefined' || !document.execCommand) return false;
  const previous = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;font-size:16px';
  try {
    document.body.appendChild(field);
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, field.value.length);
    return document.activeElement === field && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}
