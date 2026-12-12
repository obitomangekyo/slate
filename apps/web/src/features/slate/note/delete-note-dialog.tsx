import { useCallback } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { useSlateStore } from "#/features/slate/useSlateStore";

export function DeleteNoteDialog() {
  const pendingNodeId = useSlateStore((state) => state.pendingDeleteNodeId);
  const clearPendingDelete = useSlateStore((state) => state.clearPendingDelete);
  const deleteNode = useSlateStore((state) => state.deleteNode);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) clearPendingDelete();
    },
    [clearPendingDelete],
  );
  const handleConfirmDelete = useCallback(() => {
    // Deletion, edge removal and undo history are handled together in the store.
    if (pendingNodeId) deleteNode(pendingNodeId);
  }, [deleteNode, pendingNodeId]);

  return (
    <AlertDialog open={pendingNodeId !== null} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="border-line bg-paper-raised text-ink rounded-sm border shadow-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this note?</AlertDialogTitle>
          <AlertDialogDescription>
            The note and its connections will be removed from this slate. You can undo the deletion
            with Ctrl+Z.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep note</AlertDialogCancel>
          <AlertDialogAction variant="clay" onClick={handleConfirmDelete}>
            Delete note
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
