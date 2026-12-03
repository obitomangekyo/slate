import type { SlateSummary } from "@slate/shared";
import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import parse from "html-react-parser";
import { NavArrowRight, Star } from "iconoir-react";
import type { ComponentProps, CSSProperties, ReactElement } from "react";
import { useCallback, useMemo } from "react";
import { useMeasure } from "react-use";
import { Avatar, AvatarBadge, AvatarGroup, AvatarGroupCount } from "#/components/ui/avatar";
import { Button } from "#/components/ui/button";
import { Skeleton } from "#/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { sanitizeNoteContent } from "#/features/board/note-content";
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
        backgroundImage: "radial-gradient(circle, var(--color-line) 1px, transparent 1.1px)",
        backgroundSize: "24px 24px",
      }) satisfies CSSProperties,
    [boardBounds.height, boardBounds.width, scale],
  );

  return (
    <figure
      ref={previewRef}
      aria-label={`Canvas preview with ${slate.previewNodes.length} visible notes`}
      className="bg-paper border-line relative h-36 overflow-hidden rounded-t-[inherit] border-b"
    >
      {slate.previewNodes.length ? (
        <div aria-hidden="true" className="absolute inset-0">
          <div style={boardStyle}>
            {slate.previewNodes.map((node) => (
              <SlatePreviewNote key={node.id} node={node} boardBounds={boardBounds} />
            ))}
          </div>
        </div>
      ) : (
        <div className="text-muted absolute inset-0 grid place-items-center text-xs">
          An open canvas, ready for ideas
        </div>
      )}
      <span className="bg-paper-raised/90 text-muted absolute right-3 bottom-2 rounded-xs px-2 py-1 text-[10px]">
        {slate.nodeCount} items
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
    }),
    [
      boardBounds.x,
      boardBounds.y,
      node.dimensions.height,
      node.dimensions.width,
      node.position.x,
      node.position.y,
    ],
  );
  const content = useMemo(() => sanitizeNoteContent(node.content), [node.content]);

  return (
    <div
      className={`absolute box-border overflow-hidden rounded-sm border p-3.5 text-sm/relaxed shadow-sm ${NOTE_PREVIEW_TONES[node.tone]}`}
      style={style}
    >
      <div className="[&_blockquote]:border-line [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_em]:italic [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1 [&_pre]:overflow-hidden [&_strong]:font-bold [&_ul]:list-disc [&_ul]:pl-5">
        {node.content.trim() ? parse(content) : null}
      </div>
    </div>
  );
}

const NOTE_PREVIEW_TONES = {
  paper: "border-line bg-paper-raised text-ink",
  mineral: "border-mineral/45 bg-mineral/12 text-ink",
  clay: "border-clay/45 bg-clay/12 text-ink",
  citron: "border-ink/20 bg-citron/35 text-ink",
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
  const names = users.map((user) => user.name).join(", ");
  const renderTrigger: TooltipRender = useCallback(
    (props) => (
      <button
        {...props}
        type="button"
        aria-label={`${users.length} people currently in this slate: ${names}`}
        className="text-muted hover:text-ink focus-visible:outline-mineral flex items-center gap-2 rounded-xs text-xs focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <AvatarGroup>
          {visibleUsers.map((user) => (
            <Avatar key={user.userId} size="sm" className="size-5" aria-hidden="true">
              <span className="bg-paper text-ink flex size-full items-center justify-center rounded-full text-[9px] font-medium">
                {getInitials(user.name)}
              </span>
              <AvatarBadge className="ring-paper-raised size-1.5 bg-emerald-500" />
            </Avatar>
          ))}
          {users.length > visibleUsers.length ? (
            <AvatarGroupCount className="bg-paper ring-paper-raised size-5 text-[9px]">
              +{users.length - visibleUsers.length}
            </AvatarGroupCount>
          ) : null}
        </AvatarGroup>
        <span>Here now</span>
      </button>
    ),
    [names, users, visibleUsers],
  );

  return (
    <Tooltip>
      <TooltipTrigger render={renderTrigger} />
      <TooltipContent>
        <p className="font-medium">Currently in this slate</p>
        <p>{names}</p>
      </TooltipContent>
    </Tooltip>
  );
}

export function RecentSlateCard({
  slate,
  activeUsers = EMPTY_PRESENCE,
}: {
  slate: SlateSummary;
  activeUsers?: SlatePresence["users"];
}) {
  const starMutation = useToggleStarredMutation();
  const slateRouteParams = useMemo(() => ({ slateId: slate.id }), [slate.id]);
  const toggleStar = useCallback(
    async () => await starMutation.mutateAsync({ slateId: slate.id, starred: !slate.starred }),
    [slate.id, slate.starred, starMutation],
  );

  return (
    <article className="group border-line bg-paper-raised hover:border-mineral relative flex min-h-60 flex-col rounded-xl border shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-lg">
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
      {activeUsers.length > 0 ? (
        <div className="border-line flex justify-end border-t px-3 py-2">
          <SlatePresenceAvatars users={activeUsers} />
        </div>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={slate.starred ? "Remove from starred" : "Add to starred"}
        aria-pressed={slate.starred}
        disabled={starMutation.isPending}
        onClick={toggleStar}
        className="bg-paper-raised/95 absolute top-2 right-2 rounded-full shadow-sm"
      >
        <Star className={slate.starred ? "fill-citron text-citron" : ""} />
      </Button>
    </article>
  );
}

export function RecentSlateCardSkeleton() {
  // Match the real card's shape so the grid doesn't jump when slate data arrives.
  return (
    <article
      aria-hidden="true"
      className="border-line bg-paper-raised flex min-h-60 flex-col rounded-xl border"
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
