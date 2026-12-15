import {
  type ApiSuccessResponse,
  type SlateDetail,
  type SlateEdge,
  type SlateMutation,
  type SlateMutationResult,
  type SlateNoteNode,
  SlateNoteNodeSchema,
} from "@slate/shared";
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { toastManager } from "#/components/ui/toast";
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
  label?: string;
  mutationId: string;
}

interface SlateCacheDatabase extends DBSchema {
  preferences: { key: string; value: { key: string; conflictMode: "merge" | "review" } };
  noteRecoveries: { key: string; value: { key: string; content: string; savedAt: string } };
  slates: { key: string; value: SlateDetail };
  pendingChanges: { key: string; value: PendingSlateChange };
  pendingEdges: { key: string; value: PendingSlateEdgeChange };
}

interface SlateSnapshot {
  nodes: SlateNoteNode[];
  edges: SlateEdge[];
}

interface SlateSnapshotCycle {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

interface SlateSnapshotQueue {
  pending?: SlateSnapshot;
  writing?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  lastWriteAt: number;
  cycle?: SlateSnapshotCycle;
}

let databasePromise: Promise<IDBPDatabase<SlateCacheDatabase>> | undefined;
const slateSnapshotQueues = new Map<string, SlateSnapshotQueue>();
const activeFlushes = new Map<string, Promise<SlateNoteNode[]>>();
const SLATE_SNAPSHOT_WRITE_INTERVAL_MS = 250;

function getDatabase() {
  databasePromise ??= openDB<SlateCacheDatabase>(
    "slate-v3", // Name used to find this database among the browser's saved data.
    3, // Current layout number; a higher number runs the setup callback for existing databases.
    // Settings for creating the database and adding its local data stores.
    {
      upgrade(database, oldVersion) {
        if (oldVersion < 1) {
          database.createObjectStore("slates", { keyPath: "id" });
          database.createObjectStore("pendingChanges", { keyPath: "key" });
          database.createObjectStore("pendingEdges", { keyPath: "key" });
        }
        if (oldVersion < 2) database.createObjectStore("noteRecoveries", { keyPath: "key" });
        if (oldVersion < 3) database.createObjectStore("preferences", { keyPath: "key" });
      },
    },
  ).then((database) => database);
  return databasePromise;
}

export async function getConflictMode(): Promise<"merge" | "review"> {
  try {
    return (
      (await (await getDatabase()).get("preferences", "conflict-mode"))?.conflictMode ?? "merge"
    );
  } catch {
    return "merge";
  }
}

export async function setConflictMode(conflictMode: "merge" | "review") {
  await (await getDatabase()).put("preferences", { key: "conflict-mode", conflictMode });
}

export async function countPendingSlateWork(slateId: string, actorId?: string) {
  const database = await getDatabase();
  const [changes, edges] = await Promise.all([
    database.getAll("pendingChanges"),
    database.getAll("pendingEdges"),
  ]);
  return (
    changes.filter((change) => change.slateId === slateId && change.actorId === actorId).length +
    edges.filter((change) => change.slateId === slateId && change.actorId === actorId).length
  );
}

export async function saveNoteRecovery(slateId: string, nodeId: string, content: string) {
  const key = `${slateId}:${nodeId}`;
  await (await getDatabase()).put("noteRecoveries", {
    key,
    content,
    savedAt: new Date().toISOString(),
  });
}

export async function takeNoteRecovery(slateId: string, nodeId: string) {
  const database = await getDatabase();
  const key = `${slateId}:${nodeId}`;
  const recovery = await database.get("noteRecoveries", key);
  if (recovery) {
    await database.delete("noteRecoveries", key);
    return recovery;
  }
}

export async function cacheSlate(slate: SlateDetail) {
  await (await getDatabase()).put("slates", slate);
}

export async function loadCachedSlate(slateId: string) {
  return (await getDatabase()).get("slates", slateId);
}

export async function applyPendingSlateChanges(slate: SlateDetail, actorId?: string) {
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

// Keep only the newest snapshot while the per-slate IndexedDB writer is busy.
export function cacheSlateItems(slateId: string, nodes: SlateNoteNode[], edges: SlateEdge[]) {
  const queue = getSlateSnapshotQueue(slateId);
  queue.pending = { nodes, edges };
  const written = getSlateSnapshotCycle(queue).promise;
  scheduleSlateSnapshotWrite(slateId, queue);
  return written;
}

// Interaction boundaries can force the newest captured snapshot to IndexedDB immediately.
export async function flushCachedSlateItems(slateId: string) {
  const queue = slateSnapshotQueues.get(slateId);
  if (!queue) return false;
  let flushed = false;

  while (queue.pending || queue.writing) {
    if (queue.timer) {
      clearTimeout(queue.timer);
      delete queue.timer;
    }
    if (queue.writing) {
      // eslint-disable-next-line no-await-in-loop -- Finish the active write before flushing its newer snapshot.
      await queue.writing;
      flushed = true;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop -- Each write can be superseded while it is in flight.
    await writeSlateSnapshot(slateId, queue);
    flushed = true;
  }
  return flushed;
}

function getSlateSnapshotQueue(slateId: string) {
  let queue = slateSnapshotQueues.get(slateId);
  if (!queue) {
    queue = {
      lastWriteAt: 0,
    };
    slateSnapshotQueues.set(slateId, queue);
  }
  return queue;
}

function getSlateSnapshotCycle(queue: SlateSnapshotQueue) {
  if (queue.cycle) return queue.cycle;
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  queue.cycle = { promise, resolve, reject };
  return queue.cycle;
}

function scheduleSlateSnapshotWrite(slateId: string, queue: SlateSnapshotQueue) {
  if (queue.timer || queue.writing || !queue.pending) return;
  const delay = Math.max(0, SLATE_SNAPSHOT_WRITE_INTERVAL_MS - (Date.now() - queue.lastWriteAt));
  queue.timer = setTimeout(() => {
    delete queue.timer;
    writeSlateSnapshot(slateId, queue).catch(() => undefined);
  }, delay);
}

async function writeSlateSnapshot(slateId: string, queue: SlateSnapshotQueue) {
  if (queue.writing) return queue.writing;
  const snapshot = queue.pending;
  if (!snapshot) return;
  delete queue.pending;
  let succeeded = false;

  const write = (async () => {
    try {
      const database = await getDatabase();
      const slate = await database.get("slates", slateId);
      if (!slate) throw new Error("The slate is missing its local cache record.");
      const otherNodes = slate.nodes.filter((node) => !SlateNoteNodeSchema.safeParse(node).success);
      await database.put("slates", {
        ...slate,
        nodes: [...otherNodes, ...snapshot.nodes],
        edges: snapshot.edges,
      });
      queue.lastWriteAt = Date.now();
      succeeded = true;
    } catch (error) {
      if (!queue.pending) {
        queue.pending = snapshot;
        const cycle = queue.cycle;
        delete queue.cycle;
        cycle?.reject(error);
      }
      throw error;
    }
  })();
  queue.writing = write;

  try {
    await write;
  } finally {
    delete queue.writing;
    if (queue.pending && (succeeded || queue.pending !== snapshot)) {
      scheduleSlateSnapshotWrite(slateId, queue);
    } else if (!queue.pending && succeeded) {
      const cycle = queue.cycle;
      delete queue.cycle;
      cycle?.resolve();
      slateSnapshotQueues.delete(slateId);
    }
  }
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
    ...(node.color !== before?.color && { color: node.color }),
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
  return sendQueuedChangeWithResolution(change, 0);
}

async function sendQueuedChangeWithResolution(
  change: PendingSlateChange,
  attempt: number,
): Promise<SlateNoteNode | null> {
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
    if (!change.node) throw new Error("The queued note is missing its content.");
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
      noteChanges: { ...noteChanges, color: change.node.color },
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
  const response: SlateMutationResult = await sendSlateMutation(
    change.slateId,
    mutationId,
    slateChange,
  ).catch(async (error: unknown) => {
    const mode = await getConflictMode();
    if (!isVersionConflict(error) || attempt >= 3) throw error;
    if (mode === "review") {
      const copy = await createConflictCopy(change, mutationId);
      toastManager.add({
        type: "info",
        title: "Both versions kept",
        description: "The offline edit was saved as a separate note beside the server version.",
      });
      return copy;
    }
    const latest = await fetchLatestSlateNode(change.slateId, change.nodeId);
    if (!latest) {
      if (change.kind === "delete") return { mutationId };
      return createConflictCopy(change, mutationId);
    }
    if (change.kind === "delete") {
      return sendQueuedChangeWithResolution(
        { ...change, version: latest.version, before: latest },
        attempt + 1,
      ).then(() => ({ mutationId }));
    }
    if (
      change.before &&
      change.node &&
      change.node.content !== change.before.content &&
      latest.content !== change.before.content
    ) {
      const copy = await createConflictCopy(change, mutationId);
      toastManager.add({
        type: "info",
        title: "Both text edits kept",
        description:
          "The overlapping offline text was saved as a separate note beside the latest version.",
      });
      return copy;
    }
    const rebased = rebaseQueuedChange(change, latest);
    return sendQueuedChangeWithResolution(rebased, attempt + 1).then(
      (node): SlateMutationResult => ({ mutationId, ...(node && { node }) }),
    );
  });
  await removeQueuedChange(change.key);

  if (change.kind !== "delete" && response.node) return response.node;
  return null;
}

async function sendSlateMutation(
  slateId: string,
  mutationId: string,
  change: Extract<SlateMutation, { entity: "slate" }>["change"],
) {
  const mutation: SlateMutation = { entity: "slate", mutationId, change };
  return sendMutation(slateId, mutation, async () => {
    const { data } = await api.post<ApiSuccessResponse<SlateMutationResult>>(
      `/slates/${slateId}/changes`,
      { mutationId, ...change },
    );
    return data.data;
  });
}

function isVersionConflict(error: unknown) {
  if (!error || typeof error !== "object") return false;
  if ("status" in error && error.status === 409) return true;
  return (
    "response" in error &&
    !!(
      error.response &&
      typeof error.response === "object" &&
      "status" in error.response &&
      error.response.status === 409
    )
  );
}

async function fetchLatestSlateNode(
  slateId: string,
  nodeId: string,
): Promise<SlateNoteNode | undefined> {
  const { data } = await api.get<ApiSuccessResponse<{ slate: SlateDetail }>>(`/slates/${slateId}`);
  const node = data.data.slate.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return undefined;
  return SlateNoteNodeSchema.parse(node);
}

function rebaseQueuedChange(change: PendingSlateChange, latest: SlateNoteNode): PendingSlateChange {
  const before = change.before;
  const local = change.node;
  if (!local) return { ...change, before: latest, node: latest, version: latest.version };
  if (!before) return { ...change, before: latest, node: local, version: latest.version };
  const positionChanged =
    local.position.x !== before.position.x || local.position.y !== before.position.y;
  const dimensionsChanged =
    local.dimensions.width !== before.dimensions.width ||
    local.dimensions.height !== before.dimensions.height;
  const node = {
    ...latest,
    content: local.content !== before.content ? local.content : latest.content,
    color: local.color !== before.color ? local.color : latest.color,
    position: positionChanged
      ? {
          x: latest.position.x + local.position.x - before.position.x,
          y: latest.position.y + local.position.y - before.position.y,
        }
      : latest.position,
    dimensions: dimensionsChanged ? local.dimensions : latest.dimensions,
  };
  return { ...change, before: latest, node, version: latest.version };
}

async function createConflictCopy(
  change: PendingSlateChange,
  mutationId: string,
): Promise<SlateMutationResult> {
  const snapshot = change.node ?? change.before;
  if (!snapshot) return { mutationId };
  const id = createObjectId();
  const conflictNode = {
    ...snapshot,
    id,
    color: "#D99C2B",
    position: { x: snapshot.position.x + 40, y: snapshot.position.y + 40 },
  };
  const response = await sendSlateMutation(change.slateId, `${mutationId}-conflict`, {
    kind: "create",
    note: {
      nodeId: id,
      content: conflictNode.content,
      dimensions: conflictNode.dimensions,
      color: conflictNode.color,
    },
    placement: { slateId: change.slateId, nodeId: id, position: conflictNode.position },
  });
  return response;
}

function createObjectId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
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
  return results.filter((node): node is SlateNoteNode => !!node);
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
  const key = `${change.actorId}:${change.slateId}:${change.edgeId}`;
  try {
    const database = await getDatabase();
    const existing = await database.get("pendingEdges", key);
    if (existing?.kind === "create" && change.kind === "delete") {
      await database.delete("pendingEdges", key);
      return;
    }
    if (existing?.kind === "create" && change.kind === "update" && existing.edge) {
      const edge = { ...existing.edge };
      if (change.label) edge.label = change.label;
      else delete edge.label;
      change = { ...change, kind: "create", edge, mutationId: existing.mutationId };
    }
    const queued: PendingSlateEdgeChange = {
      ...change,
      mutationId: existing?.mutationId || change.mutationId || createMutationId(),
      key,
    };
    await database.put("pendingEdges", queued);
    return sendQueuedEdgeChange(queued);
  } catch {
    // Online edits still save if IndexedDB is blocked or over quota.
    return sendQueuedEdgeChange({
      ...change,
      mutationId: change.mutationId || createMutationId(),
      key,
    });
  }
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
    edgeChange = {
      kind: "update",
      edgeId: change.edgeId,
      label: change.label ?? null,
    };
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
