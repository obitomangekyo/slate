import type { Point, SlateEdge, SlateNoteNode } from "@slate/shared";

type Rect = { minX: number; minY: number; maxX: number; maxY: number };
export type RoutedEdge = { d: string; label: Point; points: Point[] };

const NOTE_CLEARANCE = 22;
const CORNER_RADIUS = 18;
const CROSSING_COST = 900;
const BEND_COST = 18;

// Give the line a little breathing room so it does not scrape the note's edge.
function nodeRect(node: SlateNoteNode): Rect {
  return {
    minX: node.position.x,
    minY: node.position.y,
    maxX: node.position.x + node.dimensions.width,
    maxY: node.position.y + node.dimensions.height,
  };
}

function center(rect: Rect): Point {
  return { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 };
}

function expand(rect: Rect, amount: number): Rect {
  return {
    minX: rect.minX - amount,
    minY: rect.minY - amount,
    maxX: rect.maxX + amount,
    maxY: rect.maxY + amount,
  };
}

function anchors(rect: Rect) {
  const middle = center(rect);
  // Try all four sides; the clearest route may leave a note from an unexpected side.
  return [
    {
      point: { x: rect.maxX, y: middle.y },
      outside: { x: rect.maxX + NOTE_CLEARANCE, y: middle.y },
    },
    {
      point: { x: rect.minX, y: middle.y },
      outside: { x: rect.minX - NOTE_CLEARANCE, y: middle.y },
    },
    {
      point: { x: middle.x, y: rect.maxY },
      outside: { x: middle.x, y: rect.maxY + NOTE_CLEARANCE },
    },
    {
      point: { x: middle.x, y: rect.minY },
      outside: { x: middle.x, y: rect.minY - NOTE_CLEARANCE },
    },
  ];
}

function distance(a: Point, b: Point) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function segmentBlocked(a: Point, b: Point, rect: Rect) {
  // Liang–Barsky clipping detects even very narrow intersections. Boundary contact is allowed.
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let low = 0;
  let high = 1;
  const boundaries: [number, number][] = [
    [-dx, a.x - rect.minX],
    [dx, rect.maxX - a.x],
    [-dy, a.y - rect.minY],
    [dy, rect.maxY - a.y],
  ];
  for (const [p, q] of boundaries) {
    if (p === 0) {
      if (q <= 0) return false;
      continue;
    }
    const ratio = q / p;
    if (p < 0) low = Math.max(low, ratio);
    else high = Math.min(high, ratio);
    if (low >= high) return false;
  }
  const middle = (low + high) / 2;
  const x = a.x + dx * middle;
  const y = a.y + dy * middle;
  return x > rect.minX && x < rect.maxX && y > rect.minY && y < rect.maxY;
}

function intersects(a: Point, b: Point, c: Point, d: Point) {
  const cross = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);
  return abC * abD < 0 && cdA * cdB < 0;
}

function segmentCrossings(a: Point, b: Point, priorRoutes: Point[][]) {
  let count = 0;
  for (const route of priorRoutes) {
    for (let index = 1; index < route.length; index += 1) {
      const previous = route[index - 1];
      const current = route[index];
      if (previous && current && intersects(a, b, previous, current)) count += 1;
    }
  }
  return count;
}

