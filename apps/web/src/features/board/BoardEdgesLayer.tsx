import type { CanvasEdge, CanvasNode } from "@slate/shared";
import { MAX_EDGE_LABEL_LENGTH } from "@slate/shared";
import { Trash } from "iconoir-react";
import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useMemo,
} from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "#/components/ui/input-group";
import { buildDraftEdgePath, type RoutedEdge, routeBoardEdges } from "./edgeGeometry";
import { useBoardStore } from "./useBoardStore";

const SVG_POINTER_NONE = { pointerEvents: "none" } satisfies CSSProperties;
const SVG_EDGE_HIT_STYLE = { pointerEvents: "stroke", cursor: "pointer" } satisfies CSSProperties;
const SVG_POINTER_AUTO = { pointerEvents: "auto" } satisfies CSSProperties;
const SVG_OVERFLOW_VISIBLE = { overflow: "visible" } satisfies CSSProperties;

export function BoardEdgesLayer({
  draftCursorWorld,
  canEdit,
}: {
  draftCursorWorld: { x: number; y: number } | null;
  canEdit: boolean;
}) {
  const nodes = useBoardStore((state) => state.nodes);
  const edges = useBoardStore((state) => state.edges);
  const selectedEdgeId = useBoardStore((state) => state.selectedEdgeId);
  const pendingEdgeSourceId = useBoardStore((state) => state.pendingEdgeSourceId);
  const sourceDraft = pendingEdgeSourceId ? nodes[pendingEdgeSourceId] : undefined;
  // Recalculate when notes move, resize, or connections change so lines keep avoiding notes.
  const routes = useMemo(
    () => routeBoardEdges(Object.values(nodes), Object.values(edges)),
    [edges, nodes],
  );

  // Lines share the moving layer with notes, and their invisible wide stroke makes them easier to click.
  return (
    <svg
      aria-label="Note connections"
      className="absolute top-0 left-0 overflow-visible"
      width="1"
      height="1"
      style={SVG_POINTER_NONE}
    >
      <defs>
        <marker
          id="slate-edge-arrow"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--color-mineral, #54776e)" />
        </marker>
        <marker
          id="slate-edge-arrow-selected"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto"
        >
          <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--color-clay, #ce684b)" />
        </marker>
      </defs>
      {Object.values(edges).map((edge) => {
        const source = nodes[edge.sourceNodeId];
        const target = nodes[edge.targetNodeId];
        const route = routes.get(edge.id);
        if (!source || !target || !route) return null;
        return (
          <BoardEdgeItem
            key={edge.id}
            edge={edge}
            source={source}
            target={target}
            route={route}
            selected={selectedEdgeId === edge.id}
            canEdit={canEdit}
          />
        );
      })}
      {sourceDraft && draftCursorWorld && (
        <path
          d={buildDraftEdgePath(sourceDraft, draftCursorWorld).d}
          fill="none"
          stroke="var(--color-clay, #ce684b)"
          strokeWidth="2"
          strokeDasharray="6 5"
          markerEnd="url(#slate-edge-arrow-selected)"
          style={SVG_POINTER_NONE}
        />
      )}
    </svg>
  );
}

const stopPointerPropagation = (event: PointerEvent<HTMLFieldSetElement>) =>
  event.stopPropagation();

function BoardEdgeItem({
  edge,
  source,
  target,
  route,
  selected,
  canEdit,
}: {
  edge: CanvasEdge;
  source: CanvasNode;
  target: CanvasNode;
  route: RoutedEdge;
  selected: boolean;
  canEdit: boolean;
}) {
  const selectEdge = useBoardStore((state) => state.selectEdge);
  const updateEdgeLabel = useBoardStore((state) => state.updateEdgeLabel);
  const deleteEdge = useBoardStore((state) => state.deleteEdge);
  const handleSelect = useCallback(() => selectEdge(edge.id), [edge.id, selectEdge]);
  const handleDelete = useCallback(() => deleteEdge(edge.id), [deleteEdge, edge.id]);
  const handleLabelBlur = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      updateEdgeLabel(edge.id, event.currentTarget.value || undefined);
    },
    [edge.id, updateEdgeLabel],
  );
  const handleLabelKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
  }, []);
  const handlePointerDown = useCallback(
    (event: PointerEvent<SVGPathElement>) => {
      event.stopPropagation();
      selectEdge(edge.id);
    },
    [edge.id, selectEdge],
  );
  const connectionLabel = `Select connection from ${source.content.replace(/<[^>]*>/g, "").trim() || "note"} to ${target.content.replace(/<[^>]*>/g, "").trim() || "note"}`;
  const { d, label } = route;

  return (
    <g>
      <path
        data-board-edge
        d={d}
        fill="none"
        stroke="transparent"
        strokeWidth="18"
        style={SVG_EDGE_HIT_STYLE}
        onPointerDown={handlePointerDown}
      />
      {/* The clear, wide stroke makes a thin visible line easier to click. */}
      <path
        d={d}
        fill="none"
        stroke={selected ? "var(--color-clay, #ce684b)" : "var(--color-mineral, #54776e)"}
        strokeWidth={selected ? 2.5 : 2}
        markerEnd={selected ? "url(#slate-edge-arrow-selected)" : "url(#slate-edge-arrow)"}
        style={SVG_POINTER_NONE}
      />
      <foreignObject
        x={label.x - 10}
        y={label.y - 10}
        width="20"
        height="20"
        style={SVG_POINTER_AUTO}
      >
        <button
          type="button"
          aria-label={connectionLabel}
          onClick={handleSelect}
          className="focus-visible:ring-mineral size-5 rounded-full bg-transparent outline-none focus-visible:ring-2"
        />
      </foreignObject>
      {edge.label && (!selected || !canEdit) && (
        <foreignObject
          x={label.x - 90}
          y={label.y - 14}
          width="180"
          height="28"
          style={SVG_POINTER_AUTO}
        >
          {/* This paper badge keeps the words readable where a line passes underneath. */}
          <span
            title={edge.label}
            className="border-line bg-paper-raised/95 text-ink pointer-events-auto mx-auto block w-fit max-w-full truncate rounded-xs border px-2 py-1 text-xs leading-4 shadow-sm"
          >
            {edge.label}
          </span>
        </foreignObject>
      )}
      {selected && canEdit && (
        <foreignObject
          x={label.x - 122}
          y={label.y - 18}
          width="244"
          height="36"
          style={SVG_OVERFLOW_VISIBLE}
        >
          <InputGroup
            className="border-line bg-paper-raised pointer-events-auto w-full shadow-md"
            onPointerDown={stopPointerPropagation}
          >
            <InputGroupInput
              aria-label="Connection label"
              defaultValue={edge.label ?? ""}
              maxLength={MAX_EDGE_LABEL_LENGTH}
              placeholder="Add a label"
              onBlur={handleLabelBlur}
              onKeyDown={handleLabelKeyDown}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                type="button"
                size="icon-xs"
                aria-label="Delete connection"
                onClick={handleDelete}
              >
                <Trash aria-hidden="true" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </foreignObject>
      )}
    </g>
  );
}
