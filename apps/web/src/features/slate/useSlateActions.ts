import type { Point } from "@slate/shared";
import { type RefObject, useEffect } from "react";
import { useSlateStore } from "./useSlateStore";

interface SlateActionsOptions {
  slateViewportRef: RefObject<HTMLDivElement | null>;
  screenToWorld: (screenX: number, screenY: number) => Point;
  canEdit: boolean;
}

const DRAG_THRESHOLD = 5;
const TOOL_CLICK_DOUBLE_CLICK_WINDOW_MS = 500;

export function useSlateActions({ slateViewportRef, screenToWorld, canEdit }: SlateActionsOptions) {
  useEffect(() => {
    const viewport = slateViewportRef.current;
    if (!viewport) return;

    let pointerOrigin: { pointerId: number; x: number; y: number } | null = null;
    let pointerDragged = false;
    let lastToolNoteCreatedAt = 0;

    // A click only counts as empty slate when the actual point under the
    // pointer is inside the slate and outside every note or control.
    const isEmptySlatePoint = (event: MouseEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (!target || !viewport.contains(target)) return false;
      return !target.closest(
        '[data-slate-note], [data-slate-edge], [data-prevent-slate-pan], button, input, textarea, select, [contenteditable="true"]',
      );
    };

    const handlePointerDown = (event: PointerEvent) => {
      pointerOrigin = null;
      pointerDragged = false;
      if (!isEmptySlatePoint(event)) return;
      pointerOrigin = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (pointerOrigin?.pointerId !== event.pointerId) return;
      if (
        Math.hypot(event.clientX - pointerOrigin.x, event.clientY - pointerOrigin.y) >
        DRAG_THRESHOLD
      ) {
        pointerDragged = true;
      }
    };

    const handlePointerEnd = (event: PointerEvent) => {
      if (pointerOrigin?.pointerId === event.pointerId) pointerOrigin = null;
    };

    const handleClick = (event: MouseEvent) => {
      // Panning starts on the same surface as slate clicks; ignore the click
      // that the browser sends after a drag gesture.
      if (pointerDragged) {
        pointerDragged = false;
        return;
      }
      if (!isEmptySlatePoint(event)) return;

      const state = useSlateStore.getState();
      if (state.activeTool === "note" && canEdit) {
        state.createNote(screenToWorld(event.clientX, event.clientY));
        lastToolNoteCreatedAt = Date.now();
      } else {
        state.selectNode(null);
        lastToolNoteCreatedAt = 0;
      }
    };

    const handleDoubleClick = (event: MouseEvent) => {
      if (!isEmptySlatePoint(event)) return;
      if (!canEdit) return;

      // The first click in a double-click already creates a note in note mode.
      if (Date.now() - lastToolNoteCreatedAt < TOOL_CLICK_DOUBLE_CLICK_WINDOW_MS) {
        lastToolNoteCreatedAt = 0;
        return;
      }

      event.preventDefault();
      useSlateStore.getState().createNote(screenToWorld(event.clientX, event.clientY));
    };

    viewport.addEventListener("pointerdown", handlePointerDown);
    viewport.addEventListener("pointermove", handlePointerMove);
    viewport.addEventListener("pointerup", handlePointerEnd);
    viewport.addEventListener("pointercancel", handlePointerEnd);
    viewport.addEventListener("click", handleClick);
    viewport.addEventListener("dblclick", handleDoubleClick);

    return () => {
      viewport.removeEventListener("pointerdown", handlePointerDown);
      viewport.removeEventListener("pointermove", handlePointerMove);
      viewport.removeEventListener("pointerup", handlePointerEnd);
      viewport.removeEventListener("pointercancel", handlePointerEnd);
      viewport.removeEventListener("click", handleClick);
      viewport.removeEventListener("dblclick", handleDoubleClick);
    };
  }, [slateViewportRef, canEdit, screenToWorld]);
}