function shortestVisiblePath(start: Point, end: Point, obstacles: Rect[], priorRoutes: Point[][]) {
  // Treat each safe corner as a possible turn, then find the cheapest route between them.
  const corners = obstacles.flatMap((rect) => [
    { x: rect.minX - CORNER_RADIUS - 2, y: rect.minY - CORNER_RADIUS - 2 },
    { x: rect.maxX + CORNER_RADIUS + 2, y: rect.minY - CORNER_RADIUS - 2 },
    { x: rect.maxX + CORNER_RADIUS + 2, y: rect.maxY + CORNER_RADIUS + 2 },
    { x: rect.minX - CORNER_RADIUS - 2, y: rect.maxY + CORNER_RADIUS + 2 },
  ]);
  const points = [start, end, ...corners];
  const costs = new Float64Array(points.length).fill(Number.POSITIVE_INFINITY);
  const previous = new Int32Array(points.length).fill(-1);
  const visited = new Uint8Array(points.length);
  costs[0] = 0;

  for (let iteration = 0; iteration < points.length; iteration += 1) {
    let current = -1;
    for (let index = 0; index < points.length; index += 1) {
      const cost = costs[index];
      const currentCost = current >= 0 ? costs[current] : undefined;
      if (
        cost !== undefined &&
        !visited[index] &&
        (currentCost === undefined || cost < currentCost)
      )
        current = index;
    }
    if (current < 0 || !Number.isFinite(costs[current])) break;
    if (current === 1) break;
    visited[current] = 1;

    for (let next = 0; next < points.length; next += 1) {
      if (next === current || visited[next]) continue;
      const from = points[current];
      const to = points[next];
      const currentCost = costs[current];
      const nextCost = costs[next];
      if (!from || !to || currentCost === undefined || nextCost === undefined) continue;
      if (obstacles.some((obstacle) => segmentBlocked(from, to, obstacle))) continue;
      // Long detours and routes that cross earlier lines both get a higher cost.
      const segmentCost =
        distance(from, to) + CROSSING_COST * segmentCrossings(from, to, priorRoutes);
      const candidateCost = currentCost + segmentCost;
      if (candidateCost < nextCost) {
        costs[next] = candidateCost;
        previous[next] = current;
      }
    }
  }

  const endCost = costs[1];
  if (endCost === undefined || !Number.isFinite(endCost)) return [start, end];
  const indices = [1];
  while (indices[0] !== 0) {
    const currentIndex = indices[0];
    if (currentIndex === undefined) return [start, end];
    const parent = previous[currentIndex];
    if (parent === undefined || parent < 0) return [start, end];
    indices.unshift(parent);
  }
  const path = indices.flatMap((index) => {
    const point = points[index];
    return point ? [point] : [];
  });
  return path.length === indices.length ? path : [start, end];
}

function countBends(points: Point[]) {
  let bends = 0;
  for (let index = 1; index < points.length - 1; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const c = points[index + 1];
    if (!a || !b || !c) continue;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) > 0.5) bends += 1;
  }
  return bends;
}

function routeFor(
  source: SlateNoteNode,
  target: SlateNoteNode,
  obstacles: Rect[],
  priorRoutes: Point[][],
): RoutedEdge {
  const sourceRect = nodeRect(source);
  const targetRect = nodeRect(target);
  let best: { points: Point[]; cost: number } | null = null;

  // Compare every pair of note sides and keep the one that avoids the most clutter.
  for (const sourceAnchor of anchors(sourceRect)) {
    for (const targetAnchor of anchors(targetRect)) {
      if (obstacles.some((rect) => segmentBlocked(sourceAnchor.point, sourceAnchor.outside, rect)))
        continue;
      if (obstacles.some((rect) => segmentBlocked(targetAnchor.point, targetAnchor.outside, rect)))
        continue;
      const middle = shortestVisiblePath(
        sourceAnchor.outside,
        targetAnchor.outside,
        obstacles,
        priorRoutes,
      );
      const points = [sourceAnchor.point, ...middle, targetAnchor.point];
      let length = 0;
      let crossings = 0;
      for (let index = 1; index < points.length; index += 1) {
        const from = points[index - 1];
        const to = points[index];
        if (!from || !to) continue;
        length += distance(from, to);
        crossings += segmentCrossings(from, to, priorRoutes);
      }
      const cost = length + BEND_COST * countBends(points) + CROSSING_COST * crossings;
      if (!best || cost < best.cost) best = { points, cost };
    }
  }

  const points = best?.points ?? [center(sourceRect), center(targetRect)];
  return smoothRoute(points);
}

