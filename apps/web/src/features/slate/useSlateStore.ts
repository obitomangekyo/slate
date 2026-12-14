import {
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DIMENSIONS,
  type Dimensions,
  type Point,
  type SlateEdge,
  type SlateNoteNode,
} from "@slate/shared";
import { create } from "zustand";
import { sanitizeNoteContent } from "#/features/slate/note-content";

export type SlateTool = "select" | "pan" | "note" | "connect";
export type SlateNetworkState = "connecting" | "connected" | "offline" | "reconnecting";

interface SlateState {
  slateId: string | null;
  nodes: Record<string, SlateNoteNode>;
  edges: Record<string, SlateEdge>;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  editingNodeId: string | null;
  pendingEdgeSourceId: string | null;
  activeTool: SlateTool;
  pendingDeleteNodeId: string | null;
  transientNodeIds: Set<string>;
  unsavedNodeIds: Set<string>;
  remoteDeletedNodeIds: Set<string>;
  persistedNodeIds: Set<string>;
  remotePreviewNodeIds: Set<string>;
  remoteEdgeChangeIds: Set<string>;
  collaborativeNodeIds: Set<string>;
  networkState: SlateNetworkState;
  isNodeSaving: boolean;
  isEdgeSaving: boolean;
  pendingSyncOperations: number;
  hasQueuedChanges: boolean;
  hasLocalCacheError: boolean;

  // Snapshot buffer for optimistic rollbacks when WebSockets/API fail
  pendingSnapshots: Record<string, SlateNoteNode | null>;
  pendingEdgeSnapshots: Record<string, SlateEdge | null>;

  // Actions
  hydrateSlate: (slateId: string, nodes: SlateNoteNode[], edges: SlateEdge[]) => void;
  mergeRemoteNodes: (nodes: SlateNoteNode[], completeSnapshot?: boolean) => void;
  mergeRemoteEdges: (edges: SlateEdge[], completeSnapshot?: boolean) => void;
  applyRemoteEdgeMutation: (edgeId: string, edge: SlateEdge | null) => void;
  acknowledgeRemoteEdgeMutation: (edgeId: string) => void;
  setPendingEdgeSnapshot: (edgeId: string, edge: SlateEdge | null) => void;
  clearPendingEdgeSnapshot: (edgeId: string) => void;
  rollbackEdge: (edgeId: string) => void;
  acknowledgeRemoteDeletion: (nodeId: string) => void;
  removeRemoteNode: (nodeId: string) => void;
  applyRemotePreview: (
    nodeId: string,
    changes: { position?: Point; dimensions?: Dimensions },
  ) => void;
  acknowledgeRemotePreview: (nodeId: string) => void;
  setActiveTool: (tool: SlateTool) => void;
  selectNode: (nodeId?: string) => void;
  selectEdge: (edgeId?: string) => void;
  startConnecting: (nodeId: string) => void;
  cancelConnecting: () => void;
  createEdge: (sourceNodeId: string, targetNodeId: string) => SlateEdge | null;
  updateEdgeLabel: (edgeId: string, label: string | undefined) => void;
  deleteEdge: (edgeId: string) => void;
  setEditingNode: (nodeId?: string) => void;
  requestDeleteNode: (nodeId: string) => void;
  clearPendingDelete: () => void;

  createNote: (position: Point) => SlateNoteNode;
  moveNode: (nodeId: string, position: Point, transient?: boolean) => void;
  updateNodeContent: (nodeId: string, content: string) => void;
  setNodeVotes: (nodeId: string, votes: string[]) => void;
  setNodeCollaborating: (nodeId: string, collaborating: boolean) => void;
  setNetworkState: (networkState: SlateNetworkState) => void;
  setNodeSaving: (isSaving: boolean) => void;
  setEdgeSaving: (isSaving: boolean) => void;
  beginSyncOperation: () => void;
  finishSyncOperation: () => void;
  setHasQueuedChanges: (hasQueuedChanges: boolean) => void;
  setLocalCacheError: (hasLocalCacheError: boolean) => void;
  updateNodeColor: (nodeId: string, color: string) => void;
  resizeNode: (nodeId: string, dimensions: Dimensions, transient?: boolean) => void;
  setNodeServerVersion: (nodeId: string, version: number, updatedAt: string) => void;
  markNodeSaved: (nodeId: string) => void;
  markNodeDeletedOnServer: (nodeId: string) => void;
  setPendingNodeSnapshot: (nodeId: string, node: SlateNoteNode | null) => void;
  rollbackNode: (nodeId: string) => void;
  deleteNode: (nodeId: string) => void;
}

