import type { CanvasEdge, CanvasNode } from "@slate/shared";
import { type RefObject, useCallback, useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { BoardToolbar } from "./board-toolbar";
import { Note } from "./note";
import { DeleteNoteDialog } from "./note/delete-note-dialog";
import { useBoardCamera } from "./useBoardCamera";
import { useBoardCanvasActions } from "./useBoardCanvasActions";
import { useBoardHistoryActions } from "./useBoardHistoryActions";
import { BoardKeyboardActions } from "./useBoardKeyboardActions";
import { useBoardKeyboardZoom } from "./useBoardKeyboardZoom";
import { useBoardPersistence } from "./useBoardPersistence";
import { useBoardPointerAndWheelControls } from "./useBoardPointerAndWheelControls";
import { useBoardRealtime } from "./useBoardRealtime";
import { useBoardStore } from "./useBoardStore";
import { useCanvasResolutionSync } from "./useCanvasResolutionSync";

// The whole board screen.
interface BoardProps {
  slateId: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  canEdit: boolean;
  canViewHistory: boolean;
  actorId: string | null;
}

export function Board({ slateId, nodes, edges, canEdit, canViewHistory, actorId }: BoardProps) {
  // Handles on the three real page elements, filled in by React once they exist.
  // We need them to draw on the canvas, listen for touches, and move the items layer.
  const dotGridCanvasRef = useRef<HTMLCanvasElement>(null);
  const boardViewportRef = useRef<HTMLDivElement>(null);
  const boardItemsStageRef = useRef<HTMLElement>(null);

  // The camera: remembers where we are looking and gives us the moves.
  const {
    redrawDotGridAndSyncItemsStage,
    shiftCameraByScreenDistance,
    zoomByMultiplierTowardScreenPoint,
    zoomByMultiplierTowardCanvasCenter,
    resetCamera,
    screenToWorld,
  } = useBoardCamera({ dotGridCanvasRef, boardItemsStageRef });
  const hydrateBoard = useBoardStore((state) => state.hydrateBoard);
  const panCameraByScreenDistance = useCallback(
    (x: number, y: number) => {
      // Move both the dots and the notes together so the board looks like one surface.
      shiftCameraByScreenDistance(x, y);
      redrawDotGridAndSyncItemsStage();
    },
    [redrawDotGridAndSyncItemsStage, shiftCameraByScreenDistance],
  );
  const zoomIn = useCallback(
    () => zoomByMultiplierTowardCanvasCenter(1.2),
    [zoomByMultiplierTowardCanvasCenter],
  );
  const zoomOut = useCallback(
    () => zoomByMultiplierTowardCanvasCenter(1 / 1.2),
    [zoomByMultiplierTowardCanvasCenter],
  );

  useEffect(() => {
    // A board switch starts clean; ordinary refreshes merge newer collaborator edits in place.
    const currentBoardId = useBoardStore.getState().slateId;
    if (currentBoardId !== slateId) hydrateBoard(slateId, nodes, edges);
    else useBoardStore.getState().mergeRemoteNodes(nodes);
  }, [edges, hydrateBoard, nodes, slateId]);

  // Keep saved board notes and the shared activity feed in sync with local actions.
  const flushPendingChanges = useBoardPersistence(slateId, actorId, canEdit);
  const { undo, redo, pendingDirection } = useBoardHistoryActions(slateId, flushPendingChanges);
  useBoardRealtime(slateId, actorId);

  // Keeps the canvas sharp on retina and phone screens and repaints on resize.
  useCanvasResolutionSync(dotGridCanvasRef, redrawDotGridAndSyncItemsStage);

  // Keyboard shortcuts for zooming in, zooming out and resetting.
  useBoardKeyboardZoom({ zoomByMultiplierTowardCanvasCenter, resetCamera });
  useBoardCanvasActions({ boardViewportRef, screenToWorld, canEdit });

  // Dragging, pinching, trackpad scrolling and wheel zooming.
  useBoardPointerAndWheelControls({
    boardViewportRef,
    shiftCameraByScreenDistance,
    zoomByMultiplierTowardScreenPoint,
    redrawDotGridAndSyncItemsStage,
  });

  return (
    <>
      {/* The outer box fills the window and keeps board content inside its edges. */}
      <div className="relative h-full w-full touch-none overflow-hidden select-none">
        {/* This viewport receives the board's pan, zoom and empty-space clicks. */}
        <div ref={boardViewportRef} className="relative size-full">
          {/* The dots are decoration; notes sit above them on a separate moving layer. */}
          <canvas ref={dotGridCanvasRef} className="pointer-events-none size-full" />

          {/* Camera movement updates this whole layer and leaves note positions in board space. */}
          <section
            ref={boardItemsStageRef}
            aria-label="Board items"
            className="pointer-events-none absolute top-0 left-0 origin-top-left"
          >
            <BoardNotes
              screenToWorld={screenToWorld}
              viewportRef={boardViewportRef}
              panCameraByScreenDistance={panCameraByScreenDistance}
              canEdit={canEdit}
              flushPendingChanges={flushPendingChanges}
            />
          </section>
        </div>
      </div>
      <BoardToolbar
        slateId={slateId}
        canEdit={canEdit}
        canViewHistory={canViewHistory}
        onUndoHistory={undo}
        onRedoHistory={redo}
        historyPending={pendingDirection !== null}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onResetZoom={resetCamera}
      />
      <BoardKeyboardActions
        screenToWorld={screenToWorld}
        viewportRef={boardViewportRef}
        canEdit={canEdit}
        onUndoHistory={undo}
        onRedoHistory={redo}
      />
      <DeleteNoteDialog />
    </>
  );
}

function BoardNotes({
  screenToWorld,
  viewportRef,
  panCameraByScreenDistance,
  canEdit,
  flushPendingChanges,
}: {
  screenToWorld: (screenX: number, screenY: number) => { x: number; y: number };
  viewportRef: RefObject<HTMLDivElement | null>;
  panCameraByScreenDistance: (x: number, y: number) => void;
  canEdit: boolean;
  flushPendingChanges: () => Promise<boolean>;
}) {
  // Compare only IDs: moving or typing changes a note, but does not change this list.
  const noteIds = useBoardStore(useShallow((state) => Object.keys(state.nodes)));

  return noteIds.map((nodeId) => (
    <Note
      key={nodeId}
      nodeId={nodeId}
      screenToWorld={screenToWorld}
      viewportRef={viewportRef}
      panCameraByScreenDistance={panCameraByScreenDistance}
      canEdit={canEdit}
      flushPendingChanges={flushPendingChanges}
    />
  ));
}