function smoothRoute(points: Point[]): RoutedEdge {
  const distinctPoints = points.filter((point, index) => {
    if (index === 0) return true;
    const previous = points[index - 1];
    return previous !== undefined && distance(point, previous) > 0.1;
  });
  const routePoints = distinctPoints.length > 0 ? distinctPoints : [{ x: 0, y: 0 }];
  const first = routePoints[0];
  if (!first) return { d: "", label: { x: 0, y: 0 }, points: [] };
  // Leave extra space around turns so rounding the corners does not cut through a note.
  const path: string[] = [`M ${first.x} ${first.y}`];
  let longest: { length: number; midpoint: Point } = { length: 0, midpoint: first };
  for (let index = 1; index < routePoints.length; index += 1) {
    const previous = routePoints[index - 1];
    const current = routePoints[index];
    if (!previous || !current) continue;
    const length = distance(previous, current);
    if (length > longest.length) {
      longest = {
        length,
        midpoint: { x: (previous.x + current.x) / 2, y: (previous.y + current.y) / 2 },
      };
    }
    if (index === routePoints.length - 1) {
      path.push(`L ${current.x} ${current.y}`);
      continue;
    }
    const next = routePoints[index + 1];
    if (!next) continue;
    const nextLength = distance(current, next);
    const radius = Math.min(CORNER_RADIUS, length * 0.35, nextLength * 0.35);
    const inDir = { x: (current.x - previous.x) / length, y: (current.y - previous.y) / length };
    const outDir = { x: (next.x - current.x) / nextLength, y: (next.y - current.y) / nextLength };
    const before = { x: current.x - inDir.x * radius, y: current.y - inDir.y * radius };
    const after = { x: current.x + outDir.x * radius, y: current.y + outDir.y * radius };
    path.push(`L ${before.x} ${before.y}`);
    path.push(
      "C " +
        (before.x + inDir.x * radius * 0.55) +
        " " +
        (before.y + inDir.y * radius * 0.55) +
        ", " +
        (after.x - outDir.x * radius * 0.55) +
        " " +
        (after.y - outDir.y * radius * 0.55) +
        ", " +
        after.x +
        " " +
        after.y,
    );
  }
  return { d: path.join(" "), label: longest.midpoint, points: routePoints };
}

export function routeSlateEdges(nodes: SlateNoteNode[], edges: SlateEdge[]) {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const routes = new Map<string, RoutedEdge>();
  const priorRoutes: Point[][] = [];
  // A fixed order keeps routes from jumping around between renders.
  const orderedEdges = [...edges].sort((a, b) => a.id.localeCompare(b.id));
  for (const edge of orderedEdges) {
    const source = nodeById.get(edge.sourceNodeId);
    const target = nodeById.get(edge.targetNodeId);
    if (!source || !target) continue;
    const obstacles = nodes
      .filter((node) => node.id !== source.id && node.id !== target.id)
      .map((node) => expand(nodeRect(node), NOTE_CLEARANCE));
    const route = routeFor(source, target, obstacles, priorRoutes);
    routes.set(edge.id, route);
    priorRoutes.push(route.points);
  }
  return routes;
}

export function buildDraftEdgePath(source: SlateNoteNode, cursor: Point) {
  const from = center(nodeRect(source));
  const bend = Math.max(36, Math.abs(cursor.x - from.x) * 0.4, Math.abs(cursor.y - from.y) * 0.4);
  const horizontal = Math.abs(cursor.x - from.x) >= Math.abs(cursor.y - from.y);
  const direction = horizontal
    ? Math.sign(cursor.x - from.x) || 1
    : Math.sign(cursor.y - from.y) || 1;
  const start = horizontal
    ? {
        x: direction > 0 ? source.position.x + source.dimensions.width : source.position.x,
        y: from.y,
      }
    : {
        x: from.x,
        y: direction > 0 ? source.position.y + source.dimensions.height : source.position.y,
      };
  const controlA = horizontal
    ? { x: start.x + direction * bend, y: start.y }
    : { x: start.x, y: start.y + direction * bend };
  const controlB = horizontal
    ? { x: cursor.x - direction * bend, y: cursor.y }
    : { x: cursor.x, y: cursor.y - direction * bend };
  return {
    d: `M ${start.x} ${start.y} C ${controlA.x} ${controlA.y}, ${controlB.x} ${controlB.y}, ${cursor.x} ${cursor.y}`,
  };
}
