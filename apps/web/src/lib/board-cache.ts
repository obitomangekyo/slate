import type { BoardMutation, CanvasEdge, CanvasNode, SlateDetail } from "@slate/shared";
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { api } from "#/lib/api";
import { boardSocket, SOCKET_EVENTS } from "#/lib/board-socket";

interface PendingBoardChange {
  key: string;
  slateId: string;
  actorId: string;
  nodeId: string;
  kind: "create" | "update" | "delete";
  node?: CanvasNode;
  before?: CanvasNode;
  version?: number;
  mutationId: string;
}

interface PendingBoardEdgeChange {
  key: string;
  slateId: string;
  actorId: string;
  kind: "create" | "update" | "delete";
  edgeId: string;
  edge?: CanvasEdge;
  label?: string | null;
  mutationId: string;
}

interface SlateCacheDatabase extends DBSchema {
  slates: { key: string; value: SlateDetail };
  pendingChanges: { key: string; value: PendingBoardChange };
  pendingEdges: { key: string; value: PendingBoardEdgeChange };
}

let databasePromise: Promise<IDBPDatabase<SlateCacheDatabase>> | undefined;
const boardCacheWrites = new Map<string, Promise<void>>();
const activeFlushes = new Map<string, Promise<CanvasNode[]>>();

function getDatabase() {
  databasePromise ??= openDB<SlateCacheDatabase>("slate-board", 2, {
    upgrade(database, oldVersion) {
      if (oldVersion < 1) {
        database.createObjectStore("slates", { keyPath: "id" });
        database.createObjectStore("pendingChanges", { keyPath: "key" });
      }
      if (oldVersion < 2) database.createObjectStore("pendingEdges", { keyPath: "key" });
    },
  });
  return databasePromise;
}

export async function cacheSlate(slate: SlateDetail) {
  await (await getDatabase()).put("slates", slate);
}

export async function loadCachedSlate(slateId: string) {
  return (await getDatabase()).get("slates", slateId);
}

export async function applyPendingBoardChanges(slate: SlateDetail, actorId: string | null) {
  if (!actorId) return slate;
  let pendingChanges: PendingBoardChange[];
  try {
    pendingChanges = (await (await getDatabase()).getAll("pendingChanges")).filter(
      (change) => change.slateId === slate.id && change.actorId === actorId,
    );
  } catch {
    return slate;
  }
  if (pendingChanges.length === 0) return slate;

  const nodes = new Map(slate.nodes.map((node) => [node.id, node]));
  let edges = slate.edges;
  for (const change of pendingChanges) {
    if (change.kind === "create" && change.node) {
      nodes.set(change.nodeId, change.node);
    } else if (change.kind === "update" && change.node) {
      // Keep another person's newer version in view; leave the conflict copy safely queued locally.
      if (nodes.get(change.nodeId)?.version === change.version) {
        nodes.set(change.nodeId, change.node);
      }
    } else if (change.kind === "delete") {
      if (nodes.get(change.nodeId)?.version === change.version) {
        nodes.delete(change.nodeId);
        edges = edges.filter(
          (edge) => edge.sourceNodeId !== change.nodeId && edge.targetNodeId !== change.nodeId,
        );
      }
    }
  }
  return { ...slate, nodes: [...nodes.values()], edges };
}

// Save the board locally before asking the server to store it, so a refresh can recover offline work.
export async function cacheBoardItems(slateId: string, nodes: CanvasNode[], edges: CanvasEdge[]) {
  const previousWrite = (boardCacheWrites.get(slateId) ?? Promise.resolve()).catch(() => {});
  const nextWrite = previousWrite.then(async () => {
    const database = await getDatabase();
    const slate = await database.get("slates", slateId);
    if (slate) await database.put("slates", { ...slate, nodes, edges });
  });
  boardCacheWrites.set(slateId, nextWrite);
  nextWrite.then(
    () => {
      if (boardCacheWrites.get(slateId) === nextWrite) boardCacheWrites.delete(slateId);
    },
    () => {
      if (boardCacheWrites.get(slateId) === nextWrite) boardCacheWrites.delete(slateId);
    },
  );
  await nextWrite;
}

export async function queueBoardChange(
  change: Omit<PendingBoardChange, "key" | "mutationId"> & { mutationId?: string },
) {
  const database = await getDatabase();
  const transaction = database.transaction("pendingChanges", "readwrite");
  const key = `${change.actorId}:${change.slateId}:${change.nodeId}`;
  const existing = await transaction.store.get(key);
  // Keep one pending change per note so repeated offline edits do not pile up.
  const mutationId = existing?.mutationId ?? change.mutationId ?? createMutationId();

  // A note created and edited offline is still one create request when it reconnects.
  if (change.kind === "delete" && existing?.kind === "create") {
    await transaction.store.delete(key);
    await transaction.done;
    return null;
  } else if (existing?.kind === "create" && change.node) {
    await transaction.store.put({ ...existing, node: change.node });
  } else if (existing?.kind === "update" && change.kind === "update" && change.node) {
    const before = existing.before ?? change.before;
    const update = { ...change, key, mutationId, ...(before && { before }) };
    // If the note is back where it started, there is nothing left for the server to save.
    if (!getNodeChanges(update.node, update.before)) await transaction.store.delete(key);
    else await transaction.store.put(update);
  } else {
    await transaction.store.put({ ...change, key, mutationId });
  }
  await transaction.done;
  return database.get("pendingChanges", key);
}

