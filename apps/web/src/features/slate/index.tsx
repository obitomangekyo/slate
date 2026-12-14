import { isSlateNote, type SlateEdge, type SlateNode } from "@slate/shared";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isNodeWithinBounds } from "./culling";
import { Note } from "./note";
import { DeleteNoteDialog } from "./note/delete-note-dialog";
import { SlateCursorsLayer } from "./SlateCursorsLayer";
import { SlateEdgesLayer } from "./SlateEdgesLayer";
import { SlateToolbar } from "./slate-toolbar";
import { useSlateActions } from "./useSlateActions";
import { useSlateCamera, type VisibleWorldBounds } from "./useSlateCamera";
import { useSlateEdgePersistence } from "./useSlateEdgePersistence";
import { useSlateHistoryActions } from "./useSlateHistoryActions";
import { SlateKeyboardActions } from "./useSlateKeyboardActions";
import { useSlateKeyboardZoom } from "./useSlateKeyboardZoom";
import { useSlateOrganizationActions } from "./useSlateOrganizationActions";
import { useSlatePersistence } from "./useSlatePersistence";
import { useSlatePointerAndWheelControls } from "./useSlatePointerAndWheelControls";
import { useSlateRealtime } from "./useSlateRealtime";
import { useSlateResolutionSync } from "./useSlateResolutionSync";
import { useSlateStore } from "./useSlateStore";

// The whole slate screen.
interface SlateProps {
  slateId: string;
  nodes: SlateNode[];
  edges: SlateEdge[];
  canEdit: boolean;
  canViewHistory: boolean;
  actorId?: string;
}

