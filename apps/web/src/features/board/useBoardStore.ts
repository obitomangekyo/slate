import {
  type CanvasEdge,
  type CanvasNode,
  DEFAULT_NOTE_DIMENSIONS,
  type Dimensions,
  type NodeTone,
  type Point,
} from "@slate/shared";
import { create } from "zustand";
import { sanitizeNoteContent } from "#/features/board/note-content";

export type BoardTool = "select" | "pan" | "note" | "connect";
export type BoardNetworkState = "connecting" | "connected" | "offline" | "reconnecting";

interface BoardState {
  slateId: string | null;
  nodes: Record<string, CanvasNode>;
  edges: Record<string, CanvasEdge>;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  editingNodeId: string | null;
  pendingEdgeSourceId: string | null;
  activeTool: BoardTool;
  pendingDeleteNodeId: string | null;
  unsavedNodeIds: Set<string>;
  remoteDeletedNodeIds: Set<string>;
  persistedNodeIds: Set<string>;
  remotePreviewNodeIds: Set<string>;
  remoteEdgeChangeIds: Set<string>;
  collaborativeNodeIds: Set<string>;
  networkState: BoardNetworkState;
  isNodeSaving: boolean;
  isEdgeSaving: boolean;
  pendingSyncOperations: number;
  hasQueuedChanges: boolean;

  // Snapshot buffer for optimistic rollbacks when WebSockets/API fail
  pendingSnapshots: Record<string, CanvasNode | null>;
  pendingEdgeSnapshots: Record<string, CanvasEdge | null>;

  // Actions
  hydrateBoard: (slateId: string, nodes: CanvasNode[], edges: CanvasEdge[]) => void;
  mergeRemoteNodes: (nodes: CanvasNode[], completeSnapshot?: boolean) => void;
  mergeRemoteEdges: (edges: CanvasEdge[], completeSnapshot?: boolean) => void;
  applyRemoteEdgeMutation: (edgeId: string, edge: CanvasEdge | null) => void;
  acknowledgeRemoteEdgeMutation: (edgeId: string) => void;
  setPendingEdgeSnapshot: (edgeId: string, edge: CanvasEdge | null) => void;
  clearPendingEdgeSnapshot: (edgeId: string) => void;
  rollbackEdge: (edgeId: string) => void;
  acknowledgeRemoteDeletion: (nodeId: string) => void;
  removeRemoteNode: (nodeId: string) => void;
  applyRemotePreview: (
    nodeId: string,
    changes: { position?: Point; dimensions?: Dimensions },
  ) => void;
  acknowledgeRemotePreview: (nodeId: string) => void;
  setActiveTool: (tool: BoardTool) => void;
  selectNode: (nodeId: string | null) => void;
  selectEdge: (edgeId: string | null) => void;
  startConnecting: (nodeId: string) => void;
  cancelConnecting: () => void;
  createEdge: (sourceNodeId: string, targetNodeId: string) => CanvasEdge | null;
  updateEdgeLabel: (edgeId: string, label: string | undefined) => void;
  deleteEdge: (edgeId: string) => void;
  setEditingNode: (nodeId: string | null) => void;
  requestDeleteNode: (nodeId: string) => void;
  clearPendingDelete: () => void;

  createNote: (position: Point, tone?: NodeTone) => CanvasNode;
  moveNode: (nodeId: string, position: Point) => void;
  updateNodeContent: (nodeId: string, content: string) => void;
  setNodeVotes: (nodeId: string, votes: string[]) => void;
  setNodeCollaborating: (nodeId: string, collaborating: boolean) => void;
  setNetworkState: (networkState: BoardNetworkState) => void;
  setNodeSaving: (isSaving: boolean) => void;
  setEdgeSaving: (isSaving: boolean) => void;
  beginSyncOperation: () => void;
  finishSyncOperation: () => void;
  setHasQueuedChanges: (hasQueuedChanges: boolean) => void;
  updateNodeTone: (nodeId: string, tone: NodeTone) => void;
  updateNodeColor: (nodeId: string, color: string | null) => void;
  resizeNode: (nodeId: string, dimensions: Dimensions) => void;
  setNodeServerVersion: (nodeId: string, version: number, updatedAt: string) => void;
  markNodeSaved: (nodeId: string) => void;
  markNodeDeletedOnServer: (nodeId: string) => void;
  setPendingNodeSnapshot: (nodeId: string, node: CanvasNode | null) => void;
  rollbackNode: (nodeId: string) => void;
  deleteNode: (nodeId: string) => void;
}

