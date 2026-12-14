import type { SlateNoteNode } from "@slate/shared";
import type { WorldRect } from "#/types/slate";

// Keep a note mounted if any part of its rectangle overlaps the visible area.
export function isNodeWithinBounds(node: SlateNoteNode, bounds?: WorldRect): boolean {
  const nodeMinX = node.position.x;
  const nodeMinY = node.position.y;
  const nodeMaxX = nodeMinX + node.dimensions.width;
  const nodeMaxY = nodeMinY + node.dimensions.height;

  if (!bounds) return true;

  return (
    nodeMaxX >= bounds.minX &&
    nodeMinX <= bounds.maxX &&
    nodeMaxY >= bounds.minY &&
    nodeMinY <= bounds.maxY
  );
}