function createMutationId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function getNodeChanges(node?: CanvasNode, before?: CanvasNode) {
  if (!node) return null;
  const changes = {
    ...(node.content !== before?.content && { content: node.content }),
    ...(node.tone !== before?.tone && { tone: node.tone }),
    ...(node.color !== before?.color && { color: node.color ?? null }),
    ...((node.position.x !== before?.position.x || node.position.y !== before?.position.y) && {
      position: node.position,
    }),
    ...((node.dimensions.width !== before?.dimensions.width ||
      node.dimensions.height !== before?.dimensions.height) && { dimensions: node.dimensions }),
  };
  return Object.keys(changes).length > 0 ? changes : null;
}

async function removeQueuedChange(key: string) {
  try {
    await (await getDatabase()).delete("pendingChanges", key);
  } catch {
    // The server remains authoritative even if browser storage became unavailable mid-session.
  }
}

async function sendQueuedChange(change: PendingBoardChange) {
  // Older saved queues may not have an ID yet, so give them one before the first retry.
  const mutationId = change.mutationId ?? createMutationId();
  if (change.mutationId !== mutationId) {
    change = { ...change, mutationId };
    await (await getDatabase()).put("pendingChanges", change);
  }
  const body = {
    mutationId,
    kind: change.kind,
    ...(change.kind === "create" && { node: change.node }),
    ...(change.kind === "update" && {
      nodeId: change.nodeId,
      version: change.version,
      changes: getNodeChanges(change.node, change.before) ?? {},
    }),
    ...(change.kind === "delete" && { nodeId: change.nodeId, version: change.version }),
  };
  if (change.kind === "update" && !getNodeChanges(change.node, change.before)) {
    await removeQueuedChange(change.key);
    return null;
  }
  let nodeChange: Extract<BoardMutation, { entity: "node" }>["change"];
  if (change.kind === "create") {
    if (!change.node) throw new Error("The queued note is missing its content.");
    nodeChange = { kind: "create", node: change.node } as typeof nodeChange;
  } else if (change.kind === "update") {
    const changes = getNodeChanges(change.node, change.before);
    if (!changes) {
      await removeQueuedChange(change.key);
      return null;
    }
    if (change.version === undefined) throw new Error("The queued note is missing its version.");
    nodeChange = {
      kind: "update",
      nodeId: change.nodeId,
      version: change.version,
      changes,
    } as typeof nodeChange;
  } else {
    if (change.version === undefined) throw new Error("The queued note is missing its version.");
    nodeChange = {
      kind: "delete",
      nodeId: change.nodeId,
      version: change.version,
    } as typeof nodeChange;
  }
  const socketMutation: BoardMutation = { entity: "node", mutationId, change: nodeChange };
  const response = await sendMutation(change.slateId, socketMutation, () =>
    api.post(`/boards/${change.slateId}/changes`, body),
  );
  await removeQueuedChange(change.key);

  if (change.kind === "create") {
    const saved = response.data?.data?.node as CanvasNode | undefined;
    if (saved) return saved;
  }
  if (change.kind === "update") {
    const saved = response.data?.data as { version?: number; updatedAt?: string } | undefined;
    if (saved && change.node) {
      return {
        ...change.node,
        version: saved.version ?? change.node.version,
        updatedAt: saved.updatedAt ?? change.node.updatedAt,
      } satisfies CanvasNode;
    }
  }
  return null;
}

// Replay saved work in order after reconnecting; a version conflict keeps the change queued for review.
export function flushQueuedBoardChanges(slateId: string, actorId: string) {
  const key = `${actorId}:${slateId}`;
  const currentFlush = activeFlushes.get(key);
  if (currentFlush) return currentFlush;

  const flush = replayQueuedBoardChanges(slateId, actorId);
  activeFlushes.set(key, flush);
  const clearFlush = () => {
    if (activeFlushes.get(key) === flush) activeFlushes.delete(key);
  };
  flush.then(clearFlush, clearFlush);
  return flush;
}

async function replayQueuedBoardChanges(slateId: string, actorId: string) {
  const database = await getDatabase();
  const changes = (await database.getAll("pendingChanges"))
    .filter((change) => change.slateId === slateId && change.actorId === actorId)
    .sort((first, second) => first.key.localeCompare(second.key));
  const results = await Promise.all(changes.map((change) => sendQueuedChange(change)));
  return results.filter((node): node is CanvasNode => node !== null);
}

