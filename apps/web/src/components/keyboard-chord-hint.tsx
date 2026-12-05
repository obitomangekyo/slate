import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Kbd, KbdGroup } from "#/components/ui/kbd";
import { KEYBOARD_SEQUENCE_TIMEOUT_MS } from "#/lib/keyboard-shortcuts";

export function KeyboardChordHint() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const expectedKey = pathname === "/" ? "S" : pathname.startsWith("/s/") ? "N" : null;
  const [hint, setHint] = useState<{ pathname: string; key: string } | null>(null);

  useEffect(() => {
    if (!expectedKey) return;

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const clearHint = () => {
      if (timeout) clearTimeout(timeout);
      setHint(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTextEntryTarget(event.target)) return;

      const isModifierChord = (event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey;
      if (!isModifierChord) {
        if (event.key === "Control" || event.key === "Meta" || event.key === "Alt") return;
        clearHint();
        return;
      }

      if (event.key.toUpperCase() === expectedKey) {
        clearHint();
        return;
      }

      if (event.key === "Control" || event.key === "Meta" || event.key === "Alt") {
        setHint({ pathname, key: expectedKey });
        if (timeout) clearTimeout(timeout);
        timeout = setTimeout(clearHint, KEYBOARD_SEQUENCE_TIMEOUT_MS);
        return;
      }

      clearHint();
    };
    const onWindowBlur = () => clearHint();

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      if (timeout) clearTimeout(timeout);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [expectedKey, pathname]);

  if (!expectedKey || hint?.pathname !== pathname || hint.key !== expectedKey) return null;

  const action = expectedKey === "S" ? "create a slate" : "create a note";
  return (
    <output
      aria-live="polite"
      className="border-line bg-paper-raised text-ink fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-sm border px-3 py-2 text-xs shadow-lg"
    >
      <KbdGroup>
        <Kbd>Ctrl/Cmd</Kbd>
        <span aria-hidden="true">+</span>
        <Kbd>Alt/Option</Kbd>
      </KbdGroup>
      <span>then</span>
      <Kbd>{expectedKey}</Kbd>
      <span>to {action}</span>
    </output>
  );
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}
