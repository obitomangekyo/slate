import { DEFAULT_NOTE_DIMENSIONS, type Point } from "@slate/shared";
import { useHotkeys } from "@tanstack/react-hotkeys";
import type { RefObject } from "react";
import { useCallback } from "react";
import { useKeyboardSequence } from "#/hooks/use-keyboard-sequence";
import { useBoardStore } from "./useBoardStore";

interface BoardKeyboardActionsProps {
  screenToWorld: (screenX: number, screenY: number) => Point;
  viewportRef: RefObject<HTMLDivElement | null>;
  canEdit: boolean;
  onUndoHistory: () => void;
  onRedoHistory: () => void;
}

export function BoardKeyboardActions({
  screenToWorld,
  viewportRef,
  canEdit,
  onUndoHistory,
  onRedoHistory,
}: BoardKeyboardActionsProps) {
  const selectedNodeId = useBoardStore((state) => state.selectedNodeId);
  const editingNodeId = useBoardStore((state) => state.editingNodeId);
  const pendingDeleteNodeId = useBoardStore((state) => state.pendingDeleteNodeId);
  const createNote = useBoardStore((state) => state.createNote);
  const requestDeleteNode = useBoardStore((state) => state.requestDeleteNode);
  const deleteNode = useBoardStore((state) => state.deleteNode);

  const createNoteAtCenter = useCallback(
    (event: KeyboardEvent) => {
      if (
        !canEdit ||
        editingNodeId !== null ||
        pendingDeleteNodeId !== null ||
        isTextEntryTarget(event.target)
      ) {
        return;
      }

      const viewport = viewportRef.current;
      if (!viewport) return;
      event.preventDefault();

      const bounds = viewport.getBoundingClientRect();
      // Center the card under the viewport, then focus its editor through createNote.
      const position = screenToWorld(
        bounds.left + (bounds.width - DEFAULT_NOTE_DIMENSIONS.width) / 2,
        bounds.top + (bounds.height - DEFAULT_NOTE_DIMENSIONS.height) / 2,
      );
      createNote(position);
    },
    [canEdit, createNote, editingNodeId, pendingDeleteNodeId, screenToWorld, viewportRef],
  );

  const handleDeleteSelectedNote = useCallback(
    (event: KeyboardEvent) => {
      if (
        !canEdit ||
        editingNodeId !== null ||
        pendingDeleteNodeId !== null ||
        selectedNodeId === null ||
        isTextEntryTarget(event.target)
      ) {
        return;
      }

      event.preventDefault();
      // Shift is the explicit "skip the question" gesture for fast cleanup.
      if (event.shiftKey) {
        deleteNode(selectedNodeId);
      } else {
        requestDeleteNode(selectedNodeId);
      }
    },
    [canEdit, deleteNode, editingNodeId, pendingDeleteNodeId, requestDeleteNode, selectedNodeId],
  );

  const handleUndo = useCallback(
    (event: KeyboardEvent) => {
      if (
        !canEdit ||
        editingNodeId !== null ||
        pendingDeleteNodeId !== null ||
        isTextEntryTarget(event.target)
      ) {
        return;
      }

      event.preventDefault();
      // Editing notes keeps Ctrl+Z for Tiptap's text history.
      onUndoHistory();
    },
    [canEdit, editingNodeId, onUndoHistory, pendingDeleteNodeId],
  );

  const handleRedo = useCallback(
    (event: KeyboardEvent) => {
      if (
        !canEdit ||
        editingNodeId !== null ||
        pendingDeleteNodeId !== null ||
        isTextEntryTarget(event.target)
      ) {
        return;
      }

      event.preventDefault();
      onRedoHistory();
    },
    [canEdit, editingNodeId, onRedoHistory, pendingDeleteNodeId],
  );

  useKeyboardSequence("N", createNoteAtCenter);

  useHotkeys([
    { hotkey: "Backspace", callback: handleDeleteSelectedNote },
    { hotkey: "Delete", callback: handleDeleteSelectedNote },
    { hotkey: "Mod+Z", callback: handleUndo },
    { hotkey: "Mod+Shift+Z", callback: handleRedo },
    { hotkey: "Mod+Y", callback: handleRedo },
  ]);

  return null;
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}
