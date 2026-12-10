import type { SlateSummary } from "@slate/shared";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { formatDistanceToNow } from "date-fns";
import parse from "html-react-parser";
import { NavArrowRight, Star } from "iconoir-react";
import type { ComponentProps, CSSProperties, ReactElement } from "react";
import { useCallback, useMemo } from "react";
import { useMeasure } from "react-use";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import { Skeleton } from "#/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { NOTE_CONTENT_CLASS_NAME, sanitizeNoteContent } from "#/features/board/note-content";
import type { SlatePresence } from "#/lib/board-socket";
import { useToggleStarredMutation } from "#/lib/slates";

function SlatePreview({ slate }: { slate: SlateSummary }) {
  const [previewRef, previewRect] = useMeasure<HTMLDivElement>();
  const boardBounds = useMemo(() => {
    if (slate.previewNodes.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
    const left = Math.min(...slate.previewNodes.map((node) => node.position.x));
    const top = Math.min(...slate.previewNodes.map((node) => node.position.y));
    const right = Math.max(
      ...slate.previewNodes.map((node) => node.position.x + node.dimensions.width),
    );
    const bottom = Math.max(
      ...slate.previewNodes.map((node) => node.position.y + node.dimensions.height),
    );
    const padding = 24;
    return {
      x: left - padding,
      y: top - padding,
      width: right - left + padding * 2,
      height: bottom - top + padding * 2,
    };
  }, [slate.previewNodes]);
  const scale = Math.min(
    1,
    (previewRect.width - 20) / boardBounds.width,
    (previewRect.height - 20) / boardBounds.height,
  );
  const boardStyle = useMemo(
    () =>
      ({
        position: "absolute",
        left: "50%",
        top: "50%",
        width: boardBounds.width,
        height: boardBounds.height,
        marginLeft: -boardBounds.width / 2,
        marginTop: -boardBounds.height / 2,
        transform: `scale(${Math.max(0, scale)})`,
        transformOrigin: "center",
      }) satisfies CSSProperties,
    [boardBounds.height, boardBounds.width, scale],
  );

  return (
    <figure
      ref={previewRef}
      aria-label={`Canvas preview with ${slate.previewNodes.length} visible ${slate.previewNodes.length === 1 ? "note" : "notes"}`}
      className="bg-paper from-line/33 border-line relative grid h-36 overflow-hidden rounded-t-[inherit] border-b bg-radial from-[1px] to-transparent to-[1.1px] bg-size-[6px_6px] *:[grid-area:1/1]"
    >
      {slate.previewNodes.length ? (
        <div aria-hidden="true">
          <div style={boardStyle}>
            {slate.previewNodes.map((node) => (
              <SlatePreviewNote key={node.id} node={node} boardBounds={boardBounds} />
            ))}
          </div>
        </div>
      ) : (
        <div className="text-muted grid place-content-center text-xs">
          <p>An open canvas, ready for ideas</p>
        </div>
      )}
      <span className="bg-paper-raised/90 text-muted mr-3 mb-2 self-end justify-self-end rounded-xs px-2 py-1 text-[10px]">
        {slate.nodeCount} {slate.nodeCount === 1 ? "item" : "items"}
      </span>
    </figure>
  );
}

function SlatePreviewNote({
  node,
  boardBounds,
}: {
  node: SlateSummary["previewNodes"][number];
  boardBounds: { x: number; y: number; width: number; height: number };
}) {
  const style = useMemo(
    () => ({
      left: node.position.x - boardBounds.x,
      top: node.position.y - boardBounds.y,
      width: node.dimensions.width,
      height: node.dimensions.height,
      ...(node.color && { backgroundColor: node.color }),
    }),
    [
      boardBounds.x,
      boardBounds.y,
      node.dimensions.height,
      node.dimensions.width,
      node.position.x,
      node.position.y,
      node.color,
    ],
  );
  const content = useMemo(() => sanitizeNoteContent(node.content), [node.content]);

  return (
    <div
      className={cn(
        "absolute box-border overflow-hidden rounded-sm border p-3.5 text-sm/relaxed shadow-sm",
        NOTE_PREVIEW_TONES[node.tone],
      )}
      style={style}
    >
      <div className={cn("note-content--preview", NOTE_CONTENT_CLASS_NAME)}>
        {node.content.trim() ? parse(content) : null}
      </div>
    </div>
  );
}

const NOTE_PREVIEW_TONES = {
  paper: "border-line bg-paper-raised text-ink",
  mineral: "border-mineral/45 bg-[#E5EFEC] text-ink",
  clay: "border-clay/45 bg-[#F3E4E1] text-ink",
  citron: "border-ink/20 bg-[#F1F0D5] text-ink",
} as const;

const EMPTY_PRESENCE: SlatePresence["users"] = [];

function getInitials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase() ?? "")
    .join("");
}

type TooltipRender = Exclude<
  NonNullable<ComponentProps<typeof TooltipTrigger>["render"]>,
  ReactElement
>;