export async function sendBoardChange(
  change: Omit<PendingBoardChange, "key" | "mutationId"> & { mutationId?: string },
) {
  const nextChange = { ...change, mutationId: change.mutationId ?? createMutationId() };
  try {
    const queued = await queueBoardChange(nextChange);
    if (!queued) return null;
    return sendQueuedChange(queued);
  } catch {
    // Keep the online editing path available if the browser blocks IndexedDB.
    return sendQueuedChange({
      ...nextChange,
      key: `${nextChange.actorId}:${nextChange.slateId}:${nextChange.nodeId}`,
    });
  }
}

export async function sendBoardEdgeChange(
  change: Omit<PendingBoardEdgeChange, "key" | "mutationId"> & { mutationId?: string },
) {
  const database = await getDatabase();
  const key = `${change.actorId}:${change.slateId}:${change.edgeId}`;
  const existing = await database.get("pendingEdges", key);
  if (existing?.kind === "create" && change.kind === "delete") {
    // If the connection never reached the server, cancel both actions locally.
    await database.delete("pendingEdges", key);
    return;
  }
  if (existing?.kind === "create" && change.kind === "update" && existing.edge) {
    // Fold a rename into the unsent create so the server receives the latest version once.
    const edge = { ...existing.edge };
    if (change.label) edge.label = change.label;
    else delete edge.label;
    change = {
      slateId: change.slateId,
      actorId: change.actorId,
      edgeId: change.edgeId,
      kind: "create",
      edge,
      mutationId: existing.mutationId,
    };
  }
  const queued: PendingBoardEdgeChange = {
    ...change,
    mutationId: existing?.mutationId ?? change.mutationId ?? createMutationId(),
    key,
  };
  await database.put("pendingEdges", queued);
  return sendQueuedEdgeChange(queued);
}

async function sendQueuedEdgeChange(change: PendingBoardEdgeChange) {
  const mutationId = change.mutationId ?? createMutationId();
  if (change.mutationId !== mutationId) {
    change = { ...change, mutationId };
    await (await getDatabase()).put("pendingEdges", change);
  }
  const body = {
    mutationId,
    kind: change.kind,
    edgeId: change.edgeId,
    ...(change.edge && { edge: change.edge }),
    ...(change.kind === "update" && { label: change.label ?? null }),
  };
  let edgeChange: Extract<BoardMutation, { entity: "edge" }>["change"];
  if (change.kind === "create") {
    if (!change.edge) throw new Error("The queued connection is missing its endpoints.");
    edgeChange = { kind: "create", edge: change.edge };
  } else if (change.kind === "update") {
    edgeChange = { kind: "update", edgeId: change.edgeId, label: change.label ?? null };
  } else {
    edgeChange = { kind: "delete", edgeId: change.edgeId };
  }
  const socketMutation: BoardMutation = { entity: "edge", mutationId, change: edgeChange };
  const response = await sendMutation(change.slateId, socketMutation, () =>
    api.post(`/boards/${change.slateId}/edges`, body),
  );
  await removeQueuedEdgeChange(change.key);
  return response.data?.data?.edge as CanvasEdge | undefined;
}

async function sendMutation<T>(
  slateId: string,
  mutation: BoardMutation,
  fallback: () => Promise<T>,
): Promise<T> {
  if (boardSocket.connected) {
    try {
      // Wait for the live board to confirm the save before trying the HTTP path.
      const acknowledgement = await boardSocket
        .timeout(5_000)
        .emitWithAck(SOCKET_EVENTS.BOARD_MUTATION, { slateId, mutation });
      if (acknowledgement.ok) return { data: { data: acknowledgement.data } } as unknown as T;
      if (acknowledgement.error.status && acknowledgement.error.status < 500)
        throw Object.assign(new Error(acknowledgement.error.message), {
          deterministic: true,
          status: acknowledgement.error.status,
        });
    } catch (error) {
      if (error && typeof error === "object" && "deterministic" in error) throw error;
      // The server may have saved it despite the timeout, so HTTP reuses this ID to avoid saving it twice.
    }
  }
  return fallback();
}

async function removeQueuedEdgeChange(key: string) {
  try {
    await (await getDatabase()).delete("pendingEdges", key);
  } catch {
    // A successfully saved edge remains authoritative even if local cleanup fails.
  }
}

export async function flushQueuedBoardEdgeChanges(slateId: string, actorId: string) {
  const changes = (await (await getDatabase()).getAll("pendingEdges")).filter(
    (change) => change.slateId === slateId && change.actorId === actorId,
  );
  await Promise.all(changes.map(sendQueuedEdgeChange));
}

export async function cancelQueuedBoardEdgeChange(
  slateId: string,
  actorId: string,
  edgeId: string,
) {
  const key = `${actorId}:${slateId}:${edgeId}`;
  await (await getDatabase()).delete("pendingEdges", key);
}
