import {
  type ApiSuccessResponse,
  type SlateDetail,
  type SlateEdge,
  type SlateMutation,
  type SlateMutationResult,
  type SlateNoteNode,
  SlateNoteNodeSchema,
} from "@slate/shared";
import { type DBSchema, deleteDB, type IDBPDatabase, openDB } from "idb";
import { api } from "#/lib/api";
import { SOCKET_EVENTS, slateSocket } from "#/lib/slate-socket";

interface PendingSlateChange {
  key: string;
  slateId: string;
  actorId: string;
  nodeId: string;
  kind: "create" | "update" | "delete";
  node?: SlateNoteNode;
  before?: SlateNoteNode;
  version?: number;
  mutationId: string;
}

interface PendingSlateEdgeChange {
  key: string;
  slateId: string;
  actorId: string;
  kind: "create" | "update" | "delete";
  edgeId: string;
  edge?: SlateEdge;
  label?: string | null;
  mutationId: string;
}

interface SlateCacheDatabase extends DBSchema {
  slates: { key: string; value: SlateDetail };
  pendingChanges: { key: string; value: PendingSlateChange };
  pendingEdges: { key: string; value: PendingSlateEdgeChange };
}

let databasePromise: Promise<IDBPDatabase<SlateCacheDatabase>> | undefined;
const slateCacheWrites = new Map<string, Promise<void>>();
const activeFlushes = new Map<string, Promise<SlateNoteNode[]>>();
const LEGACY_DATABASE_NAME = "slate-board-v3";

function getDatabase() {
  databasePromise ??= openDB<SlateCacheDatabase>("slate-v3", 1, {
    upgrade(database) {
      database.createObjectStore("slates", { keyPath: "id" });
      database.createObjectStore("pendingChanges", { keyPath: "key" });
      database.createObjectStore("pendingEdges", { keyPath: "key" });
    },
  }).then(async (database) => {
    await migrateLegacyDatabase(database);
    return database;
  });
  return databasePromise;
}

async function migrateLegacyDatabase(database: IDBPDatabase<SlateCacheDatabase>) {
  try {
    const legacy = await openDB<SlateCacheDatabase>(LEGACY_DATABASE_NAME);
    const [slates, pendingChanges, pendingEdges] = await Promise.all([
      legacy.getAll("slates"),
      legacy.getAll("pendingChanges"),
      legacy.getAll("pendingEdges"),
    ]);
    legacy.close();

    const transaction = database.transaction(
      ["slates", "pendingChanges", "pendingEdges"],
      "readwrite",
    );
    await Promise.all([
      ...slates.map((slate) => transaction.objectStore("slates").put(slate)),
      ...pendingChanges.map((change) => transaction.objectStore("pendingChanges").put(change)),
      ...pendingEdges.map((change) => transaction.objectStore("pendingEdges").put(change)),
    ]);
    await transaction.done;
    await deleteDB(LEGACY_DATABASE_NAME);
  } catch {
    // Storage may be unavailable or the legacy database may not exist.
  }
}

export async function cacheSlate(slate: SlateDetail) {
  await (await getDatabase()).put("slates", slate);
}

export async function loadCachedSlate(slateId: string) {
  return (await getDatabase()).get("slates", slateId);
}

