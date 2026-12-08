import { type CanvasNode, MIN_NOTE_DIMENSIONS, NODE_TONES, type NodeTone } from "@slate/shared";
import { cn } from "cn";
import parse from "html-react-parser";
import { DotsGrid3x3, Link, Minus, Plus, Text, Trash } from "iconoir-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  lazy,
  type MouseEvent,
  memo,
  type PointerEvent,
  type ReactElement,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "#/components/ui/button";
import { ButtonGroup } from "#/components/ui/button-group";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Popover, PopoverContent, PopoverTrigger } from "#/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { NOTE_CONTENT_CLASS_NAME, sanitizeNoteContent } from "#/features/board/note-content";
import { useBoardStore } from "#/features/board/useBoardStore";
import { boardSocket, SOCKET_EVENTS } from "#/lib/board-socket";

const RichTextEditor = lazy(() =>
  import("#/features/board/note/rich-text-editor").then((module) => ({
    default: module.RichTextEditor,
  })),
);

type TooltipRender = Exclude<
  NonNullable<ComponentProps<typeof TooltipTrigger>["render"]>,
  ReactElement
>;
type PopoverRender = Exclude<
  NonNullable<ComponentProps<typeof PopoverTrigger>["render"]>,
  ReactElement
>;

const TONE_STYLES: Record<NodeTone, string> = {
  paper: "border-line bg-paper-raised text-ink",
  mineral: "border-mineral/45 bg-mineral/12 text-ink",
  clay: "border-clay/45 bg-clay/12 text-ink",
  citron: "border-ink/20 bg-citron/35 text-ink",
};

const TONE_SWATCH_STYLES: Record<NodeTone, string> = {
  paper: "bg-paper-raised border-line",
  mineral: "bg-mineral border-deep-mineral",
  clay: "bg-clay border-ink/25",
  citron: "bg-citron border-ink/25",
};

const renderResizeOptionsTrigger: PopoverRender = (props) => (
  <Button
    {...props}
    type="button"
    size="icon-lg"
    variant="ghost"
    className="size-11"
    aria-label="Resize options"
  >
    <DotsGrid3x3 aria-hidden="true" />
  </Button>
);

interface NoteProps {
  nodeId: string;
  screenToWorld: (screenX: number, screenY: number) => { x: number; y: number };
  viewportRef: RefObject<HTMLDivElement | null>;
  panCameraByScreenDistance: (x: number, y: number) => void;
  canEdit: boolean;
  flushPendingChanges: () => Promise<boolean>;
  pendingEdgeSourceId: string | null;
}

export const Note = memo(function Note({ nodeId, ...dragOptions }: NoteProps) {
  const node = useBoardStore((state) => state.nodes[nodeId]);
  return node ? <NoteCard node={node} {...dragOptions} /> : null;
});

