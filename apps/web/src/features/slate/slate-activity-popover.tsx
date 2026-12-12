import type { ApiSuccessResponse, SlateActivity } from "@slate/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Clock, Link, RefreshDouble } from "iconoir-react";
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
import { Skeleton } from "#/components/ui/skeleton";
import { api } from "#/lib/api";

const ACTIVITY_PAGE_SIZE = 25;
const ACTIVITY_SCROLLBARS: ScrollBarOrientation[] = ["vertical"];
const initialPageParam: string | null = null;

// Activity has its own query and scroll container so the slate dock stays focused on slate tools.
export function SlateActivityPopover({ slateId }: { slateId: string }) {
  const [open, setOpen] = useState(false);
  const activityQuery = useInfiniteQuery({
    queryKey: ["slates", slateId, "activity"],
    initialPageParam,
    queryFn: async ({ pageParam }) => {
      const { data } = await api.get<
        ApiSuccessResponse<{ activities: SlateActivity[]; nextCursor: string | null }>
      >(`/slates/${slateId}/activity`, {
        params: { limit: ACTIVITY_PAGE_SIZE, ...(pageParam && { cursor: pageParam }) },
      });
      return data.data;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: open,
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage, refetch } = activityQuery;
  const historyTrigger = useMemo(
    () => (
      <Button size="sm" variant="ghost" aria-label="Slate activity" className="rounded-[inherit]">
        History
      </Button>
    ),
    [],
  );
  const handleRetry = useCallback(() => refetch(), [refetch]);
  const activities = activityQuery.data?.pages.flatMap((page) => page.activities) ?? [];
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) {
      fetchNextPage();
    }
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  const setActivityViewport = useCallback(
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

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={historyTrigger} />
      <PopoverContent
        side="top"
        align="center"
        className="w-[min(25rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
      >
        <PopoverHeader className="border-line border-b px-4 py-3">
          <PopoverTitle className="text-sm font-semibold">Slate activity</PopoverTitle>
          <PopoverDescription className="text-xs">
            Recent changes from everyone on this slate
          </PopoverDescription>
        </PopoverHeader>
        <ScrollArea
          viewportRef={setActivityViewport}
          className="h-[min(60vh,28rem)] min-h-28"
          scrollbars={ACTIVITY_SCROLLBARS}
        >
          <ol aria-label="Recent slate changes" className="divide-line divide-y">
            {activityQuery.isPending && <ActivitySkeleton />}
            {activityQuery.isError && (
              <li className="px-4 py-7 text-center">
                <p className="text-sm font-medium">Couldn&apos;t load slate activity</p>
                <p className="text-muted mt-1 text-xs">
                  Try again when the connection is available.
                </p>
                <Button className="mt-3" size="sm" variant="outline" onClick={handleRetry}>
                  <RefreshDouble /> Try again
                </Button>
              </li>
            )}
            {activityQuery.isSuccess && activities.length === 0 && (
              <li className="grid justify-items-center px-6 py-9 text-center">
                <span className="bg-mineral/10 text-mineral-dark mb-3 grid size-10 place-items-center rounded-full">
                  <Clock className="size-5" />
                </span>
                <p className="text-sm font-medium">A fresh start</p>
                <p className="text-muted mt-1 max-w-52 text-xs leading-relaxed">
                  Saved changes will appear here as you and your collaborators work.
                </p>
              </li>
            )}
            {activities.map((activity) => (
              <ActivityItem key={activity.id} activity={activity} />
            ))}
            {activityQuery.isFetchingNextPage && <ActivitySkeleton rows={2} />}
            {activityQuery.hasNextPage && !activityQuery.isFetchingNextPage && (
              <li className="p-2 text-center">
                <Button size="sm" variant="ghost" onClick={loadMore}>
                  Load more activity
                </Button>
              </li>
            )}
            {activityQuery.isSuccess && !activityQuery.hasNextPage && activities.length > 0 && (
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

function ActivitySkeleton({ rows = 4 }: { rows?: number }) {
  const skeletonKeys = [
    "activity-row-one",
    "activity-row-two",
    "activity-row-three",
    "activity-row-four",
  ];
  return (
    <>
      {skeletonKeys.slice(0, rows).map((key) => (
        <li key={key} aria-hidden="true" className="px-4 py-3.5">
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="mt-2 h-3 w-2/5" />
        </li>
      ))}
    </>
  );
}

function ActivityItem({ activity }: { activity: SlateActivity }) {
  const isConnectionChange = activity.action.startsWith("edge.");
  return (
    <li className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 items-start gap-2">
        {isConnectionChange && (
          <Link aria-hidden="true" className="text-mineral-dark mt-0.5 size-3.5 shrink-0" />
        )}
        <div className="min-w-0">
          <p className="text-ink text-sm leading-snug">
            <span className="font-medium">{activity.actorName}</span> {activity.summary}
          </p>
          <time className="text-muted mt-1.5 block text-xs" dateTime={activity.createdAt}>
            {formatDistanceToNow(new Date(activity.createdAt), { addSuffix: true })}
          </time>
          {activity.historyAction === "undo" && activity.redoAvailable ? (
            <span className="text-mineral-dark mt-1 block text-xs">Ready to redo</span>
          ) : activity.undoneAt ? (
            <span className="text-muted mt-1 block text-xs">
              {activity.historyAction === "undo" ? "Redone" : "Undone"}
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}
