import type { CanvasEdge, CanvasNode } from "@slate/shared";
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { boardSocket } from "#/lib/board-socket";
import { BoardEdgesLayer } from "./BoardEdgesLayer";
import { BoardToolbar } from "./board-toolbar";
import { isNodeWithinBounds } from "./culling";
import { Note } from "./note";
import { DeleteNoteDialog } from "./note/delete-note-dialog";
import { useBoardCamera, type VisibleWorldBounds } from "./useBoardCamera";
import { useBoardCanvasActions } from "./useBoardCanvasActions";
import { useBoardEdgePersistence } from "./useBoardEdgePersistence";
import { useBoardHistoryActions } from "./useBoardHistoryActions";
import { BoardKeyboardActions } from "./useBoardKeyboardActions";
import { useBoardKeyboardZoom } from "./useBoardKeyboardZoom";
import { useBoardPersistence } from "./useBoardPersistence";
import { useBoardPointerAndWheelControls } from "./useBoardPointerAndWheelControls";
import { useBoardRealtime } from "./useBoardRealtime";
import { useBoardStore } from "./useBoardStore";
import { useCanvasResolutionSync } from "./useCanvasResolutionSync";

const LIVE_CURSOR_LABEL_STYLE: CSSProperties = {
  transform: "scale(var(--board-inverse-zoom, 1))",
};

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
  const [visibleWorldBounds, setVisibleWorldBounds] = useState<VisibleWorldBounds | null>(null);
  const [draftCursorWorld, setDraftCursorWorld] = useState<{ x: number; y: number } | null>(null);
  const pendingEdgeSourceId = useBoardStore((state) => state.pendingEdgeSourceId);
  const activeTool = useBoardStore((state) => state.activeTool);
  const updateVisibleWorldBounds = useCallback((nextBounds: VisibleWorldBounds) => {
    setVisibleWorldBounds((currentBounds) => {
      if (
        currentBounds &&
        currentBounds.minX === nextBounds.minX &&
        currentBounds.minY === nextBounds.minY &&
        currentBounds.maxX === nextBounds.maxX &&
        currentBounds.maxY === nextBounds.maxY
      ) {
        return currentBounds;
      }
      return nextBounds;
    });
  }, []);

  // The camera: remembers where we are looking and gives us the moves.
  const {
    redrawDotGridAndSyncItemsStage,
    shiftCameraByScreenDistance,
    zoomByMultiplierTowardScreenPoint,
    zoomByMultiplierTowardCanvasCenter,
    resetCamera,
    screenToWorld,
  } = useBoardCamera({
    dotGridCanvasRef,
    boardItemsStageRef,
    boardViewportRef,
    onVisibleWorldBoundsChange: updateVisibleWorldBounds,
  });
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
    else {
      useBoardStore.getState().mergeRemoteNodes(nodes, true);
      useBoardStore.getState().mergeRemoteEdges(edges, true);
    }
  }, [edges, hydrateBoard, nodes, slateId]);

  useEffect(() => {
    if (!pendingEdgeSourceId) return;
    const handlePointerMove = (event: PointerEvent) => {
      setDraftCursorWorld(screenToWorld(event.clientX, event.clientY));
    };
    window.addEventListener("pointermove", handlePointerMove);
    return () => window.removeEventListener("pointermove", handlePointerMove);
  }, [pendingEdgeSourceId, screenToWorld]);

  // Keep saved board notes and the shared activity feed in sync with local actions.
  const flushPendingNodeChanges = useBoardPersistence(slateId, actorId, canEdit);
  // History waits for both notes and connections to finish saving before changing the server timeline.
  const flushPendingEdgeChanges = useBoardEdgePersistence(slateId, actorId, canEdit);
  const flushPendingChanges = useCallback(async () => {
    const [nodesSaved, edgesSaved] = await Promise.all([
      flushPendingNodeChanges(),
      flushPendingEdgeChanges(),
    ]);
    return nodesSaved && edgesSaved;
  }, [flushPendingEdgeChanges, flushPendingNodeChanges]);
  const { undo, redo, pendingDirection } = useBoardHistoryActions(slateId, flushPendingChanges);
  const presenceUsers = useBoardRealtime(slateId, actorId);
  const [liveCursors, setLiveCursors] = useState<
    Record<string, { name: string; x: number; y: number }>
  >({});
  useEffect(() => {
    const receive = (cursor: {
      slateId: string;
      userId: string;
      name: string;
      position: { x: number; y: number } | null;
    }) => {
      if (cursor.slateId !== slateId) return;
      setLiveCursors((current) => {
        const next = { ...current };
        if (cursor.position) next[cursor.userId] = { name: cursor.name, ...cursor.position };
        else delete next[cursor.userId];
        return next;
      });
    };
    boardSocket.on("board:cursor", receive);
    return () => {
      boardSocket.off("board:cursor", receive);
    };
  }, [slateId]);
  useEffect(() => {
    let lastSentAt = 0;
    const move = (event: PointerEvent) => {
      const now = performance.now();
      if (now - lastSentAt < 40 || !boardSocket.connected) return;
      lastSentAt = now;
      boardSocket.emit("board:cursor", {
        slateId,
        position: screenToWorld(event.clientX, event.clientY),
      });
    };
    const leave = () => {
      if (boardSocket.connected) boardSocket.emit("board:cursor", { slateId, position: null });
    };
    const viewport = boardViewportRef.current;
    viewport?.addEventListener("pointermove", move);
    viewport?.addEventListener("pointerleave", leave);
    return () => {
      viewport?.removeEventListener("pointermove", move);
      viewport?.removeEventListener("pointerleave", leave);
      leave();
    };
  }, [screenToWorld, slateId]);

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
        <div
          ref={boardViewportRef}
          className={`relative size-full ${pendingEdgeSourceId ? "cursor-crosshair" : ""}`}
        >
          {/* The dots are decoration; notes sit above them on a separate moving layer. */}
          <canvas ref={dotGridCanvasRef} className="pointer-events-none size-full" />

          {canEdit && activeTool === "connect" && (
            <ConnectModeHint pending={Boolean(pendingEdgeSourceId)} />
          )}

          {/* Camera movement updates this whole layer and leaves note positions in board space. */}
          <section
            ref={boardItemsStageRef}
            aria-label="Board items"
            className="pointer-events-none absolute top-0 left-0 h-screen w-screen origin-top-left"
          >
            {Object.entries(liveCursors).map(([userId, cursor]) => {
              return <LiveCursor key={userId} name={cursor.name} x={cursor.x} y={cursor.y} />;
            })}
            <BoardEdgesLayer
              draftCursorWorld={pendingEdgeSourceId ? draftCursorWorld : null}
              canEdit={canEdit}
            />
            <BoardNotes
              screenToWorld={screenToWorld}
              visibleWorldBounds={visibleWorldBounds}
              viewportRef={boardViewportRef}
              panCameraByScreenDistance={panCameraByScreenDistance}
              canEdit={canEdit}
              flushPendingChanges={flushPendingChanges}
              pendingEdgeSourceId={pendingEdgeSourceId}
            />
          </section>
        </div>
      </div>
      <BoardToolbar
        slateId={slateId}
        actorId={actorId}
        presenceUsers={presenceUsers}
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