const NoteCard = memo(function NoteCard({
  node,
  screenToWorld,
  viewportRef,
  panCameraByScreenDistance,
  canEdit,
  flushPendingChanges,
  pendingEdgeSourceId,
}: {
  node: CanvasNode;
  screenToWorld: NoteProps["screenToWorld"];
  viewportRef: NoteProps["viewportRef"];
  panCameraByScreenDistance: NoteProps["panCameraByScreenDistance"];
  canEdit: boolean;
  flushPendingChanges: () => Promise<boolean>;
  pendingEdgeSourceId: string | null;
}) {
  const nodeId = node.id;
  const isSelected = useBoardStore((state) => state.selectedNodeId === nodeId);
  const isEditing = useBoardStore((state) => state.editingNodeId === nodeId);
  const selectNode = useBoardStore((state) => state.selectNode);
  const setEditingNode = useBoardStore((state) => state.setEditingNode);
  const setActiveTool = useBoardStore((state) => state.setActiveTool);
  const activeTool = useBoardStore((state) => state.activeTool);
  const startConnecting = useBoardStore((state) => state.startConnecting);
  const handleConnect = useCallback(() => startConnecting(nodeId), [nodeId, startConnecting]);
  const createEdge = useBoardStore((state) => state.createEdge);
  const moveNode = useBoardStore((state) => state.moveNode);
  const resizeNode = useBoardStore((state) => state.resizeNode);
  const updateNodeContent = useBoardStore((state) => state.updateNodeContent);

  // Remember the pointer's location and where it grabbed the card. That keeps
  // the same part of the card under the pointer throughout the drag.
  const dragOrigin = useRef<{
    pointerX: number;
    pointerY: number;
    offsetWorldX: number;
    offsetWorldY: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  // Keep the starting size and world-space pointer so zoom never changes resize speed.
  const resizeOrigin = useRef<{
    pointerId: number;
    pointerX: number;
    pointerY: number;
    width: number;
    height: number;
  } | null>(null);
  // Limit transient cursor-driven packets while still showing collaborators each drag promptly.
  const lastPreviewAt = useRef(0);
  const emitPreview = useCallback(
    (
      changes: {
        position?: { x: number; y: number };
        dimensions?: { width: number; height: number };
      },
      force = false,
    ) => {
      const now = performance.now();
      if (!force && now - lastPreviewAt.current < 80) return;
      lastPreviewAt.current = now;
      if (boardSocket.connected) {
        boardSocket.emit(SOCKET_EVENTS.BOARD_PREVIEW, {
          slateId: node.slateId,
          nodeId: node.id,
          ...changes,
        });
      }
    },
    [node.id, node.slateId],
  );
  // These refs let one animation loop follow the pointer without React state
  // updates for every tiny timing detail.
  const autoPanFrameId = useRef<number | null>(null);
  const lastAutoPanFrameAt = useRef<number | null>(null);
  const autoPanTick = useRef<FrameRequestCallback>(() => {});

  const moveDraggedNote = useCallback(() => {
    const origin = dragOrigin.current;
    if (!origin) return;
    // The camera may have moved since the last pointer event. Convert the
    // latest screen position back to board coordinates before moving the card.
    const pointerPosition = screenToWorld(origin.pointerX, origin.pointerY);
    const position = {
      x: Math.round(pointerPosition.x - origin.offsetWorldX),
      y: Math.round(pointerPosition.y - origin.offsetWorldY),
    };
    moveNode(node.id, position);
    emitPreview({ position });
  }, [emitPreview, moveNode, node.id, screenToWorld]);

  const stopAutoPan = useCallback(() => {
    if (autoPanFrameId.current !== null) {
      cancelAnimationFrame(autoPanFrameId.current);
      autoPanFrameId.current = null;
    }
    lastAutoPanFrameAt.current = null;
  }, []);

  const autoPanFrame = useCallback<FrameRequestCallback>(
    (timestamp) => {
      const origin = dragOrigin.current;
      const viewport = viewportRef.current;
      if (!origin || !viewport) {
        stopAutoPan();
        return;
      }

      const bounds = viewport.getBoundingClientRect();
      const velocityX = edgePanVelocity(origin.pointerX, bounds.left, bounds.right);
      const velocityY = edgePanVelocity(origin.pointerY, bounds.top, bounds.bottom);
      const previousFrameAt = lastAutoPanFrameAt.current;
      lastAutoPanFrameAt.current = timestamp;
      if (previousFrameAt !== null && (velocityX !== 0 || velocityY !== 0)) {
        // A pointer held near an edge keeps panning the board. Then put the
        // card back under that pointer so the drag feels connected.
        const elapsedSeconds = Math.min((timestamp - previousFrameAt) / 1_000, 0.05);
        panCameraByScreenDistance(velocityX * elapsedSeconds, velocityY * elapsedSeconds);
      }
      // Use one animation frame for the card move. Fast mouse events can arrive
      // several times before the screen refreshes, so coalesce them here.
      moveDraggedNote();

      if (velocityX === 0 && velocityY === 0) {
        stopAutoPan();
        return;
      }

      autoPanFrameId.current = requestAnimationFrame(autoPanTick.current);
    },
    [moveDraggedNote, panCameraByScreenDistance, stopAutoPan, viewportRef],
  );
  useEffect(() => {
    autoPanTick.current = autoPanFrame;
  }, [autoPanFrame]);
  useEffect(() => stopAutoPan, [stopAutoPan]);

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      // Connect mode uses a tap on the source, then a tap on the target. This
      // keeps touch users from needing to drag a line between small cards.
      if (activeTool === "connect") {
        if (pendingEdgeSourceId) createEdge(pendingEdgeSourceId, node.id);
        else startConnecting(node.id);
        return;
      }
      selectNode(node.id);
      if (isEditing || !canEdit) return;

      event.currentTarget.setPointerCapture(event.pointerId);
      // Store the grab point as a board-space offset, not just a screen point.
      const pointerPosition = screenToWorld(event.clientX, event.clientY);
      dragOrigin.current = {
        pointerX: event.clientX,
        pointerY: event.clientY,
        offsetWorldX: pointerPosition.x - node.position.x,
        offsetWorldY: pointerPosition.y - node.position.y,
      };
      setIsDragging(true);
    },
    [
      activeTool,
      canEdit,
      createEdge,
      isEditing,
      node.id,
      node.position.x,
      node.position.y,
      pendingEdgeSourceId,
      screenToWorld,
      selectNode,
      startConnecting,
    ],
  );

  const handlePointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const origin = dragOrigin.current;
    if (!origin) return;
    event.stopPropagation();
    origin.pointerX = event.clientX;
    origin.pointerY = event.clientY;
    // The next screen frame will move the card using the latest pointer spot.
    if (autoPanFrameId.current === null) {
      lastAutoPanFrameAt.current = null;
      autoPanFrameId.current = requestAnimationFrame(autoPanTick.current);
    }
  }, []);

  const handlePointerUp = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      if (!dragOrigin.current) return;
      event.stopPropagation();
      // Apply the last pointer position before releasing the card.
      moveDraggedNote();
      const finalNode = useBoardStore.getState().nodes[node.id];
      if (finalNode) emitPreview({ position: finalNode.position }, true);
      dragOrigin.current = null;
      setIsDragging(false);
      stopAutoPan();
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      flushPendingChanges();
    },
    [emitPreview, flushPendingChanges, moveDraggedNote, node.id, stopAutoPan],
  );

  const handleMoveKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      const step = event.shiftKey ? 1 : 10;
      const offset = {
        ArrowLeft: { x: -step, y: 0 },
        ArrowRight: { x: step, y: 0 },
        ArrowUp: { x: 0, y: -step },
        ArrowDown: { x: 0, y: step },
      }[event.key];

      if (offset && canEdit) {
        event.preventDefault();
        selectNode(node.id);
        moveNode(node.id, {
          x: node.position.x + offset.x,
          y: node.position.y + offset.y,
        });
      } else if (event.key === "Enter" && canEdit && !isEditing) {
        event.preventDefault();
        setEditingNode(node.id);
      }
    },
    [
      canEdit,
      isEditing,
      moveNode,
      node.id,
      node.position.x,
      node.position.y,
      selectNode,
      setEditingNode,
    ],
  );

  const handleResizePointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (!canEdit) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      resizeOrigin.current = {
        pointerId: event.pointerId,
        pointerX: event.clientX,
        pointerY: event.clientY,
        width: node.dimensions.width,
        height: node.dimensions.height,
      };
    },
    [canEdit, node.dimensions.height, node.dimensions.width],
  );

  const handleResizePointerMove = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      const origin = resizeOrigin.current;
      if (!origin || origin.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const start = screenToWorld(origin.pointerX, origin.pointerY);
      const current = screenToWorld(event.clientX, event.clientY);
      const dimensions = {
        width: Math.max(MIN_NOTE_DIMENSIONS.width, Math.round(origin.width + current.x - start.x)),
        height: Math.max(
          MIN_NOTE_DIMENSIONS.height,
          Math.round(origin.height + current.y - start.y),
        ),
      };
      resizeNode(node.id, dimensions);
      emitPreview({ dimensions });
    },
    [emitPreview, node.id, resizeNode, screenToWorld],
  );

  const handleResizePointerEnd = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      if (resizeOrigin.current?.pointerId !== event.pointerId) return;
      event.stopPropagation();
      resizeOrigin.current = null;
      const finalNode = useBoardStore.getState().nodes[node.id];
      if (finalNode) emitPreview({ dimensions: finalNode.dimensions }, true);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      flushPendingChanges();
    },
    [emitPreview, flushPendingChanges, node.id],
  );
  const resizeBy = useCallback(
    (delta: { width?: number; height?: number }) => {
      const currentNode = useBoardStore.getState().nodes[node.id];
      if (!currentNode || !canEdit) return;
      const dimensions = {
        width: Math.max(
          MIN_NOTE_DIMENSIONS.width,
          currentNode.dimensions.width + (delta.width ?? 0),
        ),
        height: Math.max(
          MIN_NOTE_DIMENSIONS.height,
          currentNode.dimensions.height + (delta.height ?? 0),
        ),
      };
      resizeNode(node.id, dimensions);
      emitPreview({ dimensions }, true);
      flushPendingChanges();
    },
    [canEdit, emitPreview, flushPendingChanges, node.id, resizeNode],
  );
  const handleResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      const step = event.shiftKey ? 8 : 24;
      const delta = {
        ArrowLeft: { width: -step },
        ArrowRight: { width: step },
        ArrowUp: { height: step },
        ArrowDown: { height: -step },
      }[event.key];
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      resizeBy(delta);
    },
    [resizeBy],
  );
  const renderResizeHandle: TooltipRender = useCallback(
    (props) => (
      <button
        {...props}
        type="button"
        aria-label="Resize note"
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerEnd}
        onPointerCancel={handleResizePointerEnd}
        onKeyDown={handleResizeKeyDown}
        className="border-line bg-paper-raised text-muted hover:text-ink focus-visible:outline-mineral z-20 col-start-1 row-start-1 mr-1.5 mb-1.5 grid size-11 cursor-nwse-resize touch-none place-items-center self-end justify-self-end rounded-xs border shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <DotsGrid3x3 aria-hidden="true" className="text-[10px] leading-none" />
      </button>
    ),
    [handleResizeKeyDown, handleResizePointerDown, handleResizePointerEnd, handleResizePointerMove],
  );

  const handleDoubleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (!canEdit) return;
      setEditingNode(node.id);
    },
    [canEdit, node.id, setEditingNode],
  );

  const handleContentChange = useCallback(
    (content: string) => updateNodeContent(node.id, content),
    [node.id, updateNodeContent],
  );
  const handleEditorBlur = useCallback(() => {
    if (useBoardStore.getState().editingNodeId === node.id) setEditingNode(null);
  }, [node.id, setEditingNode]);
  const handleEditorEscape = useCallback(() => setActiveTool("select"), [setActiveTool]);
  const sanitizedContent = useMemo(() => sanitizeNoteContent(node.content), [node.content]);
  const isContentEmpty = sanitizedContent.replace(/<[^>]*>/g, "").trim().length === 0;
  const style = useMemo(
    () => ({
      position: "absolute" as const,
      left: 0,
      top: 0,
      width: node.dimensions.width,
      minHeight: node.dimensions.height,
      transform: `translate3d(${node.position.x}px, ${node.position.y}px, 0)`,
      pointerEvents: "auto" as const,
      // Let nearby notes remain visible when the moving card passes over them.
      opacity: isDragging ? 0.78 : 1,
      // Raise the selected card so its floating color and delete buttons stay clickable.
      zIndex: isSelected ? 1 : 0,
    }),
    [
      isDragging,
      isSelected,
      node.dimensions.height,
      node.dimensions.width,
      node.position.x,
      node.position.y,
    ],
  );

  return (
    <article
      aria-label="Note"
      data-board-note
      style={style}
      className={cn(
        // The button, content and toolbar share one grid cell. This stacks them
        // without leaving gaps around the card for pointer events to fall through.
        "group grid grid-cols-1 grid-rows-1 rounded-sm border transition-shadow select-none",
        TONE_STYLES[node.tone],
        isEditing &&
          "border-line bg-paper-raised ring-ink/5 p-0 shadow-[0_18px_48px_rgb(24_38_43/18%)] ring-1",
        isSelected ? "ring-clay ring-offset-paper ring-2 ring-offset-1" : "hover:border-mineral",
      )}
    >
      <button
        type="button"
        aria-label="Move note"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleMoveKeyDown}
        className={cn(
          "z-0 col-start-1 row-start-1 min-h-full w-full rounded-sm border-0 bg-transparent p-0",
          !isEditing && activeTool !== "connect" && canEdit && "cursor-grab active:cursor-grabbing",
          isEditing && canEdit && "cursor-text",
          !isEditing && activeTool === "connect" && canEdit && "cursor-crosshair",
          !canEdit && "cursor-default",
        )}
      />

      {/* The controls stay above the card but inside its raised stacking layer. */}
      {canEdit && (
        <NoteToolbar
          nodeId={node.id}
          tone={node.tone}
          onConnect={handleConnect}
          onResizeBy={resizeBy}
          className="z-30 col-start-1 row-start-1 -translate-y-full self-start"
        />
      )}

      {isEditing ? (
        <div className="z-10 col-start-1 row-start-1">
          <Suspense fallback={null}>
            <RichTextEditor
              slateId={node.slateId}
              nodeId={node.id}
              content={node.content}
              onChange={handleContentChange}
              onBlur={handleEditorBlur}
              onEscape={handleEditorEscape}
            />
          </Suspense>
        </div>
      ) : (
        <div className="text-ink pointer-events-none z-10 col-start-1 row-start-1 p-3.5 text-sm/relaxed">
          {isContentEmpty ? (
            <Empty className="pointer-events-none col-start-1 row-start-1 min-h-0 gap-2 border-0 bg-transparent px-3 py-2">
              <EmptyHeader className="gap-1.5">
                <EmptyMedia variant="icon" className="mb-0 size-8">
                  <Text aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle className="text-sm">A fresh thought</EmptyTitle>
                <EmptyDescription className="text-xs">
                  Double-click to add your idea.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <SanitizedNoteContent content={sanitizedContent} />
          )}
        </div>
      )}
      {canEdit && isSelected && !isEditing && (
        <Tooltip>
          <TooltipTrigger render={renderResizeHandle} />
          <TooltipContent>Drag or use the arrow keys to resize the note.</TooltipContent>
        </Tooltip>
      )}
    </article>
  );
});

