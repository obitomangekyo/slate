import { DEFAULT_NOTE_DIMENSIONS, type Point } from "@slate/shared";
import { useHotkeys } from "@tanstack/react-hotkeys";
import type { RefObject } from "react";
import { useCallback } from "react";
import { useKeyboardSequence } from "#/hooks/use-keyboard-sequence";
import { useSlateStore } from "./useSlateStore";

interface SlateKeyboardActionsProps {
  screenToWorld: (screenX: number, screenY: number) => Point;
  viewportRef: RefObject<HTMLDivElement | null>;
  canEdit: boolean;
  onUndoHistory: () => void;
  onRedoHistory: () => void;
  onFrameAll: () => void;
  onGroupNotes: () => void;
  onAlignNotes: () => void;
  onSummarizeNotes: () => void;
  onExportNotes: () => void;
}

export function SlateKeyboardActions({
  screenToWorld,
  viewportRef,
  canEdit,
  onUndoHistory,
  onRedoHistory,
  onFrameAll,
  onGroupNotes,
  onAlignNotes,
  onSummarizeNotes,
  onExportNotes,
}: SlateKeyboardActionsProps) {
  const selectedNodeId = useSlateStore((state) => state.selectedNodeId);
  const nodeCount = useSlateStore((state) => Object.keys(state.nodes).length);
  const selectedEdgeId = useSlateStore((state) => state.selectedEdgeId);
  const pendingEdgeSourceId = useSlateStore((state) => state.pendingEdgeSourceId);
  const editingNodeId = useSlateStore((state) => state.editingNodeId);
  const pendingDeleteNodeId = useSlateStore((state) => state.pendingDeleteNodeId);
  const createNote = useSlateStore((state) => state.createNote);
  const requestDeleteNode = useSlateStore((state) => state.requestDeleteNode);
  const deleteNode = useSlateStore((state) => state.deleteNode);
  const setActiveTool = useSlateStore((state) => state.setActiveTool);
  const startConnecting = useSlateStore((state) => state.startConnecting);
  const cancelConnecting = useSlateStore((state) => state.cancelConnecting);
  const deleteEdge = useSlateStore((state) => state.deleteEdge);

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
      if (canEdit && selectedEdgeId && editingNodeId === null && !isTextEntryTarget(event.target)) {
        event.preventDefault();
        deleteEdge(selectedEdgeId);
        return;
      }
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
    [
      canEdit,
      deleteEdge,
      deleteNode,
      editingNodeId,
      pendingDeleteNodeId,
      requestDeleteNode,
      selectedEdgeId,
      selectedNodeId,
    ],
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

  useKeyboardSequence("N", createNoteAtCenter, { singleKey: true });

  const chooseTool = useCallback(
    (tool: "select" | "note") => (event: KeyboardEvent) => {
      if (
        !canEdit ||
        editingNodeId !== null ||
        pendingDeleteNodeId !== null ||
        isTextEntryTarget(event.target)
      ) {
        return;
      }
      event.preventDefault();
      setActiveTool(tool);
    },
    [canEdit, editingNodeId, pendingDeleteNodeId, setActiveTool],
  );

  // V and T switch tools only when the user is not typing in a note or form.
  useKeyboardSequence("V", chooseTool("select"), { singleKey: true });
  useKeyboardSequence("T", chooseTool("note"), { singleKey: true });
  const beginConnection = useCallback(
    (event: KeyboardEvent) => {
      if (
        !canEdit ||
        nodeCount <= 1 ||
        !selectedNodeId ||
        editingNodeId ||
        pendingDeleteNodeId ||
        isTextEntryTarget(event.target)
      )
        return;
      event.preventDefault();
      startConnecting(selectedNodeId);
    },
    [canEdit, editingNodeId, nodeCount, pendingDeleteNodeId, selectedNodeId, startConnecting],
  );
  useKeyboardSequence("C", beginConnection, { singleKey: true });
  const runSlateAction = useCallback(
    (action: () => void) => (event: KeyboardEvent) => {
      if (
        !canEdit ||
        editingNodeId !== null ||
        pendingDeleteNodeId !== null ||
        isTextEntryTarget(event.target)
      ) {
        return;
      }
      event.preventDefault();
      action();
    },
    [canEdit, editingNodeId, pendingDeleteNodeId],
  );
  useKeyboardSequence("F", runSlateAction(onFrameAll), { singleKey: true });
  useKeyboardSequence("G", runSlateAction(onGroupNotes), { singleKey: true });
  useKeyboardSequence("A", runSlateAction(onAlignNotes), { singleKey: true });
  useKeyboardSequence("S", runSlateAction(onSummarizeNotes), { singleKey: true });
  useKeyboardSequence("E", runSlateAction(onExportNotes), { singleKey: true });
  const cancelConnection = useCallback(
    (event: KeyboardEvent) => {
      if (!pendingEdgeSourceId || isTextEntryTarget(event.target)) return;
      event.preventDefault();
      cancelConnecting();
    },
    [cancelConnecting, pendingEdgeSourceId],
  );

  useHotkeys([
    { hotkey: "Backspace", callback: handleDeleteSelectedNote },
    { hotkey: "Delete", callback: handleDeleteSelectedNote },
    { hotkey: "Escape", callback: cancelConnection },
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
