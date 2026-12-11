import { type CanvasNode, MIN_NOTE_DIMENSIONS, NODE_TONES, type NodeTone } from "@slate/shared";
import { cn } from "cn";
import parse from "html-react-parser";
import { Check, DotsGrid3x3, Link, Palette, Plus, Text, Trash } from "iconoir-react";
import {
  type ComponentProps,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  lazy,
  type MouseEvent,
  memo,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { Button } from "#/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "#/components/ui/button-group";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "#/components/ui/carousel";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Field, FieldLabel } from "#/components/ui/field";
import { Kbd } from "#/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "#/components/ui/popover";
import { toastManager } from "#/components/ui/toast";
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
type PopoverTriggerRender = Exclude<
  NonNullable<ComponentProps<typeof PopoverTrigger>["render"]>,
  ReactElement
>;
const TONE_STYLES: Record<NodeTone, string> = {
  paper: "border-line bg-paper-raised text-ink",
  mineral: "border-mineral/45 bg-[#E5EFEC] text-ink",
  clay: "border-clay/45 bg-[#F3E4E1] text-ink",
  citron: "border-ink/20 bg-[#F1F0D5] text-ink",
};

const NOTE_COLOR_PRESETS = [
  { name: "Mist", color: "#E5EFEC" },
  { name: "Sky", color: "#E4EDF4" },
  { name: "Lilac", color: "#EEE7F0" },
  { name: "Rose", color: "#F3E4E1" },
  { name: "Apricot", color: "#F4E9D9" },
  { name: "Sage", color: "#E8EDDA" },
  { name: "Oat", color: "#EEE9DA" },
] as const;
const NOTE_TOOLBAR_CAROUSEL_OPTIONS = { align: "end" as const, dragFree: true };

interface NoteProps {
  nodeId: string;
  screenToWorld: (screenX: number, screenY: number) => { x: number; y: number };
  viewportRef: RefObject<HTMLDivElement | null>;
  panCameraByScreenDistance: (x: number, y: number) => void;
  canEdit: boolean;
  actorId: string | null;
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
  actorId,
  flushPendingChanges,
  pendingEdgeSourceId,
}: {
  node: CanvasNode;
  screenToWorld: NoteProps["screenToWorld"];
  viewportRef: NoteProps["viewportRef"];
  panCameraByScreenDistance: NoteProps["panCameraByScreenDistance"];
  canEdit: boolean;
  actorId: string | null;
  flushPendingChanges: () => Promise<boolean>;
  pendingEdgeSourceId: string | null;
}) {
  const nodeId = node.id;
  const isSelected = useBoardStore((state) => state.selectedNodeId === nodeId);
  const isEditing = useBoardStore((state) => state.editingNodeId === nodeId);
  const [isHovered, setIsHovered] = useState(false);
  const hoverTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  const setNodeVotes = useBoardStore((state) => state.setNodeVotes);
  const [votePending, setVotePending] = useState(false);
  const handlePointerEnterCard = useCallback((event: PointerEvent<HTMLElement>) => {
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    if (event.pointerType === "mouse") setIsHovered(true);
  }, []);
  const handlePointerLeaveCard = useCallback(() => {
    hoverTimeout.current = setTimeout(() => setIsHovered(false), 180);
  }, []);
  const handleToolbarPointerEnter = useCallback(() => {
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    setIsHovered(true);
  }, []);
  const handleCardFocus = useCallback(() => setIsHovered(true), []);
  const handleCardBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsHovered(false);
  }, []);
  useEffect(
    () => () => {
      if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    },
    [],
  );

  useLayoutEffect(() => {
    if (!isEditing) return;
    const dimensions = {
      width: Math.max(MIN_NOTE_DIMENSIONS.width, node.dimensions.width),
      height: Math.max(MIN_NOTE_DIMENSIONS.height, node.dimensions.height),
    };
    if (
      dimensions.width === node.dimensions.width &&
      dimensions.height === node.dimensions.height
    ) {
      return;
    }
    resizeNode(node.id, dimensions);
  }, [isEditing, node.dimensions.height, node.dimensions.width, node.id, resizeNode]);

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
      <Button
        {...props}
        type="button"
        aria-label="Resize note"
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerEnd}
        onPointerCancel={handleResizePointerEnd}
        onKeyDown={handleResizeKeyDown}
        size="icon-sm"
        variant="outline"
        data-selected={isSelected}
        className="note-controls z-30 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none self-end justify-self-end"
      >
        <DotsGrid3x3 aria-hidden="true" />
      </Button>
    ),
    [
      handleResizeKeyDown,
      handleResizePointerDown,
      handleResizePointerEnd,
      handleResizePointerMove,
      isSelected,
    ],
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
  const hasVoted = Boolean(actorId && node.votes.includes(actorId));
  const handleVote = useCallback(async () => {
    if (!actorId || votePending) return;
    const previousVotes = useBoardStore.getState().nodes[node.id]?.votes ?? node.votes;
    const nextVoted = !previousVotes.includes(actorId);
    setVotePending(true);
    setNodeVotes(
      node.id,
      nextVoted ? [...previousVotes, actorId] : previousVotes.filter((id) => id !== actorId),
    );
    try {
      const result = await boardSocket.timeout(10_000).emitWithAck(SOCKET_EVENTS.BOARD_VOTE, {
        slateId: node.slateId,
        nodeId: node.id,
        voted: nextVoted,
      });
      if (!result.ok) throw new Error(result.error.message);
      setNodeVotes(node.id, result.data.votes);
    } catch (error) {
      const currentVotes = useBoardStore.getState().nodes[node.id]?.votes ?? [];
      setNodeVotes(
        node.id,
        nextVoted
          ? currentVotes.filter((id) => id !== actorId)
          : currentVotes.includes(actorId)
            ? currentVotes
            : [...currentVotes, actorId],
      );
      toastManager.add({
        type: "error",
        title: "Could not save your vote",
        description:
          error instanceof Error ? error.message : "Try again when the board reconnects.",
      });
    } finally {
      setVotePending(false);
    }
  }, [actorId, node.id, node.slateId, node.votes, setNodeVotes, votePending]);
  const handleVotePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
  }, []);
  const sanitizedContent = useMemo(() => sanitizeNoteContent(node.content), [node.content]);
  const isContentEmpty = sanitizedContent.replace(/<[^>]*>/g, "").trim().length === 0;
  const style = useMemo(
    () =>
      ({
        position: "absolute" as const,
        left: 0,
        top: 0,
        width: node.dimensions.width,
        minHeight: node.dimensions.height,
        transform: `translate3d(${node.position.x}px, ${node.position.y}px, 0)`,
        pointerEvents: "auto" as const,
        ...(node.color && { backgroundColor: node.color }),
        ...(node.color && {
          color: noteForeground(node.color),
          "--note-foreground": noteForeground(node.color),
        }),
        opacity: 1,
        zIndex: isDragging ? 3 : isSelected || isHovered ? 2 : 0,
      }) satisfies CSSProperties,
    [
      isDragging,
      isHovered,
      isSelected,
      node.dimensions.height,
      node.dimensions.width,
      node.position.x,
      node.position.y,
      node.color,
    ],
  );

  return (
    <article
      aria-label="Note"
      data-board-note
      onPointerEnter={handlePointerEnterCard}
      onPointerLeave={handlePointerLeaveCard}
      onFocusCapture={handleCardFocus}
      onBlurCapture={handleCardBlur}
      style={style}
      className={cn(
        // The button, content and toolbar share one grid cell. This stacks them
        // without leaving gaps around the card for pointer events to fall through.
        "group grid min-w-0 grid-cols-1 rounded-sm border transition-shadow select-none *:[grid-area:1/1]",
        TONE_STYLES[node.tone],
        isEditing && "border-line ring-ink/5 p-0 shadow-[0_18px_48px_rgb(24_38_43/18%)] ring-1",
        isSelected ? "ring-clay ring-offset-paper ring-2 ring-offset-1" : "hover:border-mineral",
      )}
    >
      {/* The controls stay above the card but inside its raised stacking layer. */}
      {canEdit && (
        <NoteToolbar
          nodeId={node.id}
          tone={node.tone}
          color={node.color}
          onConnect={handleConnect}
          onPointerEnter={handleToolbarPointerEnter}
          isHovered={isHovered}
        />
      )}

      {isEditing ? (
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
      ) : (
        <div className="pointer-events-none z-10 p-3.5 text-sm/relaxed">
          {isContentEmpty ? (
            <Empty className="pointer-events-none min-h-0 gap-2 border-0 bg-transparent px-3 py-2">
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

      {!isEditing && (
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
            "size-full rounded-[inherit] border-0 bg-transparent p-0",
            !isEditing &&
              activeTool !== "connect" &&
              canEdit &&
              "cursor-grab active:cursor-grabbing",
            isEditing && canEdit && "cursor-text",
            !isEditing && activeTool === "connect" && canEdit && "cursor-crosshair",
            !canEdit && "cursor-default",
          )}
        />
      )}

      {canEdit && !isEditing && (
        <Tooltip>
          <TooltipTrigger render={renderResizeHandle} />
          <TooltipContent>Drag or use the arrow keys to resize the note.</TooltipContent>
        </Tooltip>
      )}
      {!isEditing && (actorId || node.votes.length > 0) && (
        <div
          onPointerDown={handleVotePointerDown}
          className={cn(
            "-mb-1 -ml-1 -translate-x-full translate-y-full self-end justify-self-start transition-all duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] will-change-auto",
            isHovered || isSelected
              ? "translate-y-[calc(100%+(--spacing(0.5)))] rotate-0"
              : "-rotate-2",
          )}
        >
          <button
            type="button"
            disabled={!actorId || votePending}
            aria-label={`${node.votes.length} votes — ${hasVoted ? "remove your vote" : "add your vote"}`}
            aria-pressed={hasVoted}
            onClick={handleVote}
            className={cn(
              "group/vote border-ink/20 text-ink bg-citron relative inline-flex min-h-7 cursor-pointer items-center gap-1.5 overflow-hidden rounded-full border px-2.5 py-1 text-xs font-semibold tabular-nums shadow-[0_2px_0_rgb(24_38_43/14%),0_5px_12px_rgb(24_38_43/10%)] transition-all duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] will-change-auto hover:-translate-y-0.5 hover:bg-[#dcdda0] hover:shadow-[0_3px_0_rgb(24_38_43/12%),0_8px_18px_rgb(24_38_43/16%)] active:translate-y-0 active:scale-95 disabled:cursor-default disabled:opacity-80",
            )}
          >
            {node.votes.length > 0 && (
              <span aria-hidden="true" className="flex items-center gap-0.5">
                {node.votes.slice(0, 5).map((voteId) => (
                  <span
                    key={voteId}
                    className={cn(
                      "bg-ink size-1.5 rounded-full transition-transform duration-300",
                      (isHovered || isSelected) && "scale-110",
                    )}
                  />
                ))}
              </span>
            )}
            {node.votes.length > 0 ? (
              <span>{node.votes.length}</span>
            ) : (
              <span aria-hidden="true" className="relative flex size-3 items-center justify-center">
                <span className="bg-ink size-1.5 rounded-full" />
                <Plus
                  className="text-ink absolute -right-1 -bottom-0.5 size-2.5"
                  strokeWidth={2.5}
                />
              </span>
            )}
            {actorId && (
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 overflow-hidden whitespace-nowrap transition-[max-width,opacity,margin] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]",
                  "max-w-0 opacity-0 group-hover/vote:ml-0.5 group-hover/vote:max-w-14 group-hover/vote:opacity-100 group-focus-visible/vote:ml-0.5 group-focus-visible/vote:max-w-14 group-focus-visible/vote:opacity-100",
                  (isHovered || isSelected) && "ml-0.5 max-w-14 opacity-100",
                )}
              >
                {hasVoted ? (
                  <Check aria-hidden="true" className="size-3" />
                ) : (
                  <Plus aria-hidden="true" className="size-3" />
                )}
                <span>{hasVoted ? "Voted" : "Vote"}</span>
              </span>
            )}
          </button>
        </div>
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
  color,
  onConnect,
  onPointerEnter,
  isHovered,
}: {
  nodeId: string;
  tone: NodeTone;
  color?: string | undefined;
  onConnect: () => void;
  onPointerEnter: () => void;
  isHovered: boolean;
}) {
  const isSelected = useBoardStore((state) => state.selectedNodeId === nodeId);
  const updateNodeTone = useBoardStore((state) => state.updateNodeTone);
  const updateNodeColor = useBoardStore((state) => state.updateNodeColor);
  const requestDeleteNode = useBoardStore((state) => state.requestDeleteNode);
  const stopPointerDown = useCallback((event: PointerEvent<HTMLFieldSetElement>) => {
    // Clicking the color controls should never start dragging the card below them.
    event.stopPropagation();
  }, []);
  const handleDelete = useCallback(() => requestDeleteNode(nodeId), [nodeId, requestDeleteNode]);
  const handleCustomColorChange = useCallback(
    (nextColor: string) => updateNodeColor(nodeId, nextColor),
    [nodeId, updateNodeColor],
  );
  const renderPaletteButton: PopoverTriggerRender = useCallback(
    (props) => (
      <Button {...props} type="button" aria-label="Choose note color" variant="ghost" size="icon">
        <Palette aria-hidden="true" />
      </Button>
    ),
    [],
  );
  const renderPaletteTrigger: TooltipRender = useCallback(
    (props) => <PopoverTrigger {...props} render={renderPaletteButton} />,
    [renderPaletteButton],
  );
  const renderConnectButton: TooltipRender = useCallback(
    (props) => (
      <Button
        {...props}
        type="button"
        aria-label="Connect from this note"
        onClick={onConnect}
        size="icon"
        variant="ghost"
      >
        <Link className="size-4" aria-hidden="true" />
      </Button>
    ),
    [onConnect],
  );
  const renderDeleteButton: TooltipRender = useCallback(
    (props) => (
      <Button
        {...props}
        type="button"
        aria-label="Delete note"
        onClick={handleDelete}
        size="icon"
        variant="ghost"
        className="text-muted hover:bg-clay/15 hover:text-clay-dark focus-visible:outline-mineral"
      >
        <Trash className="size-3.5" strokeWidth={1.75} />
      </Button>
    ),
    [handleDelete],
  );

  return (
    <Carousel
      opts={NOTE_TOOLBAR_CAROUSEL_OPTIONS}
      data-selected={isSelected}
      data-hovered={isHovered}
      onPointerEnter={onPointerEnter}
      className="note-controls border-line bg-paper-raised shadow-ink/15 z-30 -mt-2 -translate-y-full self-start justify-self-end rounded-sm border p-1 shadow-md"
    >
      <CarouselContent>
        <CarouselItem className="basis-auto">
          <ButtonGroup
            data-selected={isSelected}
            onPointerDown={stopPointerDown}
            className="items-center gap-1.5"
          >
            <Popover>
              <Tooltip>
                <TooltipTrigger render={renderPaletteTrigger} />
                <TooltipContent>Choose note color</TooltipContent>
              </Tooltip>
              <PopoverContent side="bottom" align="end" className="w-72 p-3">
                <div className="space-y-2.5">
                  <ColorSection title="Slate tones">
                    {NODE_TONES.map((toneOption) => (
                      <ToneButton
                        key={toneOption}
                        nodeId={nodeId}
                        tone={toneOption}
                        selected={!color && tone === toneOption}
                        onSelect={updateNodeTone}
                      />
                    ))}
                  </ColorSection>
                  <ColorSection title="Presets">
                    {NOTE_COLOR_PRESETS.map((preset) => (
                      <PresetColorButton
                        key={preset.name}
                        preset={preset}
                        selected={color?.toLowerCase() === preset.color.toLowerCase()}
                        onSelect={handleCustomColorChange}
                      />
                    ))}
                  </ColorSection>
                  <NoteColorPicker
                    key={`${nodeId}-${color ?? tone}`}
                    nodeId={nodeId}
                    color={color ?? TONE_SWATCH_HEX[tone]}
                    onChange={handleCustomColorChange}
                  />
                </div>
              </PopoverContent>
            </Popover>
            <Tooltip>
              <TooltipTrigger render={renderConnectButton} />
              <TooltipContent>
                Connect from this note <Kbd>C</Kbd>
              </TooltipContent>
            </Tooltip>
            <ButtonGroupSeparator />
            <Tooltip>
              <TooltipTrigger render={renderDeleteButton} />
              <TooltipContent>
                Delete note <Kbd>Del</Kbd>
              </TooltipContent>
            </Tooltip>
          </ButtonGroup>
        </CarouselItem>
      </CarouselContent>
      <CarouselPrevious className="inset-y-auto top-1/2 left-0 size-6 -translate-y-1/2 border-0 shadow-none" />
      <CarouselNext className="inset-y-auto top-1/2 right-0 size-6 -translate-y-1/2 border-0 shadow-none" />
    </Carousel>
  );
}