export const useBoardStore = create<BoardState>((set, get) => ({
  slateId: null,
  nodes: {},
  edges: {},
  selectedNodeId: null,
  selectedEdgeId: null,
  editingNodeId: null,
  pendingEdgeSourceId: null,
  activeTool: "select",
  pendingDeleteNodeId: null,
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
  pendingSnapshots: {},
  pendingEdgeSnapshots: {},

  hydrateBoard: (slateId, nodesList, edgesList) => {
    const nodes: Record<string, CanvasNode> = {};
    for (const node of nodesList) {
      nodes[node.id] = { ...node, content: sanitizeNoteContent(node.content) };
    }

    const edges: Record<string, CanvasEdge> = {};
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
      pendingSnapshots: {},
      pendingEdgeSnapshots: {},
    });
  },

  setActiveTool: (tool) =>
    set({ activeTool: tool, editingNodeId: null, pendingEdgeSourceId: null }),

  mergeRemoteEdges: (edgesList, completeSnapshot = false) => {
    const edges: Record<string, CanvasEdge> = {};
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
      selectedNodeId: nodeId,
      selectedEdgeId: null,
      // Exit text editing if clicking a different note or empty canvas
      editingNodeId: state.editingNodeId === nodeId ? state.editingNodeId : null,
    })),

  selectEdge: (edgeId) =>
    set({ selectedEdgeId: edgeId, selectedNodeId: null, editingNodeId: null }),
  // Remember the starting note until the user picks another note or presses Escape.
  startConnecting: (nodeId) =>
    set({
      activeTool: "connect",
      pendingEdgeSourceId: nodeId,
      selectedNodeId: nodeId,
      selectedEdgeId: null,
      editingNodeId: null,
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
    const edge: CanvasEdge = { id, slateId: state.slateId ?? "local", sourceNodeId, targetNodeId };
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
      selectedNodeId: nodeId,
      selectedEdgeId: null,
      editingNodeId: nodeId,
    }),

  requestDeleteNode: (nodeId) =>
    // Remember which card the dialog is asking about; the card remains until confirmation.
    set((state) => (state.nodes[nodeId] ? { pendingDeleteNodeId: nodeId } : state)),

  clearPendingDelete: () => set({ pendingDeleteNodeId: null }),

  createNote: (position, tone = "paper") => {
    const slateId = get().slateId ?? "local";
    // Use Mongo's 24-character ID shape before the server has assigned its canonical record.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const newNode: CanvasNode = {
      id,
      slateId,
      type: "note",
      content: "",
      position,
      dimensions: { ...DEFAULT_NOTE_DIMENSIONS },
      tone,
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

  moveNode: (nodeId, position) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;

      return {
        nodes: {
          ...state.nodes,
          [nodeId]: {
            ...existing,
            position,
            updatedAt: new Date().toISOString(),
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

  updateNodeTone: (nodeId, tone) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;

      return {
        nodes: {
          ...state.nodes,
          [nodeId]: {
            ...existing,
            tone,
            color: undefined,
            updatedAt: new Date().toISOString(),
          },
        },
      };
    }),

  updateNodeColor: (nodeId, color) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;
      return {
        nodes: {
          ...state.nodes,
          [nodeId]: { ...existing, color: color ?? undefined, updatedAt: new Date().toISOString() },
        },
      };
    }),

  resizeNode: (nodeId, dimensions) =>
    set((state) => {
      const existing = state.nodes[nodeId];
      if (!existing) return state;
      return {
        nodes: {
          ...state.nodes,
          [nodeId]: {
            ...existing,
            dimensions,
            updatedAt: new Date().toISOString(),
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
