import { Link, Minus, Plus } from "iconoir-react";
import { type ComponentProps, useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "#/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "#/components/ui/button-group";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "#/components/ui/carousel";
import { Kbd } from "#/components/ui/kbd";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { SlateActivityPopover } from "#/features/slate/slate-activity-popover";
import { SlatePresenceAvatars } from "#/features/slate/slate-presence";
import { SlateSyncIndicator } from "#/features/slate/slate-sync-indicator";
import { useSlateStore } from "#/features/slate/useSlateStore";
import { getConflictMode, setConflictMode } from "#/lib/slate-cache";
import type { SlatePresence } from "#/lib/slate-socket";

const TOOLBAR_CAROUSEL_OPTIONS = { align: "start", dragFree: true } satisfies ComponentProps<
  typeof Carousel
>["opts"];
const CONFLICT_MODE_ITEMS = [
  { value: "merge", label: "Auto merge" },
  { value: "review", label: "Review" },
];

// Keep the slate's everyday tools and its shared activity trail together in one floating dock.
export function SlateToolbar({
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
  onFrameAll,
  groupNotesByColor,
  alignNotes,
  summarizeNotes,
  exportNotes,
}: {
  slateId: string;
  actorId?: string;
  presenceUsers: SlatePresence["users"];
  canEdit: boolean;
  canViewHistory: boolean;
  onUndoHistory: () => void;
  onRedoHistory: () => void;
  historyPending: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onFrameAll: () => void;
  groupNotesByColor: () => void;
  alignNotes: () => void;
  summarizeNotes: () => void;
  exportNotes: () => void;
}) {
  const activeTool = useSlateStore((state) => state.activeTool);
  const setActiveTool = useSlateStore((state) => state.setActiveTool);
  const canConnect = useSlateStore((state) => Object.keys(state.nodes).length > 1);
  const hasOtherCollaborators = presenceUsers.some((user) => user.userId !== actorId);
  const [conflictMode, setConflictModeState] = useState<"merge" | "review">("merge");
  useEffect(() => {
    void getConflictMode().then(setConflictModeState);
  }, []);
  const handleConflictModeChange = useCallback((value: "merge" | "review" | null) => {
    if (value !== "merge" && value !== "review") return;
    setConflictModeState(value);
    void setConflictMode(value);
  }, []);
  const chooseSelectTool = useCallback(() => setActiveTool("select"), [setActiveTool]);
  const chooseNoteTool = useCallback(() => setActiveTool("note"), [setActiveTool]);
  const chooseConnectTool = useCallback(() => {
    if (!canConnect) return;
    setActiveTool(activeTool === "connect" ? "select" : "connect");
  }, [activeTool, canConnect, setActiveTool]);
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
        disabled={!canConnect}
        onClick={chooseConnectTool}
      >
        <Link aria-hidden="true" />
        Connect
      </Button>
    ),
    [activeTool, canConnect, chooseConnectTool],
  );
  const undoTrigger = useMemo(
    () => (
      <Button
        size="sm"
        variant="ghost"
        disabled={historyPending}
        aria-label="Undo last slate change"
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
        aria-label="Redo last undone slate change"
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
  const frameTrigger = useMemo(
    () => (
      <Button size="sm" variant="ghost" aria-keyshortcuts="F" onClick={onFrameAll}>
        Frame
      </Button>
    ),
    [onFrameAll],
  );
  const groupTrigger = useMemo(
    () => (
      <Button size="sm" variant="ghost" aria-keyshortcuts="G" onClick={groupNotesByColor}>
        Group
      </Button>
    ),
    [groupNotesByColor],
  );
  const alignTrigger = useMemo(
    () => (
      <Button size="sm" variant="ghost" aria-keyshortcuts="A" onClick={alignNotes}>
        Align
      </Button>
    ),
    [alignNotes],
  );
  const summarizeTrigger = useMemo(
    () => (
      <Button size="sm" variant="ghost" aria-keyshortcuts="S" onClick={summarizeNotes}>
        Summarize
      </Button>
    ),
    [summarizeNotes],
  );
  const exportTrigger = useMemo(
    () => (
      <Button size="sm" variant="ghost" aria-keyshortcuts="E" onClick={exportNotes}>
        Export
      </Button>
    ),
    [exportNotes],
  );

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 container mx-auto flex justify-center px-4">
      <Carousel
        opts={TOOLBAR_CAROUSEL_OPTIONS}
        data-prevent-slate-pan
        className="slate-toolbar-carousel bg-paper-raised border-line pointer-events-auto w-fit max-w-full rounded-sm border p-1.5 shadow-lg"
      >
        <CarouselContent className="ml-0 items-center gap-1">
          <CarouselItem className="flex basis-auto items-center gap-1 pl-0">
            {canEdit && (
              <>
                <SlateSyncIndicator slateId={slateId} {...(actorId && { actorId })} />
                <Select
                  value={conflictMode}
                  onValueChange={handleConflictModeChange}
                  items={CONFLICT_MODE_ITEMS}
                >
                  <SelectTrigger aria-label="Conflict handling" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CONFLICT_MODE_ITEMS.map(({ value, label }) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
              </>
            )}
            <SlatePresenceAvatars users={presenceUsers} {...(actorId && { actorId })} />
            {hasOtherCollaborators && (
              <ButtonGroupSeparator orientation="vertical" className="mx-1 h-5" />
            )}
          </CarouselItem>
          {canEdit && (
            <CarouselItem className="flex basis-auto items-center gap-1 pl-0">
              <ButtonGroup aria-label="Slate editing tools" className="gap-1">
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
              <ButtonGroup aria-label="Slate organization tools" className="gap-1">
                <Tooltip>
                  <TooltipTrigger render={frameTrigger} />
                  <TooltipContent>
                    Fit all notes in view <Kbd>F</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={groupTrigger} />
                  <TooltipContent>
                    Group notes by color <Kbd>G</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={alignTrigger} />
                  <TooltipContent>
                    Arrange notes in a grid <Kbd>A</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={summarizeTrigger} />
                  <TooltipContent>
                    Create a digest from note openings <Kbd>S</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={exportTrigger} />
                  <TooltipContent>
                    Download slate as Markdown <Kbd>E</Kbd>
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
            </CarouselItem>
          )}
          {canViewHistory && (
            <CarouselItem className="flex basis-auto items-center gap-1 pl-0">
              <SlateActivityPopover slateId={slateId} />
            </CarouselItem>
          )}

          <CarouselItem className="basis-auto pl-0">
            <ButtonGroup aria-label="Slate zoom" className="gap-0">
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
          </CarouselItem>
        </CarouselContent>
        <CarouselPrevious className="ml-0" />
        <CarouselNext className="mr-0" />
      </Carousel>
    </div>
  );
}