function NoteColorPicker({
  nodeId,
  color,
  onChange,
}: {
  nodeId: string;
  color: string;
  onChange: (color: string) => void;
}) {
  const [draftColor, setDraftColor] = useState(color);
  const handleColorChange = useCallback((nextColor: string) => setDraftColor(nextColor), []);
  const commitColor = useCallback((nextColor: string) => onChange(nextColor), [onChange]);
  const commitHexColor = useCallback(() => onChange(draftColor), [draftColor, onChange]);

  return (
    <Field className="border-line space-y-2 border-t pt-2.5">
      <div className="flex items-center justify-between">
        <FieldLabel htmlFor={`custom-note-color-${nodeId}`} className="text-muted text-xs">
          Custom color
        </FieldLabel>
        <HexColorInput
          id={`custom-note-color-${nodeId}`}
          color={draftColor}
          prefixed
          onChange={handleColorChange}
          onBlur={commitHexColor}
          aria-label={`Custom color hex value for note ${nodeId}`}
          className="border-line bg-paper-raised text-ink focus-visible:outline-mineral h-7 w-24 rounded-sm border px-2 font-mono text-[11px] uppercase focus-visible:outline-2"
        />
      </div>
      <HexColorPicker
        color={draftColor}
        onChange={handleColorChange}
        onChangeEnd={commitColor}
        aria-label={`Custom color picker for note ${nodeId}`}
        className="note-react-colorful"
      />
    </Field>
  );
}

