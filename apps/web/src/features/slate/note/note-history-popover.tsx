import type { ApiSuccessResponse } from "@slate/shared";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Clock, Xmark } from "iconoir-react";
import { useCallback, useMemo, useState } from "react";
import { Button } from "#/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "#/components/ui/popover";
import { ScrollArea, type ScrollBarOrientation } from "#/components/ui/scroll-area";
import { toastManager } from "#/components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { api } from "#/lib/api";

const NOTE_HISTORY_PAGE_SIZE = 25;
const NOTE_HISTORY_SCROLLBARS: ScrollBarOrientation[] = ["vertical"];
const initialPageParam: string | null = null;

type Revision = {
  id: string;
  actorId: string;
  actorName: string;
  content: string;
  color: string;
  dimensions: { width: number; height: number };
  sourceRevisionId: string | null;
  createdAt: string;
};

export function NoteHistoryPopover({
  slateId,
  nodeId,
  canEdit,
  onRestore,
}: {
  slateId: string;
  nodeId: string;
  canEdit: boolean;
  onRestore: (content: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const renderHistoryButton = useMemo(
    () => (
      <Button size="icon" variant="ghost">
        <Clock aria-hidden="true" />
      </Button>
    ),
    [],
  );
  const trigger = useMemo(
    () => <PopoverTrigger render={renderHistoryButton} />,
    [renderHistoryButton],
  );
  const query = useInfiniteQuery({
    queryKey: ["slates", slateId, "notes", nodeId, "history"],
    initialPageParam,
    enabled: open,
    queryFn: async ({ pageParam }) => {
      const { data } = await api.get<
        ApiSuccessResponse<{ revisions: Revision[]; nextCursor: string | null }>
      >(`/slates/${slateId}/notes/${nodeId}/history`, {
        params: {
          limit: NOTE_HISTORY_PAGE_SIZE,
          ...(pageParam && { cursor: pageParam }),
        },
      });
      return data.data;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage, refetch } = query;
  const revisions = query.data?.pages.flatMap((page) => page.revisions) ?? [];
  const handleRetry = useCallback(() => refetch(), [refetch]);
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  const setHistoryViewport = useCallback(
    (viewport: HTMLDivElement | null) => {
      if (!viewport) return;
      const handleScroll = () => {
        if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 72) loadMore();
      };

      viewport.addEventListener("scroll", handleScroll);
      return () => viewport.removeEventListener("scroll", handleScroll);
    },
    [loadMore],
  );
  const restore = useCallback(
    async (revision: Revision) => {
      try {
        const { data } = await api.post<ApiSuccessResponse<{ content: string }>>(
          `/slates/${slateId}/notes/${nodeId}/history/${revision.id}/restore`,
        );
        onRestore(data.data.content);
        await queryClient.invalidateQueries({
          queryKey: ["slates", slateId, "notes", nodeId, "history"],
        });
        toastManager.add({ type: "success", title: "Note revision restored" });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not restore revision",
          description: error instanceof Error ? error.message : "Try again.",
        });
      }
    },
    [nodeId, onRestore, queryClient, slateId],
  );
  const step = useCallback(
    async (direction: "undo" | "redo") => {
      try {
        const { data } = await api.post<ApiSuccessResponse<{ content: string }>>(
          `/slates/${slateId}/notes/${nodeId}/history/step`,
          { direction },
        );
        onRestore(data.data.content);
        await queryClient.invalidateQueries({
          queryKey: ["slates", slateId, "notes", nodeId, "history"],
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: `Could not ${direction} note history`,
          description: error instanceof Error ? error.message : "Try again.",
        });
      }
    },
    [nodeId, onRestore, queryClient, slateId],
  );
  const handleUndo = useCallback(() => step("undo"), [step]);
  const handleRedo = useCallback(() => step("redo"), [step]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipContent>Note history</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" className="w-[min(24rem,calc(100vw-1.5rem))] p-0">
        <PopoverHeader className="border-line border-b px-4 py-3">
          <PopoverTitle className="text-sm">Note history</PopoverTitle>
          <PopoverDescription className="text-xs">
            Saved content checkpoints for this note
          </PopoverDescription>
        </PopoverHeader>
        {canEdit && (
          <div className="flex gap-2 border-b p-2">
            <Button size="sm" variant="outline" onClick={handleUndo}>
              Undo note change
            </Button>
            <Button size="sm" variant="outline" onClick={handleRedo}>
              Redo note change
            </Button>
          </div>
        )}
        <ScrollArea
          viewportRef={setHistoryViewport}
          className="h-[min(60vh,20rem)] min-h-28"
          scrollbars={NOTE_HISTORY_SCROLLBARS}
        >
          <ol aria-label="Note revisions" className="divide-y">
            {query.isPending && <li className="p-4 text-sm">Loading history…</li>}
            {query.isLoadingError && (
              <li className="p-4 text-center">
                <p className="text-sm">Couldn&apos;t load note history.</p>
                <Button className="mt-2" size="sm" variant="outline" onClick={handleRetry}>
                  Try again
                </Button>
              </li>
            )}
            {query.isSuccess && revisions.length === 0 && (
              <li className="p-4 text-sm">No saved revisions yet.</li>
            )}
            {revisions.map((revision) => (
              <RevisionRow
                key={revision.id}
                revision={revision}
                canEdit={canEdit}
                restore={restore}
              />
            ))}
            {query.isFetchNextPageError && (
              <li className="p-2 text-center">
                <p className="text-muted mb-1 text-xs">Couldn&apos;t load more revisions.</p>
                <Button size="sm" variant="outline" onClick={loadMore}>
                  Try again
                </Button>
              </li>
            )}
            {isFetchingNextPage && (
              <li className="text-muted p-3 text-center text-xs">Loading more revisions…</li>
            )}
            {hasNextPage && !isFetchingNextPage && !query.isFetchNextPageError && (
              <li className="p-2 text-center">
                <Button size="sm" variant="ghost" onClick={loadMore}>
                  Load more revisions
                </Button>
              </li>
            )}
            {query.isSuccess && !hasNextPage && revisions.length > 0 && (
              <li className="text-muted px-4 py-3 text-center text-[11px]">
                You&apos;re all caught up
              </li>
            )}
          </ol>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

function RevisionRow({
  revision,
  canEdit,
  restore,
}: {
  revision: Revision;
  canEdit: boolean;
  restore: (revision: Revision) => Promise<void>;
}) {
  const handleRestore = useCallback(() => restore(revision), [restore, revision]);
  return (
    <li className="flex items-center justify-between gap-3 p-3">
      <div className="min-w-0">
        <p className="truncate text-sm">{revision.actorName}</p>
        {/* Show the saved look so similarly timed checkpoints are easier to tell apart. */}
        <p className="text-muted text-xs">
          {revision.dimensions.width} <Xmark aria-hidden="true" /> {revision.dimensions.height}
        </p>
        <time className="text-muted text-xs" dateTime={revision.createdAt}>
          {formatDistanceToNow(new Date(revision.createdAt), { addSuffix: true })}
        </time>
      </div>
      {canEdit && (
        <Button size="sm" variant="outline" onClick={handleRestore}>
          Restore
        </Button>
      )}
    </li>
  );
}