export async function applyPendingSlateChanges(slate: SlateDetail, actorId: string | null) {
  if (!actorId) return slate;
  let pendingChanges: PendingSlateChange[];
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

// Save the slate locally before asking the server to store it, so a refresh can recover offline work.
export async function cacheSlateItems(slateId: string, nodes: SlateNoteNode[], edges: SlateEdge[]) {
  const previousWrite = (slateCacheWrites.get(slateId) ?? Promise.resolve()).catch(() => {});
  const nextWrite = previousWrite.then(async () => {
    const database = await getDatabase();
    const slate = await database.get("slates", slateId);
    if (slate) {
      const otherNodes = slate.nodes.filter((node) => !SlateNoteNodeSchema.safeParse(node).success);
      await database.put("slates", {
        ...slate,
        nodes: [...otherNodes, ...nodes],
        edges,
      });
    }
  });
  slateCacheWrites.set(slateId, nextWrite);
  nextWrite.then(
    () => {
      if (slateCacheWrites.get(slateId) === nextWrite) slateCacheWrites.delete(slateId);
    },
    () => {
      if (slateCacheWrites.get(slateId) === nextWrite) slateCacheWrites.delete(slateId);
    },
  );
  await nextWrite;
}

export async function queueSlateChange(
  change: Omit<PendingSlateChange, "key" | "mutationId"> & { mutationId?: string },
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

function getNodeChanges(node?: SlateNoteNode, before?: SlateNoteNode) {
  if (!node) return null;
  const changes = {
    ...(node.content !== before?.content && { content: node.content }),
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

async function sendQueuedChange(change: PendingSlateChange) {
  const mutationId = change.mutationId;
  if (change.kind === "update" && !getNodeChanges(change.node, change.before)) {
    await removeQueuedChange(change.key);
    return null;
  }
  let slateChange: Extract<SlateMutation, { entity: "slate" }>["change"];
  if (change.kind === "create") {
    if (!change.node) throw new Error("The queued note is missing its content.");
    const { id, slateId, content, dimensions, color, position } = change.node;
    slateChange = {
      kind: "create",
      note: { nodeId: id, content, dimensions, color },
      placement: { slateId, nodeId: id, position },
    };
  } else if (change.kind === "update") {
    const changes = getNodeChanges(change.node, change.before);
    if (!changes) {
      await removeQueuedChange(change.key);
      return null;
    }
    if (change.version === undefined) throw new Error("The queued note is missing its version.");
    const { position, ...noteChanges } = changes;
    slateChange = {
      kind: "update",
      nodeId: change.nodeId,
      version: change.version,
      noteChanges,
      ...(position && { placementChanges: { position } }),
    };
  } else {
    if (change.version === undefined) throw new Error("The queued note is missing its version.");
    slateChange = {
      kind: "delete",
      nodeId: change.nodeId,
      version: change.version,
    };
  }
  const body = { mutationId, ...slateChange };
  const socketMutation: SlateMutation = { entity: "slate", mutationId, change: slateChange };
  const response = await sendMutation(change.slateId, socketMutation, async () => {
    const { data } = await api.post<ApiSuccessResponse<SlateMutationResult>>(
      `/slates/${change.slateId}/changes`,
      body,
    );
    return data.data;
  });
  await removeQueuedChange(change.key);

  if (change.kind !== "delete" && response.node) return response.node;
  return null;
}

// Replay saved work in order after reconnecting; a version conflict keeps the change queued for review.
export function flushQueuedSlateChanges(slateId: string, actorId: string) {
  const key = `${actorId}:${slateId}`;
  const currentFlush = activeFlushes.get(key);
  if (currentFlush) return currentFlush;

  const flush = replayQueuedSlateChanges(slateId, actorId);
  activeFlushes.set(key, flush);
  const clearFlush = () => {
    if (activeFlushes.get(key) === flush) activeFlushes.delete(key);
  };
  flush.then(clearFlush, clearFlush);
  return flush;
}

async function replayQueuedSlateChanges(slateId: string, actorId: string) {
  const database = await getDatabase();
  const changes = (await database.getAll("pendingChanges"))
    .filter((change) => change.slateId === slateId && change.actorId === actorId)
    .sort((first, second) => first.key.localeCompare(second.key));
  const results = await Promise.all(changes.map((change) => sendQueuedChange(change)));
  return results.filter((node): node is SlateNoteNode => node !== null);
}

export async function sendSlateChange(
  change: Omit<PendingSlateChange, "key" | "mutationId"> & { mutationId?: string },
) {
  const nextChange = { ...change, mutationId: change.mutationId ?? createMutationId() };
  try {
    const queued = await queueSlateChange(nextChange);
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

export async function sendSlateEdgeChange(
  change: Omit<PendingSlateEdgeChange, "key" | "mutationId"> & { mutationId?: string },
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
  const queued: PendingSlateEdgeChange = {
    ...change,
    mutationId: existing?.mutationId ?? change.mutationId ?? createMutationId(),
    key,
  };
  await database.put("pendingEdges", queued);
  return sendQueuedEdgeChange(queued);
}

async function sendQueuedEdgeChange(change: PendingSlateEdgeChange) {
  const mutationId = change.mutationId;
  const body = {
    mutationId,
    kind: change.kind,
    edgeId: change.edgeId,
    ...(change.edge && { edge: change.edge }),
    ...(change.kind === "update" && { label: change.label ?? null }),
  };
  let edgeChange: Extract<SlateMutation, { entity: "edge" }>["change"];
  if (change.kind === "create") {
    if (!change.edge) throw new Error("The queued connection is missing its endpoints.");
    edgeChange = { kind: "create", edge: change.edge };
  } else if (change.kind === "update") {
    edgeChange = { kind: "update", edgeId: change.edgeId, label: change.label ?? null };
  } else {
    edgeChange = { kind: "delete", edgeId: change.edgeId };
  }
  const socketMutation: SlateMutation = { entity: "edge", mutationId, change: edgeChange };
  const response = await sendMutation(change.slateId, socketMutation, async () => {
    const { data } = await api.post<ApiSuccessResponse<SlateMutationResult>>(
      `/slates/${change.slateId}/edges`,
      body,
    );
    return data.data;
  });
  await removeQueuedEdgeChange(change.key);
  return response.edge;
}

async function sendMutation(
  slateId: string,
  mutation: SlateMutation,
  fallback: () => Promise<SlateMutationResult>,
): Promise<SlateMutationResult> {
  if (slateSocket.connected) {
    try {
      // Wait for the live slate to confirm the save before trying the HTTP path.
      const acknowledgement = await slateSocket
        .timeout(5_000)
        .emitWithAck(SOCKET_EVENTS.SLATE_MUTATION, { slateId, mutation });
      if (acknowledgement.ok) return acknowledgement.data;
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

export async function flushQueuedSlateEdgeChanges(slateId: string, actorId: string) {
  const changes = (await (await getDatabase()).getAll("pendingEdges")).filter(
    (change) => change.slateId === slateId && change.actorId === actorId,
  );
  await Promise.all(changes.map(sendQueuedEdgeChange));
}

export async function cancelQueuedSlateEdgeChange(
  slateId: string,
  actorId: string,
  edgeId: string,
) {
  const key = `${actorId}:${slateId}:${edgeId}`;
  await (await getDatabase()).delete("pendingEdges", key);
}
