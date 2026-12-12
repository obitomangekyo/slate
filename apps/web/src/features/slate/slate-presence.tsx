import { type ComponentProps, type ReactElement, useCallback } from "react";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "#/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import type { SlatePresence } from "#/lib/slate-socket";

const MAX_VISIBLE_COLLABORATORS = 3;
type TooltipRender = Exclude<
  NonNullable<ComponentProps<typeof TooltipTrigger>["render"]>,
  ReactElement
>;

export function SlatePresenceAvatars({
  users,
  actorId,
}: {
  users: SlatePresence["users"];
  actorId: string | null;
}) {
  const collaborators = users.filter((user) => user.userId !== actorId);
  if (collaborators.length === 0) return null;

  const visibleCollaborators = collaborators.slice(0, MAX_VISIBLE_COLLABORATORS);
  const overflowCount = collaborators.length - visibleCollaborators.length;
  const description = collaborators.map((user) => `${user.name}, ${user.status}`).join("; ");

  return (
    <section
      className="flex shrink-0 items-center gap-2 px-1"
      aria-label={`On this slate: ${description}`}
    >
      <AvatarGroup>
        {visibleCollaborators.map((user) => (
          <PresenceAvatar key={user.userId} user={user} />
        ))}
        {overflowCount > 0 && (
          <AvatarGroupCount aria-hidden="true">+{overflowCount}</AvatarGroupCount>
        )}
      </AvatarGroup>
    </section>
  );
}

function PresenceAvatar({ user }: { user: SlatePresence["users"][number] }) {
  const stateLabel = user.status === "active" ? "active now" : "away";
  const label = `${user.name} · ${stateLabel}`;
  const renderTrigger: TooltipRender = useCallback(
    (props) => (
      <button
        {...props}
        type="button"
        aria-label={label}
        className="focus-visible:outline-mineral rounded-full focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Avatar size="sm" aria-hidden="true">
          <AvatarFallback className="bg-mineral/15 text-ink text-[10px] font-semibold">
            {getInitials(user.name)}
          </AvatarFallback>
          <AvatarBadge
            aria-hidden="true"
            className={user.status === "active" ? "bg-mineral" : "bg-muted"}
          />
        </Avatar>
      </button>
    ),
    [label, user.name, user.status],
  );

  return (
    <Tooltip>
      <TooltipTrigger render={renderTrigger} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function getInitials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.slice(0, 1))
      .join("")
      .toLocaleUpperCase() || "?"
  );
}