export const useSlateStore = create<SlateState>((set, get) => ({
  slateId: null,
  nodes: {},
  edges: {},
  selectedNodeId: null,
  selectedEdgeId: null,
  editingNodeId: null,
  pendingEdgeSourceId: null,
  activeTool: "select",
  pendingDeleteNodeId: null,
  transientNodeIds: new Set(),
  unsavedNodeIds: new Set(),
  remoteDeletedNodeIds: new Set(),
  persistedNodeIds: new Set(),
  remotePreviewNodeIds: new Set(),
  remoteEdgeChangeIds: new Set(),
  collaborativeNodeIds: new Set(),
  networkState: "connecting",
  isNodeSaving: false,
  isEdgeSaving: false,
  pendingSyncOperations: 0,
  hasQueuedChanges: false,
  hasLocalCacheError: false,
  pendingSnapshots: {},
  pendingEdgeSnapshots: {},

  hydrateSlate: (slateId, nodesList, edgesList) => {
    const nodes: Record<string, SlateNoteNode> = {};
    for (const node of nodesList) {
      nodes[node.id] = { ...node, content: sanitizeNoteContent(node.content) };
    }

    const edges: Record<string, SlateEdge> = {};
    for (const edge of edgesList) {
      edges[edge.id] = edge;
    }

    set({
      slateId,
      nodes,
      edges,
      selectedNodeId: null,
      selectedEdgeId: null,
      editingNodeId: null,
      pendingEdgeSourceId: null,
      pendingDeleteNodeId: null,
      transientNodeIds: new Set(),
      unsavedNodeIds: new Set(),
      remoteDeletedNodeIds: new Set(),
      persistedNodeIds: new Set(nodesList.map((node) => node.id)),
      remotePreviewNodeIds: new Set(),
      remoteEdgeChangeIds: new Set(),
      collaborativeNodeIds: new Set(),
      networkState: "connecting",
      isNodeSaving: false,
      isEdgeSaving: false,
      pendingSyncOperations: 0,
      hasQueuedChanges: false,
      hasLocalCacheError: false,
      pendingSnapshots: {},
      pendingEdgeSnapshots: {},
    });
  },

  setActiveTool: (tool) =>
    set({ activeTool: tool, editingNodeId: null, pendingEdgeSourceId: null }),

  mergeRemoteEdges: (edgesList, completeSnapshot = false) => {
    const edges: Record<string, SlateEdge> = {};
    for (const edge of edgesList) edges[edge.id] = edge;
    set((state) => {
      const mergedEdges = completeSnapshot ? { ...edges } : { ...state.edges, ...edges };
      if (completeSnapshot) {
        for (const edgeId of Object.keys(state.pendingEdgeSnapshots)) {
          if (state.edges[edgeId]) mergedEdges[edgeId] = state.edges[edgeId];
          else delete mergedEdges[edgeId];
        }
      }
      return {
        edges: mergedEdges,
        selectedEdgeId:
          state.selectedEdgeId && mergedEdges[state.selectedEdgeId] ? state.selectedEdgeId : null,
      };
    });
  },

  applyRemoteEdgeMutation: (edgeId, edge) =>
    set((state) => {
      const edges = { ...state.edges };
      if (edge) edges[edgeId] = edge;
      else delete edges[edgeId];
      const pendingEdgeSnapshots = { ...state.pendingEdgeSnapshots };
      if (edgeId in pendingEdgeSnapshots) pendingEdgeSnapshots[edgeId] = edge;
      return {
        edges,
        pendingEdgeSnapshots,
        selectedEdgeId: state.selectedEdgeId === edgeId && !edge ? null : state.selectedEdgeId,
        remoteEdgeChangeIds: new Set([...state.remoteEdgeChangeIds, edgeId]),
      };
    }),
  acknowledgeRemoteEdgeMutation: (edgeId) =>
    set((state) => ({
      remoteEdgeChangeIds: new Set([...state.remoteEdgeChangeIds].filter((id) => id !== edgeId)),
    })),
  setPendingEdgeSnapshot: (edgeId, edge) =>
    set((state) => ({
      pendingEdgeSnapshots: { ...state.pendingEdgeSnapshots, [edgeId]: edge },
    })),
  rollbackEdge: (edgeId) =>
    set((state) => {
      if (!(edgeId in state.pendingEdgeSnapshots)) return state;
      const edges = { ...state.edges };
      const snapshot = state.pendingEdgeSnapshots[edgeId];
      if (snapshot) edges[edgeId] = snapshot;
      else delete edges[edgeId];
      const pendingEdgeSnapshots = { ...state.pendingEdgeSnapshots };
      delete pendingEdgeSnapshots[edgeId];
      return {
        edges,
        pendingEdgeSnapshots,
        remoteEdgeChangeIds: new Set([...state.remoteEdgeChangeIds, edgeId]),
        selectedEdgeId: state.selectedEdgeId === edgeId && !snapshot ? null : state.selectedEdgeId,
      };
    }),
  clearPendingEdgeSnapshot: (edgeId) =>
    set((state) => {
      const pendingEdgeSnapshots = { ...state.pendingEdgeSnapshots };
      delete pendingEdgeSnapshots[edgeId];
      return { pendingEdgeSnapshots };
    }),

  mergeRemoteNodes: (incomingNodes, completeSnapshot = false) =>
    set((state) => {
      let changed = false;
      const nodes = { ...state.nodes };
      const remoteIds = new Set(incomingNodes.map((node) => node.id));
      const remoteDeletedNodeIds = new Set(state.remoteDeletedNodeIds);
      const persistedNodeIds = new Set(state.persistedNodeIds);
      const transientNodeIds = new Set(state.transientNodeIds);
      const pendingSnapshots = { ...state.pendingSnapshots };
      for (const id of Object.keys(nodes)) {
        if (
          completeSnapshot &&
          !remoteIds.has(id) &&
          persistedNodeIds.has(id) &&
          !state.unsavedNodeIds.has(id) &&
          !(id in state.pendingSnapshots)
        ) {
          delete nodes[id];
          persistedNodeIds.delete(id);
          transientNodeIds.delete(id);
          remoteDeletedNodeIds.add(id);
          changed = true;
        }
      }
      for (const remoteNode of incomingNodes) {
        persistedNodeIds.add(remoteNode.id);
        const current = nodes[remoteNode.id];
        // Leave active text alone; the next server snapshot can merge after editing ends.
        if (state.editingNodeId === remoteNode.id) continue;
        if (!current || remoteNode.version > current.version) {
          transientNodeIds.delete(remoteNode.id);
          nodes[remoteNode.id] = {
            ...remoteNode,
            content: sanitizeNoteContent(remoteNode.content),
          };
          if (remoteNode.id in pendingSnapshots) {
            pendingSnapshots[remoteNode.id] = {
              ...remoteNode,
              content: sanitizeNoteContent(remoteNode.content),
            };
          }
          changed = true;
          remoteDeletedNodeIds.delete(remoteNode.id);
        } else if (
          current.version === remoteNode.version &&
          (current.votes.length !== remoteNode.votes.length ||
            current.votes.some((vote, index) => vote !== remoteNode.votes[index]))
        ) {
          // Votes use their own atomic mutation and do not advance note edit history versions.
          nodes[remoteNode.id] = { ...current, votes: remoteNode.votes };
          changed = true;
        }
      }
      return changed || persistedNodeIds.size !== state.persistedNodeIds.size
        ? {
            nodes,
            remoteDeletedNodeIds,
            persistedNodeIds,
            transientNodeIds,
            pendingSnapshots,
            pendingEdgeSourceId:
              state.pendingEdgeSourceId && nodes[state.pendingEdgeSourceId]
                ? state.pendingEdgeSourceId
                : null,
          }
        : state;
    }),

  acknowledgeRemoteDeletion: (nodeId) =>
    set((state) => ({
      remoteDeletedNodeIds: new Set([...state.remoteDeletedNodeIds].filter((id) => id !== nodeId)),
    })),

  removeRemoteNode: (nodeId) =>
    set((state) => {
      if (!state.nodes[nodeId]) return state;
      const nodes = { ...state.nodes };
      delete nodes[nodeId];
      const edges = Object.fromEntries(
        Object.entries(state.edges).filter(
          ([, edge]) => edge.sourceNodeId !== nodeId && edge.targetNodeId !== nodeId,
        ),
      );
      return {
        nodes,
        edges,
        transientNodeIds: new Set(
          [...state.transientNodeIds].filter((transientId) => transientId !== nodeId),
        ),
        selectedEdgeId:
          state.selectedEdgeId && edges[state.selectedEdgeId] ? state.selectedEdgeId : null,
        selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
        editingNodeId: state.editingNodeId === nodeId ? null : state.editingNodeId,
        pendingEdgeSourceId:
          state.pendingEdgeSourceId === nodeId ? null : state.pendingEdgeSourceId,
        remoteDeletedNodeIds: new Set([...state.remoteDeletedNodeIds, nodeId]),
        persistedNodeIds: new Set([...state.persistedNodeIds].filter((id) => id !== nodeId)),
      };
    }),

  applyRemotePreview: (nodeId, changes) =>
    set((state) => {
      const node = state.nodes[nodeId];
      if (!node) return state;
      return {
        nodes: { ...state.nodes, [nodeId]: { ...node, ...changes } },
        remotePreviewNodeIds: new Set([...state.remotePreviewNodeIds, nodeId]),
      };
    }),

  acknowledgeRemotePreview: (nodeId) =>
    set((state) => ({
      remotePreviewNodeIds: new Set([...state.remotePreviewNodeIds].filter((id) => id !== nodeId)),
    })),

  selectNode: (nodeId) =>
    set((state) => ({
      selectedNodeId: nodeId ?? null,
      selectedEdgeId: null,
      // Exit text editing if clicking a different note or empty slate
      editingNodeId: state.editingNodeId === nodeId ? state.editingNodeId : null,
    })),

  selectEdge: (edgeId) =>
    set({ selectedEdgeId: edgeId ?? null, selectedNodeId: null, editingNodeId: null }),
  // Remember the starting note until the user picks another note or presses Escape.
  startConnecting: (nodeId) =>
    set((state) => {
      if (Object.keys(state.nodes).length <= 1 || !state.nodes[nodeId]) return state;
      return {
        activeTool: "connect",
        pendingEdgeSourceId: nodeId,
        selectedNodeId: nodeId,
        selectedEdgeId: null,
        editingNodeId: null,
      };
    }),
  cancelConnecting: () => set({ pendingEdgeSourceId: null, activeTool: "select" }),
  createEdge: (sourceNodeId, targetNodeId) => {
    const state = get();
    // A note cannot point to itself, and the same arrow should appear only once.
    if (sourceNodeId === targetNodeId) return null;
    if (
      Object.values(state.edges).some(
        (edge) => edge.sourceNodeId === sourceNodeId && edge.targetNodeId === targetNodeId,
      )
    )
      return null;
    // A stable random ID lets offline retries refer to the same connection every time.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const edge: SlateEdge = { id, slateId: state.slateId ?? "local", sourceNodeId, targetNodeId };
    set((current) => ({
      edges: { ...current.edges, [id]: edge },
      selectedEdgeId: id,
      selectedNodeId: null,
      pendingEdgeSourceId: null,
      activeTool: "select",
    }));
    return edge;
  },
  updateEdgeLabel: (edgeId, label) =>
    set((state) => {
      const edge = state.edges[edgeId];
      if (!edge) return state;
      const next = { ...edge };
      if (label?.trim()) next.label = label.trim();
      else delete next.label;
      return { edges: { ...state.edges, [edgeId]: next } };
    }),
  deleteEdge: (edgeId) =>
    set((state) => {
      if (!state.edges[edgeId]) return state;
      const edges = { ...state.edges };
      delete edges[edgeId];
      return {
        edges,
        selectedEdgeId: state.selectedEdgeId === edgeId ? null : state.selectedEdgeId,
      };
    }),

  setEditingNode: (nodeId) =>
    set({
      selectedNodeId: nodeId ?? null,
      selectedEdgeId: null,
      editingNodeId: nodeId ?? null,
    }),

  requestDeleteNode: (nodeId) =>
    // Remember which card the dialog is asking about; the card remains until confirmation.
    set((state) => (state.nodes[nodeId] ? { pendingDeleteNodeId: nodeId } : state)),

  clearPendingDelete: () => set({ pendingDeleteNodeId: null }),

  createNote: (position) => {
    const slateId = get().slateId ?? "local";
    // Use Mongo's 24-character ID shape before the server has assigned its canonical record.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const newNode: SlateNoteNode = {
      id,
      slateId,
      type: "note",
      content: "",
      position,
      dimensions: { ...DEFAULT_NOTE_DIMENSIONS },
      color: DEFAULT_NOTE_COLOR,
      votes: [],
      version: 0,
      updatedAt: new Date().toISOString(),
    };

    set((state) => ({
      nodes: { ...state.nodes, [newNode.id]: newNode },
      selectedNodeId: newNode.id,
      editingNodeId: newNode.id, // Focus the rich text editor so typing can start immediately.
      activeTool: "select",
      unsavedNodeIds: new Set([...state.unsavedNodeIds, newNode.id]),
    }));

    return newNode;
  },

  moveNode: (nodeId, position, transient = false) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;

      const unchanged = existing.position.x === position.x && existing.position.y === position.y;
      const wasTransient = state.transientNodeIds.has(nodeId);
      if (unchanged && transient === wasTransient) return state;
      const transientNodeIds = new Set(state.transientNodeIds);
      if (transient) transientNodeIds.add(nodeId);
      else transientNodeIds.delete(nodeId);
      return {
        transientNodeIds,
        nodes: {
          ...state.nodes,
          [nodeId]: {
            ...existing,
            position,
            ...(!unchanged && { updatedAt: new Date().toISOString() }),
          },
        },
      };
    }),

  updateNodeContent: (nodeId, content) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;

      return {
        nodes: {
          ...state.nodes,
          [nodeId]: {
            ...existing,
            content: sanitizeNoteContent(content),
            updatedAt: new Date().toISOString(),
          },
        },
      };
    }),

  setNodeVotes: (nodeId, votes) =>
    set((state) => {
      const node = state.nodes[nodeId];
      if (
        !node ||
        (node.votes.length === votes.length && node.votes.every((vote, i) => vote === votes[i]))
      )
        return state;
      return { nodes: { ...state.nodes, [nodeId]: { ...node, votes } } };
    }),

  setNodeCollaborating: (nodeId, collaborating) =>
    set((state) => {
      const collaborativeNodeIds = new Set(state.collaborativeNodeIds);
      if (collaborating) collaborativeNodeIds.add(nodeId);
      else collaborativeNodeIds.delete(nodeId);
      return { collaborativeNodeIds };
    }),

  setNetworkState: (networkState) => set({ networkState }),
  setNodeSaving: (isNodeSaving) => set({ isNodeSaving }),
  setEdgeSaving: (isEdgeSaving) => set({ isEdgeSaving }),
  beginSyncOperation: () =>
    set((state) => ({ pendingSyncOperations: state.pendingSyncOperations + 1 })),
  finishSyncOperation: () =>
    set((state) => ({ pendingSyncOperations: Math.max(0, state.pendingSyncOperations - 1) })),
  setHasQueuedChanges: (hasQueuedChanges) => set({ hasQueuedChanges }),
  setLocalCacheError: (hasLocalCacheError) => set({ hasLocalCacheError }),

  updateNodeColor: (nodeId, color) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;
      return {
        nodes: {
          ...state.nodes,
          [nodeId]: { ...existing, color, updatedAt: new Date().toISOString() },
        },
      };
    }),

  resizeNode: (nodeId, dimensions, transient = false) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;
      const unchanged =
        existing.dimensions.width === dimensions.width &&
        existing.dimensions.height === dimensions.height;
      const wasTransient = state.transientNodeIds.has(nodeId);
      if (unchanged && transient === wasTransient) return state;
      const transientNodeIds = new Set(state.transientNodeIds);
      if (transient) transientNodeIds.add(nodeId);
      else transientNodeIds.delete(nodeId);
      return {
        transientNodeIds,
        nodes: {
          ...state.nodes,
          [nodeId]: {
            ...existing,
            dimensions,
            ...(!unchanged && { updatedAt: new Date().toISOString() }),
          },
        },
      };
    }),

  setNodeServerVersion: (nodeId, version, updatedAt) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;
      return {
        nodes: { ...state.nodes, [nodeId]: { ...existing, version, updatedAt } },
        unsavedNodeIds: new Set([...state.unsavedNodeIds].filter((id) => id !== nodeId)),
      };
    }),

  markNodeSaved: (nodeId) =>
    set((state) => ({
      unsavedNodeIds: new Set([...state.unsavedNodeIds].filter((id) => id !== nodeId)),
      persistedNodeIds: new Set([...state.persistedNodeIds, nodeId]),
      pendingSnapshots: Object.fromEntries(
        Object.entries(state.pendingSnapshots).filter(([id]) => id !== nodeId),
      ),
    })),

  markNodeDeletedOnServer: (nodeId) =>
    set((state) => ({
      persistedNodeIds: new Set([...state.persistedNodeIds].filter((id) => id !== nodeId)),
      pendingSnapshots: Object.fromEntries(
        Object.entries(state.pendingSnapshots).filter(([id]) => id !== nodeId),
      ),
    })),
  setPendingNodeSnapshot: (nodeId, node) =>
    set((state) => ({
      pendingSnapshots: { ...state.pendingSnapshots, [nodeId]: node },
    })),
  rollbackNode: (nodeId) =>
    set((state) => {
      if (!(nodeId in state.pendingSnapshots)) return state;
      const nodes = { ...state.nodes };
      const snapshot = state.pendingSnapshots[nodeId];
      if (snapshot) nodes[nodeId] = snapshot;
      else delete nodes[nodeId];
      const pendingSnapshots = { ...state.pendingSnapshots };
      delete pendingSnapshots[nodeId];
      const unsavedNodeIds = new Set(state.unsavedNodeIds);
      unsavedNodeIds.delete(nodeId);
      const remoteDeletedNodeIds = new Set(state.remoteDeletedNodeIds);
      if (snapshot) remoteDeletedNodeIds.delete(nodeId);
      else remoteDeletedNodeIds.add(nodeId);
      return {
        nodes,
        pendingSnapshots,
        unsavedNodeIds,
        remoteDeletedNodeIds,
        persistedNodeIds: snapshot
          ? new Set([...state.persistedNodeIds, nodeId])
          : new Set([...state.persistedNodeIds].filter((id) => id !== nodeId)),
      };
    }),

  deleteNode: (nodeId) =>
    set((state) => {
      const node = state.nodes[nodeId];
      if (!node) return state;

      const { [nodeId]: _removed, ...remainingNodes } = state.nodes;
      const remainingEdges = Object.fromEntries(
        Object.entries(state.edges).filter(
          ([, edge]) => edge.sourceNodeId !== nodeId && edge.targetNodeId !== nodeId,
        ),
      );

      return {
        nodes: remainingNodes,
        edges: remainingEdges,
        transientNodeIds: new Set(
          [...state.transientNodeIds].filter((transientId) => transientId !== nodeId),
        ),
        selectedEdgeId:
          state.selectedEdgeId && !remainingEdges[state.selectedEdgeId]
            ? null
            : state.selectedEdgeId,
        selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
        editingNodeId: state.editingNodeId === nodeId ? null : state.editingNodeId,
        pendingEdgeSourceId:
          state.pendingEdgeSourceId === nodeId ? null : state.pendingEdgeSourceId,
        pendingDeleteNodeId: null,
        unsavedNodeIds: new Set([...state.unsavedNodeIds].filter((id) => id !== nodeId)),
      };
    }),
}));