function edgePanVelocity(position: number, start: number, end: number): number {
  // Start easing the board when the pointer comes within this many screen pixels.
  const edgeSize = 88;
  // A gentler top speed avoids the board lurching past the pointer.
  const maxSpeed = 420;
  const distanceFromStart = position - start;
  const distanceFromEnd = end - position;
  // Ease the board in gently near the edge and reach full speed at the edge.
  if (distanceFromStart < edgeSize) {
    const intensity = Math.max(0, Math.min(1, 1 - distanceFromStart / edgeSize));
    return maxSpeed * intensity * intensity;
  }
  if (distanceFromEnd < edgeSize) {
    const intensity = Math.max(0, Math.min(1, 1 - distanceFromEnd / edgeSize));
    return -maxSpeed * intensity * intensity;
  }
  return 0;
}

function NoteToolbar({
  nodeId,
  tone,
  onConnect,
  onResizeBy,
  className,
}: {
  nodeId: string;
  tone: NodeTone;
  onConnect: () => void;
  onResizeBy: (delta: { width?: number; height?: number }) => void;
  className: string;
}) {
  const isSelected = useBoardStore((state) => state.selectedNodeId === nodeId);
  const handleDecreaseSize = useCallback(
    () => onResizeBy({ width: -24, height: -24 }),
    [onResizeBy],
  );
  const handleIncreaseSize = useCallback(() => onResizeBy({ width: 24, height: 24 }), [onResizeBy]);
  const updateNodeTone = useBoardStore((state) => state.updateNodeTone);
  const requestDeleteNode = useBoardStore((state) => state.requestDeleteNode);
  const stopPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    // Clicking the color controls should never start dragging the card below them.
    event.stopPropagation();
  }, []);
  const handleDelete = useCallback(() => requestDeleteNode(nodeId), [nodeId, requestDeleteNode]);

  if (!isSelected) return null;

  return (
    <div
      onPointerDown={stopPointerDown}
      className={cn(
        "border-line bg-paper-raised shadow-ink/15 pointer-events-auto z-30 flex w-fit items-center gap-1.5 rounded-sm border px-2 py-1 shadow-md",
        className,
      )}
    >
      <ButtonGroup aria-label="Note tone" className="gap-1">
        {NODE_TONES.map((toneOption) => (
          <ToneButton
            key={toneOption}
            nodeId={nodeId}
            tone={toneOption}
            selected={tone === toneOption}
            onSelect={updateNodeTone}
          />
        ))}
      </ButtonGroup>
      <button
        type="button"
        aria-label="Connect from this note"
        title="Connect from this note (C)"
        onClick={onConnect}
        className="text-muted hover:bg-mineral/15 hover:text-mineral-dark focus-visible:outline-mineral grid size-11 cursor-pointer place-items-center rounded-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1"
      >
        <Link className="size-4" aria-hidden="true" />
      </button>
      <Popover>
        <PopoverTrigger render={renderResizeOptionsTrigger} />
        <PopoverContent side="top" align="start" className="w-auto flex-row gap-1 p-1.5">
          <Button
            type="button"
            size="icon-lg"
            variant="ghost"
            className="size-11"
            aria-label="Decrease note width and height"
            onClick={handleDecreaseSize}
          >
            <Minus aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon-lg"
            variant="ghost"
            className="size-11"
            aria-label="Increase note width and height"
            onClick={handleIncreaseSize}
          >
            <Plus aria-hidden="true" />
          </Button>
        </PopoverContent>
      </Popover>
      <span aria-hidden="true" className="bg-line mx-0.5 h-3.5 w-px" />
      <button
        type="button"
        aria-label="Delete note"
        onClick={handleDelete}
        className="text-muted hover:bg-clay/15 hover:text-clay-dark focus-visible:outline-mineral grid size-11 cursor-pointer place-items-center rounded-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1"
      >
        <Trash className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
}

function ToneButton({
  nodeId,
  tone,
  selected,
  onSelect,
}: {
  nodeId: string;
  tone: NodeTone;
  selected: boolean;
  onSelect: (nodeId: string, tone: NodeTone) => void;
}) {
  const handleClick = useCallback(() => onSelect(nodeId, tone), [nodeId, onSelect, tone]);

  return (
    <button
      type="button"
      aria-label={`Set note tone to ${tone}`}
      aria-pressed={selected}
      onClick={handleClick}
      className={cn(
        "focus-visible:outline-mineral grid size-11 cursor-pointer place-items-center rounded-xs focus-visible:outline-2 focus-visible:outline-offset-1",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-4 rounded-xs border transition-transform",
          TONE_SWATCH_STYLES[tone],
          selected && "ring-ink ring-offset-paper-raised ring-1 ring-offset-1",
        )}
      />
    </button>
  );
}

function SanitizedNoteContent({ content }: { content: string }) {
  const parsedContent = useMemo(() => parse(content), [content]);
  return <div className={NOTE_CONTENT_CLASS_NAME}>{parsedContent}</div>;
}
