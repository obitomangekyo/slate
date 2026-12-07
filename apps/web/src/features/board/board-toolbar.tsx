import { Link, Minus, Plus } from "iconoir-react";
import { useCallback, useMemo } from "react";
import { Button } from "#/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "#/components/ui/button-group";
import { Kbd } from "#/components/ui/kbd";
import { ScrollArea, type ScrollBarOrientation } from "#/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { BoardActivityPopover } from "#/features/board/board-activity-popover";
import { BoardPresence } from "#/features/board/board-presence";
import { BoardSyncIndicator } from "#/features/board/board-sync-indicator";
import { useBoardStore } from "#/features/board/useBoardStore";
import type { SlatePresence } from "#/lib/board-socket";

const TOOLBAR_SCROLLBARS: ScrollBarOrientation[] = ["horizontal"];

// Keep the board's everyday tools and its shared activity trail together in one floating dock.
export function BoardToolbar({
  slateId,
  actorId,
  presenceUsers,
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
  actorId: string | null;
  presenceUsers: SlatePresence["users"];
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
  const hasOtherCollaborators = presenceUsers.some((user) => user.userId !== actorId);
  const chooseSelectTool = useCallback(() => setActiveTool("select"), [setActiveTool]);
  const chooseNoteTool = useCallback(() => setActiveTool("note"), [setActiveTool]);
  const chooseConnectTool = useCallback(
    () => setActiveTool(activeTool === "connect" ? "select" : "connect"),
    [activeTool, setActiveTool],
  );

  const selectTrigger = useMemo(
    () => (
      <Button
        size="sm"
        variant={activeTool === "select" ? "secondary" : "ghost"}
        aria-pressed={activeTool === "select"}
        aria-keyshortcuts="V"
        onClick={chooseSelectTool}
      >
        Select
      </Button>
    ),
    [activeTool, chooseSelectTool],
  );
  const noteTrigger = useMemo(
    () => (
      <Button
        size="sm"
        variant={activeTool === "note" ? "secondary" : "ghost"}
        aria-pressed={activeTool === "note"}
        aria-keyshortcuts="T"
        onClick={chooseNoteTool}
      >
        Note
      </Button>
    ),
    [activeTool, chooseNoteTool],
  );
  const connectTrigger = useMemo(
    () => (
      <Button
        size="sm"
        variant={activeTool === "connect" ? "secondary" : "ghost"}
        aria-pressed={activeTool === "connect"}
        aria-keyshortcuts="C"
        onClick={chooseConnectTool}
      >
        <Link aria-hidden="true" />
        Connect
      </Button>
    ),
    [activeTool, chooseConnectTool],
  );
  const undoTrigger = useMemo(
    () => (
      <Button
        size="sm"
        variant="ghost"
        disabled={historyPending}
        aria-label="Undo last board change"
        aria-keyshortcuts="Control+Z Meta+Z"
        onClick={onUndoHistory}
      >
        Undo
      </Button>
    ),
    [historyPending, onUndoHistory],
  );
  const redoTrigger = useMemo(
    () => (
      <Button
        size="sm"
        variant="ghost"
        disabled={historyPending}
        aria-label="Redo last undone board change"
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y"
        onClick={onRedoHistory}
      >
        Redo
      </Button>
    ),
    [historyPending, onRedoHistory],
  );
  const zoomOutTrigger = useMemo(
    () => (
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Zoom out"
        aria-keyshortcuts="Control+- Meta+-"
        onClick={onZoomOut}
      >
        <Minus aria-hidden="true" />
      </Button>
    ),
    [onZoomOut],
  );
  const resetZoomTrigger = useMemo(
    () => (
      <Button
        size="sm"
        variant="ghost"
        aria-label="Reset zoom"
        aria-keyshortcuts="Control+0 Meta+0"
        onClick={onResetZoom}
      >
        100%
      </Button>
    ),
    [onResetZoom],
  );
  const zoomInTrigger = useMemo(
    () => (
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Zoom in"
        aria-keyshortcuts="Control+= Meta+="
        onClick={onZoomIn}
      >
        <Plus aria-hidden="true" />
      </Button>
    ),
    [onZoomIn],
  );

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex justify-center px-4">
      <ScrollArea
        scrollbars={TOOLBAR_SCROLLBARS}
        className="bg-paper-raised border-line pointer-events-auto flex w-fit max-w-full rounded-sm border p-1.5 shadow-lg"
      >
        <div className="flex w-max min-w-max flex-1 items-center gap-1 rounded-xs">
          {canEdit && (
            <>
              <BoardSyncIndicator />
              <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
            </>
          )}
          <BoardPresence users={presenceUsers} actorId={actorId} />
          {hasOtherCollaborators && (
            <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
          )}
          {canEdit && (
            <>
              <ButtonGroup aria-label="Board editing tools" className="gap-1">
                <Tooltip>
                  <TooltipTrigger render={selectTrigger} />
                  <TooltipContent>
                    Select tool <Kbd>V</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={noteTrigger} />
                  <TooltipContent>
                    Note tool <Kbd>T</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={connectTrigger} />
                  <TooltipContent>
                    Connect two notes <Kbd>C</Kbd>
                  </TooltipContent>
                </Tooltip>
              </ButtonGroup>
              <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
              <ButtonGroup aria-label="Note deletion history" className="gap-1">
                <Tooltip>
                  <TooltipTrigger render={undoTrigger} />
                  <TooltipContent>
                    Undo <Kbd>Ctrl/Cmd</Kbd>
                    <Kbd>Z</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={redoTrigger} />
                  <TooltipContent>
                    Redo <Kbd>Ctrl/Cmd</Kbd>
                    <Kbd>Shift</Kbd>
                    <Kbd>Z</Kbd>
                  </TooltipContent>
                </Tooltip>
              </ButtonGroup>
              <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
            </>
          )}
          {canViewHistory && (
            <>
              <BoardActivityPopover slateId={slateId} />
              <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
            </>
          )}

          <ButtonGroup aria-label="Canvas zoom" className="gap-0">
            <Tooltip>
              <TooltipTrigger render={zoomOutTrigger} />
              <TooltipContent>
                Zoom out <Kbd>Ctrl/Cmd</Kbd>
                <Kbd>-</Kbd>
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger render={resetZoomTrigger} />
              <TooltipContent>
                Reset zoom <Kbd>Ctrl/Cmd</Kbd>
                <Kbd>0</Kbd>
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger render={zoomInTrigger} />
              <TooltipContent>
                Zoom in <Kbd>Ctrl/Cmd</Kbd>
                <Kbd>=</Kbd>
              </TooltipContent>
            </Tooltip>
          </ButtonGroup>
        </div>
      </ScrollArea>
    </div>
  );
}