function noteForeground(hexColor: string) {
  const channels = hexColor.match(/[\da-f]{2}/gi)?.map((value) => Number.parseInt(value, 16) / 255);
  if (channels?.length !== 3) return "var(--color-ink)";
  const [red, green, blue] = channels.map((channel) => {
    const value = channel ?? 0;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
  const darkContrast = (luminance + 0.05) / 0.05;
  const lightContrast = 1.05 / (luminance + 0.05);
  return lightContrast > darkContrast ? "#FAF7EF" : "#18262B";
}

function PresetColorButton({
  preset,
  selected,
  onSelect,
}: {
  preset: (typeof NOTE_COLOR_PRESETS)[number];
  selected: boolean;
  onSelect: (color: string) => void;
}) {
  const handleClick = useCallback(() => onSelect(preset.color), [onSelect, preset.color]);
  const swatchStyle = useMemo(() => ({ backgroundColor: preset.color }), [preset.color]);
  const renderPresetButton: TooltipRender = useCallback(
    (props) => (
      <Button
        {...props}
        type="button"
        aria-label={`Set note color to ${preset.name}`}
        aria-pressed={selected}
        onClick={handleClick}
        size="icon"
        variant="ghost"
      >
        <span
          aria-hidden="true"
          className={cn(
            "border-ink/20 size-3/5 rounded-[inherit] border",
            selected && "ring-ink ring-1 ring-offset-1",
          )}
          style={swatchStyle}
        />
      </Button>
    ),
    [handleClick, preset.name, selected, swatchStyle],
  );
  return (
    <Tooltip>
      <TooltipTrigger render={renderPresetButton} />
      <TooltipContent>{preset.name}</TooltipContent>
    </Tooltip>
  );
}

const TONE_SWATCH_HEX: Record<NodeTone, string> = {
  paper: "#faf7ef",
  mineral: "#E5EFEC",
  clay: "#F3E4E1",
  citron: "#F1F0D5",
};

function ColorSection({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section>
      <h3 className="text-muted mb-1 text-[11px] font-medium">{title}</h3>
      <div className="flex flex-wrap gap-0.5">{children}</div>
    </section>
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
  const swatchStyle = useMemo(() => ({ backgroundColor: TONE_SWATCH_HEX[tone] }), [tone]);
  const renderToneButton: TooltipRender = useCallback(
    (props) => (
      <Button
        {...props}
        type="button"
        aria-label={`Set note tone to ${tone}`}
        aria-pressed={selected}
        onClick={handleClick}
        size="icon-sm"
        variant="ghost"
      >
        <span
          aria-hidden="true"
          className={cn(
            "border-ink/20 size-3/5 rounded-[inherit] border transition-transform",
            selected && "ring-ink ring-offset-paper-raised ring-1 ring-offset-1",
          )}
          style={swatchStyle}
        />
      </Button>
    ),
    [handleClick, selected, swatchStyle, tone],
  );

  return (
    <Tooltip>
      <TooltipTrigger render={renderToneButton} />
      <TooltipContent>Set note tone to {tone}</TooltipContent>
    </Tooltip>
  );
}

function SanitizedNoteContent({ content }: { content: string }) {
  const parsedContent = useMemo(() => parse(content), [content]);
  return <div className={NOTE_CONTENT_CLASS_NAME}>{parsedContent}</div>;
}