function ConnectModeHint({ pending }: { pending: boolean }) {
  const activeTool = useBoardStore((state) => state.activeTool);
  const cancelConnecting = useBoardStore((state) => state.cancelConnecting);
  if (activeTool !== "connect") return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-4 z-50 flex justify-center px-4">
      <div className="border-line bg-paper-raised/95 text-ink flex items-center gap-3 rounded-sm border px-3 py-2 text-sm shadow-md">
        <span>
          {pending
            ? "Tap another note to connect · Esc to cancel"
            : "Tap a note to start a connection"}
        </span>
        {pending && (
          <button
            type="button"
            className="text-muted hover:text-ink pointer-events-auto underline underline-offset-2"
            onClick={cancelConnecting}
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

function LiveCursor({ name, x, y }: { name: string; x: number; y: number }) {
  const style = useMemo<CSSProperties>(() => ({ left: x, top: y }), [x, y]);
  return (
    <div className="pointer-events-none absolute z-40" style={style}>
      <span
        aria-hidden="true"
        className="border-paper-raised bg-clay block size-1.5 -rotate-45 rounded-xs border shadow-sm"
      />
      <span
        className="bg-ink text-paper-raised mt-1 block max-w-36 origin-top-left truncate rounded-xs px-1.5 py-0.5 text-[10px] shadow"
        style={LIVE_CURSOR_LABEL_STYLE}
      >
        {name}
      </span>
    </div>
  );
}

function BoardNotes({
  screenToWorld,
  visibleWorldBounds,
  viewportRef,
  panCameraByScreenDistance,
  canEdit,
  flushPendingChanges,
  pendingEdgeSourceId,
}: {
  screenToWorld: (screenX: number, screenY: number) => { x: number; y: number };
  visibleWorldBounds: VisibleWorldBounds | null;
  viewportRef: RefObject<HTMLDivElement | null>;
  panCameraByScreenDistance: (x: number, y: number) => void;
  canEdit: boolean;
  flushPendingChanges: () => Promise<boolean>;
  pendingEdgeSourceId: string | null;
}) {
  // Keep visible note IDs stable while their positions change inside the current bounds.
  const visibleNoteIds = useBoardStore(
    useShallow((state) =>
      Object.values(state.nodes)
        .filter(
          (node) =>
            node.id === state.selectedNodeId ||
            node.id === state.editingNodeId ||
            visibleWorldBounds === null ||
            isNodeWithinBounds(node, visibleWorldBounds),
        )
        .map((node) => node.id),
    ),
  );

  return visibleNoteIds.map((nodeId) => (
    <Note
      key={nodeId}
      nodeId={nodeId}
      screenToWorld={screenToWorld}
      viewportRef={viewportRef}
      panCameraByScreenDistance={panCameraByScreenDistance}
      canEdit={canEdit}
      flushPendingChanges={flushPendingChanges}
      pendingEdgeSourceId={pendingEdgeSourceId}
    />
  ));
}