export function Slate({ slateId, nodes, edges, canEdit, canViewHistory, actorId }: SlateProps) {
  const noteNodes = useMemo(() => nodes.filter(isSlateNote), [nodes]);
  // Handles on the three real page elements, filled in by React once they exist.
  // We need them to draw on the slate, listen for touches, and move the items layer.
  const dotGridCanvasRef = useRef<HTMLCanvasElement>(null);
  const slateViewportRef = useRef<HTMLDivElement>(null);
  const slateItemsStageRef = useRef<HTMLElement>(null);
  const publishViewportRef = useRef<(bounds: VisibleWorldBounds) => void>(() => {});
  const [visibleWorldBounds, setVisibleWorldBounds] = useState<VisibleWorldBounds | null>(null);
  const [draftCursorWorld, setDraftCursorWorld] = useState<{ x: number; y: number } | null>(null);
  const pendingEdgeSourceId = useSlateStore((state) => state.pendingEdgeSourceId);
  const activeTool = useSlateStore((state) => state.activeTool);
  const nodeCount = useSlateStore((state) => Object.keys(state.nodes).length);
  const cancelConnecting = useSlateStore((state) => state.cancelConnecting);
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
  const publishViewportChange = useCallback(
    (bounds: VisibleWorldBounds) => publishViewportRef.current(bounds),
    [],
  );

  // The camera: remembers where we are looking and gives us the moves.
  const {
    redrawDotGridAndSyncItemsStage,
    shiftCameraByScreenDistance,
    zoomByMultiplierTowardScreenPoint,
    zoomByMultiplierTowardSlateCenter,
    resetCamera,
    frameWorldRect,
    screenToWorld,
  } = useSlateCamera({
    dotGridCanvasRef,
    slateItemsStageRef,
    slateViewportRef,
    onVisibleWorldBoundsChange: updateVisibleWorldBounds,
    onViewportWorldRectChange: publishViewportChange,
  });
  const hydrateSlate = useSlateStore((state) => state.hydrateSlate);
  const panCameraByScreenDistance = useCallback(
    (x: number, y: number) => {
      // Move both the dots and the notes together so the slate looks like one surface.
      shiftCameraByScreenDistance(x, y);
      redrawDotGridAndSyncItemsStage();
    },
    [redrawDotGridAndSyncItemsStage, shiftCameraByScreenDistance],
  );
  const zoomIn = useCallback(
    () => zoomByMultiplierTowardSlateCenter(1.2),
    [zoomByMultiplierTowardSlateCenter],
  );
  const zoomOut = useCallback(
    () => zoomByMultiplierTowardSlateCenter(1 / 1.2),
    [zoomByMultiplierTowardSlateCenter],
  );
  const frameAllNotes = useCallback(() => {
    const allNotes = Object.values(useSlateStore.getState().nodes);
    if (allNotes.length === 0) {
      resetCamera();
      return;
    }
    frameWorldRect({
      minX: Math.min(...allNotes.map((note) => note.position.x)),
      minY: Math.min(...allNotes.map((note) => note.position.y)),
      maxX: Math.max(...allNotes.map((note) => note.position.x + note.dimensions.width)),
      maxY: Math.max(...allNotes.map((note) => note.position.y + note.dimensions.height)),
    });
  }, [frameWorldRect, resetCamera]);
  const { alignNotes, groupNotesByColor, summarizeNotes, exportNotes } =
    useSlateOrganizationActions(slateId);

  useEffect(() => {
    // A slate switch starts clean; ordinary refreshes merge newer collaborator edits in place.
    const currentSlateId = useSlateStore.getState().slateId;
    if (currentSlateId !== slateId) hydrateSlate(slateId, noteNodes, edges);
    else {
      useSlateStore.getState().mergeRemoteNodes(noteNodes, true);
      useSlateStore.getState().mergeRemoteEdges(edges, true);
    }
  }, [edges, hydrateSlate, noteNodes, slateId]);

  useEffect(() => {
    if (nodeCount <= 1 && activeTool === "connect") cancelConnecting();
  }, [activeTool, cancelConnecting, nodeCount]);

  useEffect(() => {
    if (!pendingEdgeSourceId) return;
    const handlePointerMove = (event: PointerEvent) => {
      setDraftCursorWorld(screenToWorld(event.clientX, event.clientY));
    };
    window.addEventListener("pointermove", handlePointerMove);
    return () => window.removeEventListener("pointermove", handlePointerMove);
  }, [pendingEdgeSourceId, screenToWorld]);

  // Keep saved slate notes and the shared activity feed in sync with local actions.
  const flushPendingNodeChanges = useSlatePersistence(slateId, actorId, canEdit);
  // History waits for both notes and connections to finish saving before changing the server timeline.
  const flushPendingEdgeChanges = useSlateEdgePersistence(slateId, actorId, canEdit);
  const flushPendingChanges = useCallback(async () => {
    const [nodesSaved, edgesSaved] = await Promise.all([
      flushPendingNodeChanges(),
      flushPendingEdgeChanges(),
    ]);
    return nodesSaved && edgesSaved;
  }, [flushPendingEdgeChanges, flushPendingNodeChanges]);
  const { undo, redo, pendingDirection } = useSlateHistoryActions(slateId, flushPendingChanges);
  const presenceUsers = useSlateRealtime(slateId, actorId);
  // Keeps the slate sharp on retina and phone screens and repaints on resize.
  useSlateResolutionSync(dotGridCanvasRef, redrawDotGridAndSyncItemsStage);

  // Keyboard shortcuts for zooming in, zooming out and resetting.
  useSlateKeyboardZoom({ zoomByMultiplierTowardSlateCenter, resetCamera });
  useSlateActions({ slateViewportRef, screenToWorld, canEdit });

  // Dragging, pinching, trackpad scrolling and wheel zooming.
  useSlatePointerAndWheelControls({
    slateViewportRef,
    shiftCameraByScreenDistance,
    zoomByMultiplierTowardScreenPoint,
    redrawDotGridAndSyncItemsStage,
  });

  return (
    <>
      {/* The outer box fills the window and keeps slate content inside its edges. */}
      <div className="relative h-full w-full touch-none overflow-hidden select-none">
        {/* This viewport receives the slate's pan, zoom and empty-space clicks. */}
        <div
          ref={slateViewportRef}
          className={`relative size-full ${pendingEdgeSourceId ? "cursor-crosshair" : ""}`}
        >
          {/* The dots are decoration; notes sit above them on a separate moving layer. */}
          <canvas ref={dotGridCanvasRef} className="pointer-events-none size-full" />

          {canEdit && activeTool === "connect" && (
            <ConnectModeHint pending={!!pendingEdgeSourceId} />
          )}

          {/* Camera movement updates this whole layer and leaves note positions in slate space. */}
          <section
            ref={slateItemsStageRef}
            aria-label="Slate items"
            className="pointer-events-none absolute top-0 left-0 h-screen w-screen origin-top-left"
          >
            <SlateCursorsLayer
              slateId={slateId}
              viewportRef={slateViewportRef}
              screenToWorld={screenToWorld}
              publishViewportRef={publishViewportRef}
            />
            <SlateEdgesLayer
              draftCursorWorld={pendingEdgeSourceId ? draftCursorWorld : null}
              canEdit={canEdit}
            />
            <SlateNotes
              screenToWorld={screenToWorld}
              {...(visibleWorldBounds && { visibleWorldBounds })}
              viewportRef={slateViewportRef}
              panCameraByScreenDistance={panCameraByScreenDistance}
              canEdit={canEdit}
              {...(actorId && { actorId })}
              flushPendingChanges={flushPendingChanges}
              {...(pendingEdgeSourceId && { pendingEdgeSourceId })}
            />
          </section>
        </div>
      </div>
      <SlateToolbar
        slateId={slateId}
        {...(actorId && { actorId })}
        presenceUsers={presenceUsers}
        canEdit={canEdit}
        canViewHistory={canViewHistory}
        onUndoHistory={undo}
        onRedoHistory={redo}
        onFrameAll={frameAllNotes}
        groupNotesByColor={groupNotesByColor}
        alignNotes={alignNotes}
        summarizeNotes={summarizeNotes}
        exportNotes={exportNotes}
        historyPending={!!pendingDirection}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onResetZoom={resetCamera}
      />
      <SlateKeyboardActions
        screenToWorld={screenToWorld}
        viewportRef={slateViewportRef}
        canEdit={canEdit}
        onUndoHistory={undo}
        onRedoHistory={redo}
        onFrameAll={frameAllNotes}
        onGroupNotes={groupNotesByColor}
        onAlignNotes={alignNotes}
        onSummarizeNotes={summarizeNotes}
        onExportNotes={exportNotes}
      />
      <DeleteNoteDialog />
    </>
  );
}

function ConnectModeHint({ pending }: { pending: boolean }) {
  const activeTool = useSlateStore((state) => state.activeTool);
  const cancelConnecting = useSlateStore((state) => state.cancelConnecting);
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

function SlateNotes({
  screenToWorld,
  visibleWorldBounds,
  viewportRef,
  panCameraByScreenDistance,
  canEdit,
  actorId,
  flushPendingChanges,
  pendingEdgeSourceId,
}: {
  screenToWorld: (screenX: number, screenY: number) => { x: number; y: number };
  visibleWorldBounds?: VisibleWorldBounds;
  viewportRef: RefObject<HTMLDivElement | null>;
  panCameraByScreenDistance: (x: number, y: number) => void;
  canEdit: boolean;
  actorId?: string;
  flushPendingChanges: () => Promise<boolean>;
  pendingEdgeSourceId?: string;
}) {
  // Keep visible note IDs stable while their positions change inside the current bounds.
  const visibleNoteIds = useSlateStore(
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
      {...(actorId && { actorId })}
      flushPendingChanges={flushPendingChanges}
      {...(pendingEdgeSourceId && { pendingEdgeSourceId })}
    />
  ));
}
