import { zodResolver } from "@hookform/resolvers/zod";
import { useDebouncedCallback } from "@tanstack/react-pacer";
import { createFileRoute } from "@tanstack/react-router";
import { NavArrowDown, Plus, Search } from "iconoir-react";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Controller, type ControllerProps, useForm } from "react-hook-form";
import { z } from "zod";
import { HomeStarredSection } from "#/components/home-starred-section";
import { RecentSlateCard, RecentSlateCardSkeleton } from "#/components/recent-slate-card";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "#/components/ui/input-group";
import { Kbd, KbdGroup } from "#/components/ui/kbd";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "#/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { WorkspaceHeader } from "#/components/workspace-header";
import { useSlatesPresence } from "#/features/slate/useSlatesPresence";
import { useKeyboardSequence } from "#/hooks/use-keyboard-sequence";
import type { SlatePresence } from "#/lib/slate-socket";
import { useCreateSlateMutation, useSlatePagesQuery } from "#/lib/slates";

const EMPTY_PRESENCE_USERS: SlatePresence["users"] = [];

export const Route = createFileRoute("/_is_in/")({
  head: () => ({ meta: [{ title: "Home · Slate" }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { user } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  const createSlate = useCreateSlateMutation();
  const create = useCallback(
    () =>
      createSlate.mutate(undefined, {
        onSuccess(slate) {
          navigate({ to: "/s/$slateId", params: { slateId: slate.id } });
        },
      }),
    [createSlate, navigate],
  );
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const filterForm = useForm<SlateFilterValues>({
    resolver: zodResolver(slateFilterSchema),
    defaultValues: defaultSlateFilters,
  });

  const [appliedFilters, setAppliedFilters] = useState<SlateFilterValues>(defaultSlateFilters);

  const applyFilters = filterForm.handleSubmit((values) => {
    setAppliedFilters(values);
  });

  const clearFilters = useCallback(() => {
    filterForm.reset(defaultSlateFilters);
    setAppliedFilters(defaultSlateFilters);
  }, [filterForm]);
  const endRef = useRef<HTMLDivElement>(null);
  const [isEndVisible, setIsEndVisible] = useState(false);
  useEffect(() => {
    const target = endRef.current;
    if (!target) return;

    const observer = new IntersectionObserver(
      (entries) => setIsEndVisible(entries.some((entry) => entry.isIntersecting)),
      { root: null, rootMargin: "240px", threshold: 0 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  const saveSearch = useDebouncedCallback((value: string) => setSearch(value.trim()), {
    wait: 300,
  });
  const handleSearchChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setSearchText(event.target.value);
      saveSearch(event.target.value);
    },
    [saveSearch],
  );
  const query = useSlatePagesQuery({
    ...(search && { search }),
    scope: appliedFilters.scope,
    ...(appliedFilters.starred !== "all" && {
      starred: appliedFilters.starred === "true",
    }),
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage, refetch } = query;
  const slates = useMemo(
    () => query.data?.pages.flatMap((page) => page.slates) ?? [],
    [query.data],
  );
  const visibleSlateIds = useMemo(() => slates.map((slate) => slate.id), [slates]);
  const presenceBySlate = useSlatesPresence(visibleSlateIds);
  const refetchSlates = useCallback(() => refetch(), [refetch]);
  const retryNextPage = useCallback(() => fetchNextPage(), [fetchNextPage]);

  // Load the next page before the person reaches the end of the slate grid.
  useEffect(() => {
    if (isEndVisible && hasNextPage && !isFetchingNextPage) {
      fetchNextPage();
    }
  }, [fetchNextPage, hasNextPage, isEndVisible, isFetchingNextPage]);

  // Leave browser shortcuts alone while someone is typing in a field.
  useKeyboardSequence("S", () => {
    if (!createSlate.isPending) create();
  });

  return (
    <>
      <WorkspaceHeader />
      <main className="bg-paper text-ink relative min-h-[calc(100svh-4.5rem)] overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(#b6ad99_0.55px,transparent_0.55px)] bg-size-[18px_18px] opacity-35"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-40 -right-36 size-128 rounded-full bg-[radial-gradient(circle,rgb(210_210_122/24%),transparent_68%)]"
        />
        <div className="relative container mx-auto w-11/12 space-y-8 py-7 md:space-y-10 md:py-10">
          <section className="bg-mineral-dark text-paper-raised relative isolate overflow-hidden rounded-sm shadow-[0_24px_70px_-38px_rgba(24,38,43,0.65)]">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_78%_45%,rgb(210_210_122/18%),transparent_42%),linear-gradient(115deg,transparent_42%,rgb(24_38_43/18%))]"
            />
            <div className="relative grid min-h-76 items-center gap-8 px-6 py-8 sm:px-9 sm:py-10 lg:grid-cols-[1.05fr_0.95fr] lg:px-12 lg:py-12">
              <div className="max-w-xl">
                <p className="text-citron mb-4 text-[0.68rem] font-semibold tracking-[0.2em] uppercase">
                  A calmer place to think
                </p>
                <h1 className="max-w-lg text-4xl leading-[1.04] font-semibold tracking-[-0.045em] sm:text-5xl lg:text-[3.55rem]">
                  Give your next
                  <span className="text-citron block">big idea some space.</span>
                </h1>
                <p className="text-paper-raised/75 mt-4 max-w-md text-sm leading-6 sm:text-base">
                  Bring loose thoughts together, make connections, and see where they take you.
                </p>
                <div className="mt-7 flex flex-wrap items-center gap-4">
                  <Button
                    variant="citron"
                    size="lg"
                    onClick={create}
                    disabled={createSlate.isPending}
                    className="h-11 rounded-full px-5 shadow-sm"
                  >
                    <Plus aria-hidden="true" />
                    {createSlate.isPending ? "Creating your slate..." : "Create a slate"}
                  </Button>
                  <span className="text-paper-raised/85 flex items-center gap-2 text-xs">
                    Quick create
                    <KbdGroup className="text-paper-raised/85">
                      <Kbd variant="inverse">Ctrl/Cmd</Kbd>
                      <span aria-hidden="true">+</span>
                      <Kbd variant="inverse">Alt/Option</Kbd>
                      <span aria-hidden="true">+</span>
                      <Kbd variant="inverse">S</Kbd>
                    </KbdGroup>
                  </span>
                </div>
              </div>

              <div aria-hidden="true" className="relative hidden h-56 lg:block">
                <div className="border-paper-raised/15 absolute top-1/2 left-1/2 size-64 -translate-x-1/2 -translate-y-1/2 rounded-full border" />
                <div className="border-paper-raised/10 absolute top-1/2 left-1/2 size-80 -translate-x-1/2 -translate-y-1/2 rounded-full border" />
                <div className="bg-paper-raised/25 absolute top-1/2 left-1/2 h-px w-72 -translate-x-1/2 -translate-y-1/2 rotate-[-24deg]" />
                <div className="bg-citron text-ink shadow-ink/20 absolute top-5 left-[16%] w-40 -rotate-6 rounded-sm p-4 shadow-xl">
                  <span className="bg-ink/25 mb-3 block size-2 rounded-full" />
                  <span className="bg-ink/65 block h-2 w-24 rounded-full" />
                  <span className="bg-ink/30 mt-2 block h-1.5 w-16 rounded-full" />
                </div>
                <div className="bg-paper-raised text-ink shadow-ink/20 absolute top-14 right-[10%] w-44 rotate-3 rounded-sm p-4 shadow-xl">
                  <span className="text-mineral mb-2 block text-[0.6rem] font-semibold tracking-[0.16em] uppercase">
                    A new connection
                  </span>
                  <span className="bg-ink/65 block h-2 w-28 rounded-full" />
                  <span className="bg-ink/20 mt-2 block h-1.5 w-20 rounded-full" />
                  <span className="bg-ink/20 mt-1.5 block h-1.5 w-24 rounded-full" />
                </div>
                <div className="bg-clay shadow-ink/20 absolute right-[22%] bottom-3 w-36 -rotate-3 rounded-sm p-4 shadow-xl">
                  <span className="bg-ink/25 mb-3 block size-2 rounded-full" />
                  <span className="bg-ink/65 block h-2 w-20 rounded-full" />
                  <span className="bg-ink/35 mt-2 block h-1.5 w-14 rounded-full" />
                </div>
                <span className="bg-citron ring-citron/20 absolute top-[46%] left-[46%] size-3 rounded-full ring-4" />
              </div>
            </div>
          </section>

          <HomeStarredSection />
          <section aria-labelledby="recents-heading">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-mineral mb-1 text-[0.65rem] font-semibold tracking-[0.18em] uppercase">
                  Pick up where you left off
                </p>
                <h2 id="recents-heading" className="text-2xl font-semibold tracking-tight">
                  Recent slates
                </h2>
              </div>
            </div>

            <div className="border-line/80 bg-paper-raised/80 mb-5 flex flex-wrap gap-3 rounded-sm border p-3 shadow-sm">
              <InputGroup className="min-w-56 flex-1">
                <InputGroupAddon>
                  <Search aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label="Search slates, people, or IDs"
                  value={searchText}
                  onChange={handleSearchChange}
                  placeholder="Search slates, people, or IDs"
                  type="search"
                />
              </InputGroup>
              <Popover>
                <PopoverTrigger render={popoverTriggerRender}>
                  Filters <NavArrowDown aria-hidden="true" />
                </PopoverTrigger>
                <PopoverContent align="end">
                  <PopoverTitle>Filter slates</PopoverTitle>

                  <form onSubmit={applyFilters} className="grid gap-4">
                    <div className="grid gap-1.5 text-xs font-medium">
                      <span>Ownership</span>

                      <Controller
                        control={filterForm.control}
                        name="scope"
                        render={ownershipControllerRender}
                      />
                    </div>

                    <div className="grid gap-1.5 text-xs font-medium">
                      <span>Starred</span>

                      <Controller
                        control={filterForm.control}
                        name="starred"
                        render={starredControllerRender}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <Button type="button" variant="ghost" onClick={clearFilters}>
                        Reset
                      </Button>

                      <Button type="submit">Apply filters</Button>
                    </div>
                  </form>
                </PopoverContent>
              </Popover>
            </div>

            {query.data ? (
              slates.length ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
                  {slates.map((slate) => (
                    <RecentSlateCard
                      key={slate.id}
                      slate={slate}
                      actorId={user.id}
                      presenceUsers={presenceBySlate[slate.id] ?? EMPTY_PRESENCE_USERS}
                    />
                  ))}
                </div>
              ) : search || appliedFilters.starred !== "all" || appliedFilters.scope !== "all" ? (
                <Empty className="gap-3 py-8">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Search aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>No matching slates</EmptyTitle>
                    <EmptyDescription>Try changing your search or filters.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <Empty className="gap-3 py-8">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Plus aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle>No slates yet</EmptyTitle>
                    <EmptyDescription>
                      Create a slate to start mapping ideas together.
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button onClick={create} disabled={createSlate.isPending}>
                      {createSlate.isPending ? "Creating..." : "Create new slate"}
                    </Button>
                  </EmptyContent>
                </Empty>
              )
            ) : query.error ? (
              <Alert variant="destructive">
                <AlertTitle>Could not load slates</AlertTitle>
                <AlertDescription>Check your connection and try again.</AlertDescription>
                <AlertAction>
                  <Button variant="outline" size="sm" onClick={refetchSlates}>
                    Try again
                  </Button>
                </AlertAction>
              </Alert>
            ) : query.isPending ? (
              <div>
                {/* Keep the layout steady while loading, and announce the wait to screen readers. */}
                <output className="sr-only">Loading recent slates...</output>
                <div
                  aria-hidden="true"
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5"
                >
                  {recentSkeletonKeys.map((key) => (
                    <RecentSlateCardSkeleton key={key} />
                  ))}
                </div>
              </div>
            ) : null}

            {query.data && hasNextPage && <div ref={endRef} className="h-4" aria-hidden="true" />}
            {isFetchingNextPage && (
              <div className="mt-3">
                <output className="sr-only">Loading more slates...</output>
                <div
                  aria-hidden="true"
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5"
                >
                  {nextRecentSkeletonKeys.map((key) => (
                    <RecentSlateCardSkeleton key={key} />
                  ))}
                </div>
              </div>
            )}
            {query.isFetchNextPageError && (
              <Alert variant="destructive" className="mt-3">
                <AlertTitle>Could not load more slates</AlertTitle>
                <AlertAction>
                  <Button variant="outline" size="sm" onClick={retryNextPage}>
                    Try again
                  </Button>
                </AlertAction>
              </Alert>
            )}
          </section>
        </div>
      </main>
    </>
  );
}

const slateScopeOpts = {
  all: "All slates",
  owned: "Owned by me",
  shared: "Shared with me",
};

const slateStarredOpts = {
  all: "Starred and unstarred",
  true: "Starred only",
  false: "Not starred",
};

const slateFilterSchema = z.object({
  scope: z.enum(["all", "owned", "shared"]),
  starred: z.enum(["all", "true", "false"]),
});

type SlateFilterValues = z.infer<typeof slateFilterSchema>;

const defaultSlateFilters: SlateFilterValues = {
  scope: "all",
  starred: "all",
};

const recentSkeletonKeys = [
  "recent-1",
  "recent-2",
  "recent-3",
  "recent-4",
  "recent-5",
  "recent-6",
  "recent-7",
  "recent-8",
];
const nextRecentSkeletonKeys = ["more-recent-1", "more-recent-2", "more-recent-3", "more-recent-4"];

const popoverTriggerRender = <Button type="button" size="lg" variant="outline" />;

const ownershipControllerRender: ControllerProps<SlateFilterValues, "scope">["render"] = ({
  field,
}) => (
  <Select value={field.value} onValueChange={field.onChange} items={slateScopeOpts}>
    <SelectTrigger className="w-full" aria-label="Slate ownership">
      <SelectValue />
    </SelectTrigger>

    <SelectContent align="start">
      {Object.entries(slateScopeOpts).map(([value, label]) => (
        <SelectItem key={value} value={value}>
          {label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

const starredControllerRender: ControllerProps<SlateFilterValues, "starred">["render"] = ({
  field,
}) => (
  <Select value={field.value} onValueChange={field.onChange} items={slateStarredOpts}>
    <SelectTrigger className="w-full" aria-label="Starred filter">
      <SelectValue />
    </SelectTrigger>

    <SelectContent align="start">
      {Object.entries(slateStarredOpts).map(([value, label]) => (
        <SelectItem key={value} value={value}>
          {label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);
