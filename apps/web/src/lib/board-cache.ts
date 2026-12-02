import type { CanvasEdge, CanvasNode, SlateDetail } from "@slate/shared";
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { api } from "#/lib/api";

interface PendingBoardChange {
  key: string;
  slateId: string;
  actorId: string;
  nodeId: string;
  kind: "create" | "update" | "delete";
  node?: CanvasNode;
  before?: CanvasNode;
  version?: number;
}

interface SlateCacheDatabase extends DBSchema {
  slates: { key: string; value: SlateDetail };
  pendingChanges: { key: string; value: PendingBoardChange };
}

let databasePromise: Promise<IDBPDatabase<SlateCacheDatabase>> | undefined;
const boardCacheWrites = new Map<string, Promise<void>>();
const activeFlushes = new Map<string, Promise<CanvasNode[]>>();

function getDatabase() {
  databasePromise ??= openDB<SlateCacheDatabase>("slate-board", 1, {
    upgrade(database) {
      database.createObjectStore("slates", { keyPath: "id" });
      database.createObjectStore("pendingChanges", { keyPath: "key" });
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

export async function queueBoardChange(change: Omit<PendingBoardChange, "key">) {
  const database = await getDatabase();
  const transaction = database.transaction("pendingChanges", "readwrite");
  const key = `${change.actorId}:${change.slateId}:${change.nodeId}`;
  const existing = await transaction.store.get(key);

  // A note created and edited offline is still one create request when it reconnects.
  if (change.kind === "delete" && existing?.kind === "create") {
    await transaction.store.delete(key);
    await transaction.done;
    return null;
  } else if (existing?.kind === "create" && change.node) {
    await transaction.store.put({ ...existing, node: change.node });
  } else if (existing?.kind === "update" && change.kind === "update" && change.node) {
    const before = existing.before ?? change.before;
    await transaction.store.put({
      ...change,
      key,
      ...(before && { before }),
    });
  } else {
    await transaction.store.put({ ...change, key });
  }
  await transaction.done;
  return database.get("pendingChanges", key);
}

async function removeQueuedChange(key: string) {
  try {
    await (await getDatabase()).delete("pendingChanges", key);
  } catch {
    // The server remains authoritative even if browser storage became unavailable mid-session.
  }
}

async function sendQueuedChange(change: PendingBoardChange) {
  const response = await api.post(`/boards/${change.slateId}/changes`, {
    kind: change.kind,
    ...(change.kind === "create" && { node: change.node }),
    ...(change.kind === "update" && {
      nodeId: change.nodeId,
      version: change.version,
      changes: {
        ...(change.node?.content !== change.before?.content && { content: change.node?.content }),
        ...(change.node?.tone !== change.before?.tone && { tone: change.node?.tone }),
        ...((change.node?.position.x !== change.before?.position.x ||
          change.node?.position.y !== change.before?.position.y) && {
          position: change.node?.position,
        }),
        ...((change.node?.dimensions.width !== change.before?.dimensions.width ||
          change.node?.dimensions.height !== change.before?.dimensions.height) && {
          dimensions: change.node?.dimensions,
        }),
      },
    }),
    ...(change.kind === "delete" && { nodeId: change.nodeId, version: change.version }),
  });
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

export async function sendBoardChange(change: Omit<PendingBoardChange, "key">) {
  try {
    const queued = await queueBoardChange(change);
    if (!queued) return null;
    return sendQueuedChange(queued);
  } catch {
    // Keep the online editing path available if the browser blocks IndexedDB.
    return sendQueuedChange({
      ...change,
      key: `${change.actorId}:${change.slateId}:${change.nodeId}`,
    });
  }
}
