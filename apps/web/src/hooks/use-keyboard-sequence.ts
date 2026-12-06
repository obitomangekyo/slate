import { useEffect, useEffectEvent } from "react";
import { KEYBOARD_SEQUENCE_TIMEOUT_MS } from "#/lib/keyboard-shortcuts";

export function useKeyboardSequence(
  key: string,
  onMatch: (event: KeyboardEvent) => void,
  { singleKey = false }: { singleKey?: boolean } = {},
) {
  const handleMatch = useEffectEvent(onMatch);

  useEffect(() => {
    let armed = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const disarm = () => {
      armed = false;
      if (timeout) clearTimeout(timeout);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isTextEntryTarget(event.target)) {
        disarm();
        return;
      }

      const isShortcutModifier =
        event.key === "Control" || event.key === "Meta" || event.key === "Alt";
      const hasRequiredModifiers =
        (event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey;

      if (hasRequiredModifiers && isShortcutModifier) {
        armed = true;
        if (timeout) clearTimeout(timeout);
        timeout = setTimeout(disarm, KEYBOARD_SEQUENCE_TIMEOUT_MS);
        return;
      }

      // Single-key tools respond immediately and ignore Ctrl/Cmd/Alt shortcuts.
      if (
        event.key.toUpperCase() === key &&
        !event.shiftKey &&
        (singleKey ? !event.ctrlKey && !event.metaKey && !event.altKey : true)
      ) {
        if (armed || hasRequiredModifiers) {
          disarm();
          event.preventDefault();
          handleMatch(event);
          return;
        }
        if (singleKey) {
          event.preventDefault();
          handleMatch(event);
          return;
        }
      }

      if (!isShortcutModifier) disarm();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", disarm);
    return () => {
      if (timeout) clearTimeout(timeout);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", disarm);
    };
  }, [key, singleKey]);
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}
