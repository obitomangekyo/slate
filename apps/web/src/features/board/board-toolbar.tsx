import { Minus, Plus } from "iconoir-react";
import { useCallback } from "react";
import { Button } from "#/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "#/components/ui/button-group";
import { ScrollArea, type ScrollBarOrientation } from "#/components/ui/scroll-area";
import { BoardActivityPopover } from "#/features/board/board-activity-popover";
import { useBoardStore } from "#/features/board/useBoardStore";

const TOOLBAR_SCROLLBARS: ScrollBarOrientation[] = ["horizontal"];

// Keep the board's everyday tools and its shared activity trail together in one floating dock.
export function BoardToolbar({
  slateId,
  canEdit,
  canViewHistory,
  onUndoHistory,
  onRedoHistory,
  historyPending,
  onZoomIn,
  onZoomOut,
  onResetZoom,
}: {
  slateId: string;
  canEdit: boolean;
  canViewHistory: boolean;
  onUndoHistory: () => void;
  onRedoHistory: () => void;
  historyPending: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
}) {
  const activeTool = useBoardStore((state) => state.activeTool);
  const setActiveTool = useBoardStore((state) => state.setActiveTool);
  const chooseSelectTool = useCallback(() => setActiveTool("select"), [setActiveTool]);
  const chooseNoteTool = useCallback(() => setActiveTool("note"), [setActiveTool]);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex justify-center px-4">
      <div className="pointer-events-auto relative grid w-fit max-w-full grid-cols-1 justify-items-center">
        <ScrollArea
          scrollbars={TOOLBAR_SCROLLBARS}
          className="bg-paper-raised border-line w-full max-w-full rounded-xl border p-1.5 shadow-lg"
        >
          <div className="flex w-max min-w-max items-center gap-1">
            {canEdit && (
              <>
                <ButtonGroup aria-label="Board editing tools" className="gap-1">
                  <Button
                    size="sm"
                    variant={activeTool === "select" ? "secondary" : "ghost"}
                    aria-pressed={activeTool === "select"}
                    onClick={chooseSelectTool}
                  >
                    Select
                  </Button>
                  <Button
                    size="sm"
                    variant={activeTool === "note" ? "secondary" : "ghost"}
                    aria-pressed={activeTool === "note"}
                    onClick={chooseNoteTool}
                  >
                    Note
                  </Button>
                </ButtonGroup>
                <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
                <ButtonGroup aria-label="Note deletion history" className="gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={historyPending}
                    aria-label="Undo last board change"
                    onClick={onUndoHistory}
                  >
                    Undo
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={historyPending}
                    aria-label="Redo last undone board change"
                    onClick={onRedoHistory}
                  >
                    Redo
                  </Button>
                </ButtonGroup>
                <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
              </>
            )}
            {canViewHistory && <BoardActivityPopover slateId={slateId} />}
            <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
            <ButtonGroup aria-label="Canvas zoom" className="gap-0">
              <Button size="icon-sm" variant="ghost" aria-label="Zoom out" onClick={onZoomOut}>
                <Minus aria-hidden="true" />
              </Button>
              <Button size="sm" variant="ghost" aria-label="Reset zoom" onClick={onResetZoom}>
                100%
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label="Zoom in" onClick={onZoomIn}>
                <Plus aria-hidden="true" />
              </Button>
            </ButtonGroup>
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
