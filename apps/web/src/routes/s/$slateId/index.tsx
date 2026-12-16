import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { isAxiosError } from "axios";
import { cn } from "cn";
import { NavArrowLeft } from "iconoir-react";
import { useMemo } from "react";
import { buttonVariants } from "#/components/ui/button";
import { Skeleton } from "#/components/ui/skeleton";
import { Slate } from "#/features/slate";
import { authQueryOptions } from "#/lib/auth";
import { publicSlateQueryOptions, slateDetailQueryOptions } from "#/lib/slates";
import { SlateDrawer } from "./-components/slate-drawer";
import { SlateTitleField } from "./-components/slate-title-field";

export const Route = createFileRoute("/s/$slateId/")({
  // The slate loader waits for its data, so show its slate-shaped placeholder right away.
  pendingMs: 0,
  pendingMinMs: 250,
  pendingComponent: SlatePending,
  loader: async ({ context, params }) => {
    // Signed-in people get their access-specific slate data; guests can only fetch public slates.
    const user = await context.queryClient.query({
      ...authQueryOptions,
      staleTime: "static",
    });
    const slateQuery = user
      ? slateDetailQueryOptions(params.slateId)
      : publicSlateQueryOptions(params.slateId);
    try {
      return await context.queryClient.query(slateQuery);
    } catch (error) {
      if (isAxiosError(error) && [400, 404].includes(error.response?.status ?? 0)) {
        throw notFound();
      }
      throw error;
    }
  },
  head: ({ loaderData, params }) => ({
    meta: [{ title: `${loaderData?.title ?? params.slateId} · Slate` }],
  }),
  component: RouteComponent,
});

function SlatePending() {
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
  const loginSearch = useMemo(() => ({ redirect: `/s/${slateId}` }), [slateId]);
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
      {/* These small controls float above the slate; the empty space still belongs to the slate. */}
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

          {!user && (
            <div className="pointer-events-auto flex shrink-0 items-center gap-2">
              <span className="text-muted border-line bg-paper-raised/90 hidden rounded-sm border px-2 py-2 text-xs md:inline-flex">
                Public guest view
              </span>
              <Link
                to="/login"
                search={loginSearch}
                className={cn(buttonVariants({ variant: "outline" }), "pointer-events-auto")}
              >
                Sign in
              </Link>
            </div>
          )}

          <SlateDrawer
            {...(user?.id && { userId: user.id })}
            ownerId={slate.ownerId}
            collaborators={slate.collaborators}
            isPublic={slate.isPublic}
          />
        </div>
      </header>

      <main className="size-full">
        <Slate
          slateId={slateId}
          nodes={slate.nodes}
          edges={slate.edges}
          canEdit={canEdit}
          canViewHistory={canViewHistory}
          {...(user?.id && { actorId: user.id })}
        />
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-20">
        <div className="container mx-auto"></div>
      </footer>
    </>
  );
}