function SlatePresenceAvatars({ users }: { users: SlatePresence["users"] }) {
  const visibleUsers = useMemo(() => users.slice(0, 4), [users]);
  const activeCount = users.filter((user) => user.status === "active").length;
  const awayCount = users.length - activeCount;
  const roster = users.map((user) => `${user.name} (${user.status})`).join(", ");
  const renderTrigger: TooltipRender = useCallback(
    (props) => (
      <button
        {...props}
        type="button"
        aria-label={`${users.length} people in this slate: ${roster}`}
        className="text-muted hover:text-ink focus-visible:outline-mineral pointer-events-auto flex items-center gap-2 rounded-xs text-xs focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <AvatarGroup>
          {visibleUsers.map((user) => (
            <Avatar key={user.userId} className="size-5" aria-hidden="true">
              <AvatarFallback className="bg-paper text-ink flex size-full items-center justify-center rounded-full text-[9px] font-medium">
                {getInitials(user.name)}
              </AvatarFallback>
              <AvatarBadge
                className={cn("ring-paper-raised size-1.5!", {
                  "bg-muted": user.status === "away",
                  "bg-mineral": user.status !== "away",
                })}
              />
            </Avatar>
          ))}
          {users.length > visibleUsers.length ? (
            <AvatarGroupCount className="bg-paper ring-paper-raised size-5 text-[9px]">
              +{users.length - visibleUsers.length}
            </AvatarGroupCount>
          ) : null}
        </AvatarGroup>
        <span>
          {activeCount > 0
            ? awayCount > 0
              ? `Here now · ${awayCount} away`
              : "Here now"
            : `${awayCount} away`}
        </span>
      </button>
    ),
    [activeCount, awayCount, roster, users.length, visibleUsers],
  );

  return (
    <Tooltip>
      <TooltipTrigger render={renderTrigger} />
      <TooltipContent>
        <p className="font-medium">In this slate</p>
        <ul>
          {users.map((user) => (
            <li key={user.userId}>
              {user.name} · {user.status}
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

export function RecentSlateCard({
  slate,
  actorId,
  presenceUsers = EMPTY_PRESENCE,
}: {
  slate: SlateSummary;
  actorId: string;
  presenceUsers?: SlatePresence["users"];
}) {
  const starMutation = useToggleStarredMutation();
  const otherPresenceUsers = useMemo(
    () => presenceUsers.filter((user) => user.userId !== actorId),
    [actorId, presenceUsers],
  );
  const slateRouteParams = useMemo(() => ({ slateId: slate.id }), [slate.id]);
  const toggleStar = useCallback(
    () => starMutation.mutate({ slateId: slate.id, starred: !slate.starred }),
    [slate.id, slate.starred, starMutation],
  );

  return (
    <article className="group border-line bg-paper-raised hover:border-mineral grid min-h-60 rounded-sm border shadow-sm transition duration-200 *:[grid-area:1/1] hover:-translate-y-0.5 hover:shadow-lg">
      <Link
        to="/s/$slateId"
        params={slateRouteParams}
        aria-label={`Open ${slate.title}`}
        className="focus-visible:outline-mineral flex flex-1 flex-col rounded-[inherit] focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <SlatePreview slate={slate} />
        <div className="flex flex-1 items-start justify-between gap-3 p-3">
          <div className="min-w-0">
            <h3 className="group-hover:text-mineral-dark truncate font-medium tracking-tight">
              {slate.title}
            </h3>
            <p className="text-muted mt-1 text-xs">
              Edited {formatDistanceToNow(new Date(slate.updatedAt), { addSuffix: true })}
            </p>
          </div>
          <NavArrowRight
            aria-hidden="true"
            className="text-muted mt-0.5 size-4 shrink-0 transition-transform group-hover:translate-x-0.5"
          />
        </div>
      </Link>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={slate.starred ? "Remove from starred" : "Add to starred"}
        aria-pressed={slate.starred}
        disabled={starMutation.isPending}
        onClick={toggleStar}
        className="bg-paper-raised/95 mt-2 mr-2 self-start justify-self-end rounded-full shadow-sm"
      >
        <Star className={cn({ "fill-citron text-citron-dark": slate.starred })} />
      </Button>
      {otherPresenceUsers.length > 0 ? (
        <div className="border-line pointer-events-none flex justify-end self-end border-t px-3 py-2">
          <SlatePresenceAvatars users={otherPresenceUsers} />
        </div>
      ) : null}
    </article>
  );
}

export function RecentSlateCardSkeleton() {
  // Match the real card's shape so the grid doesn't jump when slate data arrives.
  return (
    <article
      aria-hidden="true"
      className="border-line bg-paper-raised flex min-h-60 flex-col rounded-sm border"
    >
      <div className="bg-paper border-line relative h-36 overflow-hidden rounded-t-[inherit] border-b">
        <Skeleton className="absolute top-5 left-[12%] h-7 w-20 -rotate-2 rounded-xs" />
        <Skeleton className="absolute top-10 left-[48%] h-8 w-24 rotate-1 rounded-xs" />
        <Skeleton className="absolute top-2 right-2 size-7 rounded-full" />
        <Skeleton className="absolute right-3 bottom-2 h-4 w-12" />
      </div>
      <div className="flex flex-1 items-start justify-between gap-3 p-3">
        <div className="min-w-0 flex-1">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="mt-2 h-3 w-1/2" />
        </div>
        <Skeleton className="mt-0.5 size-4 rounded-full" />
      </div>
    </article>
  );
}
