import { MAX_NOTE_CONTENT_LENGTH } from "@slate/shared";
import * as Y from "yjs";
import { CanvasNodeModel } from "#/models/node";

const MAX_COLLABORATION_UPDATE_BYTES = 256 * 1_024;
const MAX_COMPARE_AND_SWAP_ATTEMPTS = 8;
const COLLABORATION_COMPACTION_INTERVAL = 100;

export async function loadNoteCollaborationState(slateId: string, nodeId: string) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const node = await CanvasNodeModel.findOne({ _id: nodeId, slateId })
      .select("collaborationState")
      .lean();
    if (!node) throw new Error("Note not found.");
    if (!node.collaborationState) return null;

    const state = new Uint8Array(node.collaborationState);
    if (isValidCollaborationState(state)) return state;

    // Keep the regular HTML snapshot and let the next editor rebuild the Yjs state from it.
    // Match the corrupt bytes so a concurrent valid update is never overwritten.
    // eslint-disable-next-line no-await-in-loop
    const reset = await CanvasNodeModel.updateOne(
      { _id: nodeId, slateId, collaborationState: node.collaborationState },
      {
        $set: {
          collaborationState: null,
          collaborationVersion: 0,
          collaborationSeedOwner: null,
          collaborationSeedAt: null,
        },
      },
    );
    if (reset.modifiedCount === 1) return null;
  }

  throw new Error("Could not recover the shared note state.");
}

function isValidCollaborationState(state: Uint8Array) {
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, state);
    return true;
  } catch {
    return false;
  } finally {
    document.destroy();
  }
}

export async function applyNoteCollaborationUpdate({
  slateId,
  nodeId,
  update,
  content,
  actorId,
}: {
  slateId: string;
  nodeId: string;
  update: Uint8Array;
  content: string;
  actorId: string;
}) {
  if (update.byteLength === 0 || update.byteLength > MAX_COLLABORATION_UPDATE_BYTES) {
    throw new Error("This shared edit is too large to save.");
  }
  if (content.length > MAX_NOTE_CONTENT_LENGTH) {
    throw new Error("This note has reached its character limit.");
  }

  for (let attempt = 0; attempt < MAX_COMPARE_AND_SWAP_ATTEMPTS; attempt += 1) {
    // Each retry must read the version written by the previous compare-and-swap attempt.
    // eslint-disable-next-line no-await-in-loop
    const node = await CanvasNodeModel.findOne({ _id: nodeId, slateId })
      .select("collaborationState collaborationVersion")
      .lean();
    if (!node) throw new Error("Note not found.");

    const currentState = node.collaborationState ? new Uint8Array(node.collaborationState) : null;
    const mergedState = currentState ? Y.mergeUpdates([currentState, update]) : update;
    const nextVersion = (node.collaborationVersion ?? 0) + 1;
    const storedState =
      nextVersion % COLLABORATION_COMPACTION_INTERVAL === 0
        ? compactCollaborationState(mergedState)
        : mergedState;
    // The next write is a retry only after this atomic update reports a version race.
    // eslint-disable-next-line no-await-in-loop
    const result = await CanvasNodeModel.updateOne(
      { _id: nodeId, slateId, collaborationVersion: node.collaborationVersion ?? null },
      {
        $set: { collaborationState: Buffer.from(storedState), content, updatedBy: actorId },
        $inc: { collaborationVersion: 1 },
      },
    );
    if (result.modifiedCount === 1) return storedState;
  }

  throw new Error("The shared note is busy. Reconnect and try again.");
}

function compactCollaborationState(state: Uint8Array) {
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, state);
    return Y.encodeStateAsUpdate(document);
  } finally {
    document.destroy();
  }
}
