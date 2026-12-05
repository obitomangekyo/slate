import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { NavArrowLeft } from "iconoir-react";
import { buttonVariants } from "#/components/ui/button";
import { Skeleton } from "#/components/ui/skeleton";
import { Board } from "#/features/board";
import { authQueryOptions } from "#/lib/auth";
import { publicSlateQueryOptions, slateDetailQueryOptions } from "#/lib/slates";
import { SlateDrawer } from "./-components/slate-drawer";
import { SlateTitleField } from "./-components/slate-title-field";

export const Route = createFileRoute("/_is_in/s/$slateId/")({
  // The board loader waits for its data, so show its canvas-shaped placeholder right away.
  pendingMs: 0,
  pendingMinMs: 250,
  pendingComponent: BoardPending,
  loader: async ({ context, params }) => {
    // Signed-in people get their access-specific slate data; guests can only fetch public boards.
    const user = await context.queryClient.query({
      ...authQueryOptions,
      staleTime: "static",
    });
    const slateQuery = user
      ? slateDetailQueryOptions(params.slateId)
      : publicSlateQueryOptions(params.slateId);
    return context.queryClient.query(slateQuery);
  },
  head: ({ loaderData, params }) => ({
    meta: [{ title: `${loaderData?.title ?? params.slateId} · Slate` }],
  }),
  component: RouteComponent,
});

function BoardPending() {
  return (
    <main aria-label="Loading slate" className="bg-paper relative min-h-svh overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(#b6ad99_0.65px,transparent_0.65px)] bg-size-[20px_20px] opacity-35"
      />
      <header className="relative z-10 container mx-auto flex h-16 w-11/12 items-center justify-between gap-3 md:h-18 lg:h-16 xl:h-18">
        <Skeleton className="size-10 rounded-sm" />
        <Skeleton className="h-8 w-40 max-w-[40vw] rounded-sm" />
        <Skeleton className="size-10 rounded-sm" />
      </header>
      <div className="absolute inset-x-0 bottom-6 flex justify-center">
        <div className="border-line bg-paper-raised/90 flex items-center gap-2 rounded-sm border p-2 shadow-lg">
          <Skeleton className="size-9 rounded-sm" />
          <Skeleton className="size-9 rounded-sm" />
          <Skeleton className="size-9 rounded-sm" />
          <Skeleton className="mx-1 h-7 w-px" />
          <Skeleton className="size-9 rounded-sm" />
          <Skeleton className="size-9 rounded-sm" />
        </div>
      </div>
      <p className="text-muted absolute right-4 bottom-4 text-xs">Opening your slate...</p>
    </main>
  );
}

function RouteComponent() {
  const { slateId } = Route.useParams();
  const { data: user } = useSuspenseQuery(authQueryOptions);
  const slateQuery = user ? slateDetailQueryOptions(slateId) : publicSlateQueryOptions(slateId);
  const { data: slate } = useSuspenseQuery(slateQuery);
  const isOwner = user?.id === slate.ownerId;
  const canViewHistory =
    isOwner || slate.collaborators.some((collaborator) => collaborator.userId === user?.id);
  const canEdit =
    isOwner ||
    slate.collaborators.some(
      (collaborator) => collaborator.userId === user?.id && collaborator.role === "editor",
    );

  return (
    <>
      {/* These small controls float above the canvas; the empty space still belongs to the board. */}
      <header className="fixed inset-x-0 top-0 z-30">
        <div className="pointer-events-none container mx-auto flex h-16 w-11/12 items-center justify-between gap-3 md:h-18 lg:h-16 xl:h-18">
          <Link
            to="/"
            aria-label="Back to home"
            className={cn(
              buttonVariants({ variant: "outline", size: "icon-lg" }),
              "pointer-events-auto shrink-0",
            )}
          >
            <NavArrowLeft aria-hidden="true" />
          </Link>
          <SlateTitleField slateId={slateId} title={slate.title} canEdit={canEdit} />

          <SlateDrawer
            {...(user?.id !== undefined && { userId: user.id })}
            ownerId={slate.ownerId}
            collaborators={slate.collaborators}
            isPublic={slate.isPublic}
          />
        </div>
      </header>

      <main className="size-full">
        <Board
          slateId={slateId}
          nodes={slate.nodes}
          edges={slate.edges}
          canEdit={canEdit}
          canViewHistory={canViewHistory}
          actorId={user?.id ?? null}
        />
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-20">
        <div className="container mx-auto"></div>
      </footer>
    </>
  );
}
