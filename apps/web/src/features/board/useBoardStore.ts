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

interface BoardState {
  slateId: string | null;
  nodes: Record<string, CanvasNode>;
  edges: Record<string, CanvasEdge>;
  selectedNodeId: string | null;
  editingNodeId: string | null;
  activeTool: BoardTool;
  pendingDeleteNodeId: string | null;
  unsavedNodeIds: Set<string>;
  remoteDeletedNodeIds: Set<string>;
  persistedNodeIds: Set<string>;
  remotePreviewNodeIds: Set<string>;

  // Snapshot buffer for optimistic rollbacks when WebSockets/API fail
  pendingSnapshots: Record<string, CanvasNode>;

  // Actions
  hydrateBoard: (slateId: string, nodes: CanvasNode[], edges: CanvasEdge[]) => void;
  mergeRemoteNodes: (nodes: CanvasNode[]) => void;
  acknowledgeRemoteDeletion: (nodeId: string) => void;
  removeRemoteNode: (nodeId: string) => void;
  applyRemotePreview: (
    nodeId: string,
    changes: { position?: Point; dimensions?: Dimensions },
  ) => void;
  acknowledgeRemotePreview: (nodeId: string) => void;
  setActiveTool: (tool: BoardTool) => void;
  selectNode: (nodeId: string | null) => void;
  setEditingNode: (nodeId: string | null) => void;
  requestDeleteNode: (nodeId: string) => void;
  clearPendingDelete: () => void;

  createNote: (position: Point, tone?: NodeTone) => CanvasNode;
  moveNode: (nodeId: string, position: Point) => void;
  updateNodeContent: (nodeId: string, content: string) => void;
  updateNodeTone: (nodeId: string, tone: NodeTone) => void;
  resizeNode: (nodeId: string, dimensions: Dimensions) => void;
  setNodeServerVersion: (nodeId: string, version: number, updatedAt: string) => void;
  markNodeSaved: (nodeId: string) => void;
  markNodeDeletedOnServer: (nodeId: string) => void;
  deleteNode: (nodeId: string) => void;
}

export const useBoardStore = create<BoardState>((set, get) => ({
  slateId: null,
  nodes: {},
  edges: {},
  selectedNodeId: null,
  editingNodeId: null,
  activeTool: "select",
  pendingDeleteNodeId: null,
  unsavedNodeIds: new Set(),
  remoteDeletedNodeIds: new Set(),
  persistedNodeIds: new Set(),
  remotePreviewNodeIds: new Set(),
  pendingSnapshots: {},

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
      editingNodeId: null,
      pendingDeleteNodeId: null,
      unsavedNodeIds: new Set(),
      remoteDeletedNodeIds: new Set(),
      persistedNodeIds: new Set(nodesList.map((node) => node.id)),
      remotePreviewNodeIds: new Set(),
      pendingSnapshots: {},
    });
  },

  setActiveTool: (tool) => set({ activeTool: tool, editingNodeId: null }),

  mergeRemoteNodes: (incomingNodes) =>
    set((state) => {
      let changed = false;
      const nodes = { ...state.nodes };
      const remoteIds = new Set(incomingNodes.map((node) => node.id));
      const remoteDeletedNodeIds = new Set(state.remoteDeletedNodeIds);
      const persistedNodeIds = new Set(state.persistedNodeIds);
      for (const id of Object.keys(nodes)) {
        if (!remoteIds.has(id) && persistedNodeIds.has(id) && !state.unsavedNodeIds.has(id)) {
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
          changed = true;
          remoteDeletedNodeIds.delete(remoteNode.id);
        }
      }
      return changed || persistedNodeIds.size !== state.persistedNodeIds.size
        ? { nodes, remoteDeletedNodeIds, persistedNodeIds }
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
      return {
        nodes,
        selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
        editingNodeId: state.editingNodeId === nodeId ? null : state.editingNodeId,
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
      // Exit text editing if clicking a different note or empty canvas
      editingNodeId: state.editingNodeId === nodeId ? state.editingNodeId : null,
    })),

  setEditingNode: (nodeId) =>
    set({
      selectedNodeId: nodeId,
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
            updatedAt: new Date().toISOString(),
          },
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
    })),

  markNodeDeletedOnServer: (nodeId) =>
    set((state) => ({
      persistedNodeIds: new Set([...state.persistedNodeIds].filter((id) => id !== nodeId)),
    })),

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
        selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
        editingNodeId: state.editingNodeId === nodeId ? null : state.editingNodeId,
        pendingDeleteNodeId: null,
        unsavedNodeIds: new Set([...state.unsavedNodeIds].filter((id) => id !== nodeId)),
      };
    }),
}));
