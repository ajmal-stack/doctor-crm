export interface UnsavedGuardEntry {
  id: string;
  title?: string;
  message: string;
  onDiscard?: () => void;
}

export const DEFAULT_UNSAVED_TITLE = "Unsaved Changes";
export const DEFAULT_UNSAVED_MESSAGE =
  "You have unsaved changes. Leaving this page will discard them.";

/**
 * Insert or update a registered unsaved-changes guard without mutating the input map.
 */
export function upsertUnsavedGuard(
  guards: ReadonlyMap<string, UnsavedGuardEntry>,
  entry: UnsavedGuardEntry
): Map<string, UnsavedGuardEntry> {
  const next = new Map(guards);
  next.set(entry.id, entry);
  return next;
}

/**
 * Remove a registered unsaved-changes guard by ID without mutating the input map.
 */
export function removeUnsavedGuard(
  guards: ReadonlyMap<string, UnsavedGuardEntry>,
  id: string
): Map<string, UnsavedGuardEntry> {
  if (!guards.has(id)) {
    return guards instanceof Map ? new Map(guards) : new Map(guards.entries());
  }
  const next = new Map(guards);
  next.delete(id);
  return next;
}

/**
 * Resolve the primary modal prompt copy from active dirty guards or an explicit override.
 */
export function getPrimaryUnsavedPrompt(
  guards: ReadonlyMap<string, UnsavedGuardEntry>,
  overrideMessage?: string,
  overrideTitle?: string
): { title: string; message: string } {
  const first = guards.values().next().value as UnsavedGuardEntry | undefined;
  return {
    title: overrideTitle ?? first?.title ?? DEFAULT_UNSAVED_TITLE,
    message: overrideMessage ?? first?.message ?? DEFAULT_UNSAVED_MESSAGE,
  };
}

/**
 * Intercept only unmodified primary same-tab clicks so Cmd/Ctrl/middle clicks still open new tabs normally.
 */
export function shouldInterceptPrimaryLinkClick(event: {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  if (event.defaultPrevented) {
    return false;
  }
  if (event.button !== 0) {
    return false;
  }
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  return true;
}
