import type {
  ApiErrorResponse,
  ApiSuccessResponse,
  AuthUser,
  CreateSlateInput,
  InviteSlateCollaboratorResult,
  InviteSlateCollaboratorsInput,
  SlateDetail,
  SlateSummary,
  UpdateSlateCollaboratorRole,
} from "@slate/shared";
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryKey,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type AxiosError, isAxiosError } from "axios";
import { toastManager } from "#/components/ui/toast";
import { api } from "#/lib/api";
import { authQueryOptions } from "#/lib/auth";
import { applyPendingSlateChanges, cacheSlate, loadCachedSlate } from "#/lib/slate-cache";

type SlateListPage = { slates: SlateSummary[]; nextCursor: string | null };
type SlatePagesData = InfiniteData<SlateListPage, string | null>;

function isSlateListOptions(value: unknown): value is SlateListOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return (
    (!("starred" in value) || value.starred === undefined || typeof value.starred === "boolean") &&
    (!("scope" in value) ||
      value.scope === undefined ||
      value.scope === "all" ||
      value.scope === "owned" ||
      value.scope === "shared") &&
    (!("search" in value) || value.search === undefined || typeof value.search === "string") &&
    (!("limit" in value) || value.limit === undefined || typeof value.limit === "number")
  );
}

// Each query unwraps the shared API envelope and returns only the slate data its UI needs.
export const slatesQueryOptions = queryOptions({
  queryKey: ["slates"],
  queryFn: async () => {
    const { data } = await api.get<ApiSuccessResponse<{ slates: SlateSummary[] }>>("/slates");
    return data.data.slates;
  },
});

// Keep each shelf as its own query, so starred cards never need to be pulled
// out of the regular list in the dashslate component.
export type SlateListOptions = {
  starred?: boolean;
  scope?: "all" | "owned" | "shared";
  search?: string;
  limit?: number;
};

const initialPageParam: string | null = null;

export function slatePagesQueryOptions(options: SlateListOptions = {}) {
  return infiniteQueryOptions({
    // Each search and filter gets separate pages, so switching filters starts a clean list.
    queryKey: ["slates", "pages", options],
    initialPageParam,
    queryFn: async ({ pageParam }) => {
      const { data } = await api.get<
        ApiSuccessResponse<{ slates: SlateSummary[]; nextCursor: string | null }>
      >("/slates", {
        params: {
          limit: options.limit ?? 12,
          ...(typeof options.starred === "boolean" && { starred: options.starred }),
          ...(options.scope && { scope: options.scope }),
          ...(options.search && { search: options.search }),
          ...(pageParam && { cursor: pageParam }),
        },
      });
      return data.data;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

export function slateDetailQueryOptions(slateId: string) {
  return queryOptions({
    queryKey: ["slates", slateId],
    queryFn: async ({ client }) => {
      try {
        const { data } = await api.get<ApiSuccessResponse<{ slate: SlateDetail }>>(
          `/slates/${slateId}`,
        );
        const user = client.getQueryData<AuthUser | null>(authQueryOptions.queryKey);
        const slate = await applyPendingSlateChanges(data.data.slate, user?.id ?? null);
        await safelyCacheSlate(slate);
        return slate;
      } catch (error) {
        if (isAxiosError(error) && [401, 403, 404].includes(error.response?.status ?? 0)) {
          throw error;
        }
        const cached = await loadCachedSlate(slateId).catch(() => undefined);
        const user = client.getQueryData<AuthUser | null>(authQueryOptions.queryKey);
        const canUseCached =
          cached?.isPublic ||
          Boolean(
            user &&
              cached &&
              (cached.ownerId === user.id ||
                cached.collaborators.some((person) => person.userId === user.id)),
          );
        if (cached && canUseCached) return applyPendingSlateChanges(cached, user?.id ?? null);
        throw error;
      }
    },
  });
}

// Anyone can read a public slate, but this endpoint never grants edit access.
export function publicSlateQueryOptions(slateId: string) {
  return queryOptions({
    // Public and authenticated slate reads share a cache slot so the route has one slate shape.
    queryKey: ["slates", slateId],
    queryFn: async () => {
      try {
        const { data } = await api.get<ApiSuccessResponse<{ slate: SlateDetail }>>(
          `/slates/public/${slateId}`,
        );
        await safelyCacheSlate(data.data.slate);
        return data.data.slate;
      } catch (error) {
        if (isAxiosError(error) && [401, 403, 404].includes(error.response?.status ?? 0)) {
          throw error;
        }
        const cached = await loadCachedSlate(slateId).catch(() => undefined);
        if (cached?.isPublic) return cached;
        throw error;
      }
    },
  });
}

async function safelyCacheSlate(slate: SlateDetail) {
  try {
    await cacheSlate(slate);
  } catch {
    // Storage can be disabled by the browser; the server-backed slate still works without it.
  }
}

export function useSlatesQuery() {
  return useQuery(slatesQueryOptions);
}

export function useSlatePagesQuery(options: SlateListOptions = {}) {
  return useInfiniteQuery(slatePagesQueryOptions(options));
}

export function useUpdateSlateTitleMutation() {
  const queryClient = useQueryClient();
  return useMutation<
    { id: string; title: string; starred: boolean; updatedAt: string },
    AxiosError<ApiErrorResponse>,
    { slateId: string; title: string }
  >({
    mutationFn: async ({ slateId, title }) => {
      const { data } = await api.patch<
        ApiSuccessResponse<{
          slate: { id: string; title: string; starred: boolean; updatedAt: string };
        }>
      >(`/slates/${slateId}`, { title });
      return data.data.slate;
    },
    onSuccess: (slate) => {
      queryClient.setQueryData(["slates", slate.id], (current: SlateDetail | undefined) =>
        current ? { ...current, title: slate.title, updatedAt: slate.updatedAt } : current,
      );
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
      queryClient.invalidateQueries({ queryKey: slatesQueryOptions.queryKey });
      toastManager.add({ type: "success", title: "Slate title saved" });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not save slate title",
        description: error.response?.data?.message ?? "Try saving again.",
      });
    },
  });
}

// Keep title and privacy changes in the same endpoint, while keeping titles in the page cache fresh.
export function useUpdateSlateMutation() {
  const queryClient = useQueryClient();
  return useMutation<
    { id: string; title: string; isPublic: boolean; starred: boolean; updatedAt: string },
    AxiosError<ApiErrorResponse>,
    { slateId: string; changes: { title?: string; isPublic?: boolean } }
  >({
    mutationFn: async ({ slateId, changes }) => {
      const { data } = await api.patch<
        ApiSuccessResponse<{
          slate: {
            id: string;
            title: string;
            isPublic: boolean;
            starred: boolean;
            updatedAt: string;
          };
        }>
      >(`/slates/${slateId}`, changes);
      return data.data.slate;
    },
    onSuccess: (slate, { changes }) => {
      queryClient.setQueryData(["slates", slate.id], (current: SlateDetail | undefined) =>
        current ? { ...current, ...slate } : current,
      );
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
      queryClient.invalidateQueries({ queryKey: slatesQueryOptions.queryKey });
      if (changes.isPublic !== undefined) {
        toastManager.add({
          type: "success",
          title: `Slate is now ${slate.isPublic ? "public" : "private"}`,
        });
      }
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not update slate",
        description: error.response?.data?.message ?? "Try again.",
      });
    },
  });
}

// Owners can remove a slate; removing it also clears its cached page data.
export function useDeleteSlateMutation() {
  const queryClient = useQueryClient();
  return useMutation<void, AxiosError<ApiErrorResponse>, string>({
    mutationFn: async (slateId) => {
      await api.delete(`/slates/${slateId}`);
    },
    onSuccess: async (_, slateId) => {
      queryClient.removeQueries({ queryKey: ["slates", slateId] });
      await queryClient.invalidateQueries({ queryKey: ["slates"] });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not delete slate",
        description: error.response?.data?.message ?? "Try again.",
      });
    },
  });
}

// Send all invite addresses together and report individual delivery results.
export function useInviteCollaboratorsMutation(slateId: string) {
  return useMutation<
    InviteSlateCollaboratorResult[],
    AxiosError<ApiErrorResponse>,
    InviteSlateCollaboratorsInput
  >({
    mutationFn: async (input) => {
      const { data } = await api.post<
        ApiSuccessResponse<{
          results: InviteSlateCollaboratorResult[];
        }>
      >(`/slates/${slateId}/invitations`, input);
      return data.data.results;
    },
    onSuccess: (result) => {
      const sentCount = result.filter((item) => item.sent).length;
      if (sentCount)
        toastManager.add({
          type: "success",
          title: sentCount === 1 ? "Invitation sent" : `${sentCount} invitations sent`,
        });
    },
  });
}

export function useUpdateCollaboratorRoleMutation(slateId: string) {
  const queryClient = useQueryClient();
  const queryKey = ["slates", slateId];
  return useMutation<
    { userId: string; role: UpdateSlateCollaboratorRole["role"] },
    AxiosError<ApiErrorResponse>,
    { userId: string; role: UpdateSlateCollaboratorRole["role"] },
    { previous: SlateDetail | undefined }
  >({
    mutationFn: async ({ userId, role }) => {
      const { data } = await api.patch<
        ApiSuccessResponse<{ userId: string; role: UpdateSlateCollaboratorRole["role"] }>
      >(`/slates/${slateId}/collaborators/${userId}`, { role });
      return data.data;
    },
    onMutate: async ({ userId, role }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<SlateDetail>(queryKey);
      queryClient.setQueryData<SlateDetail>(queryKey, (current) =>
        current
          ? {
              ...current,
              collaborators: current.collaborators.map((person) =>
                person.userId === userId ? { ...person, role } : person,
              ),
            }
          : current,
      );
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
    },
  });
}

export function useCreateSlateMutation() {
  const queryClient = useQueryClient();

  return useMutation<SlateSummary, AxiosError<ApiErrorResponse>, CreateSlateInput | undefined>({
    mutationFn: async (input) => {
      const { data } = await api.post<ApiSuccessResponse<{ slate: SlateSummary }>>(
        "/slates",
        input ?? {},
      );
      return data.data.slate;
    },
    onSuccess: (createdSlate) => {
      queryClient.setQueryData<SlateSummary[]>(slatesQueryOptions.queryKey, (prev) =>
        prev ? [createdSlate, ...prev] : [createdSlate],
      );
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
    },
    onError: (err) => {
      toastManager.add({
        type: "error",
        title: "Could not create slate",
        description: err.response?.data?.message ?? "Please try again.",
      });
    },
  });
}

export function useToggleStarredMutation() {
  const queryClient = useQueryClient();

  return useMutation<
    void,
    AxiosError<ApiErrorResponse>,
    { slateId: string; starred: boolean },
    {
      previousListStarred: boolean | undefined;
      previousDetailStarred: boolean | undefined;
      pageSnapshots: Array<{
        queryKey: QueryKey;
        placements: Array<{ pageIndex: number; slateIndex: number; slate: SlateSummary }>;
      }>;
    }
  >({
    mutationFn: async ({ slateId, starred }) => {
      if (starred) {
        await api.post(`/slates/${slateId}/star`);
      } else {
        await api.delete(`/slates/${slateId}/star`);
      }
    },
    onMutate: async ({ slateId, starred }) => {
      await queryClient.cancelQueries({ queryKey: ["slates"] });

      const previousList = queryClient.getQueryData<SlateSummary[]>(slatesQueryOptions.queryKey);
      const previousDetail = queryClient.getQueryData<SlateDetail>(["slates", slateId]);
      const pageSnapshots = queryClient
        .getQueriesData<SlatePagesData>({ queryKey: ["slates", "pages"] })
        .map(([queryKey, data]) => ({
          queryKey,
          placements:
            data?.pages.flatMap((page, pageIndex) =>
              page.slates.flatMap((slate, slateIndex) =>
                slate.id === slateId ? [{ pageIndex, slateIndex, slate }] : [],
              ),
            ) ?? [],
        }));
      const sourceSlate =
        previousList?.find((slate) => slate.id === slateId) ??
        pageSnapshots
          .flatMap(({ placements }) => placements)
          .find(({ slate }) => slate.id === slateId)?.slate;

      queryClient.setQueryData<SlateSummary[]>(slatesQueryOptions.queryKey, (current) =>
        current?.map((slate) => (slate.id === slateId ? { ...slate, starred } : slate)),
      );
      queryClient.setQueryData<SlateDetail>(["slates", slateId], (current) =>
        current ? { ...current, starred } : current,
      );

      for (const snapshot of pageSnapshots) {
        queryClient.setQueryData<SlatePagesData>(snapshot.queryKey, (current) => {
          if (!current) return current;
          const queryKeyOptions = snapshot.queryKey[2];
          const options = isSlateListOptions(queryKeyOptions) ? queryKeyOptions : undefined;
          const includeSlate = options?.starred === undefined || options.starred === starred;
          const alreadyIncluded = current.pages.some((page) =>
            page.slates.some((slate) => slate.id === slateId),
          );
          const pages = current.pages.map((page) => ({
            ...page,
            slates: page.slates
              .filter((slate) => includeSlate || slate.id !== slateId)
              .map((slate) => (slate.id === slateId ? { ...slate, starred } : slate)),
          }));

          if (
            includeSlate &&
            !alreadyIncluded &&
            starred &&
            options?.starred === true &&
            !options.scope &&
            !options.search &&
            sourceSlate &&
            pages[0]
          ) {
            pages[0] = { ...pages[0], slates: [{ ...sourceSlate, starred }, ...pages[0].slates] };
          }

          return { ...current, pages };
        });
      }

      return {
        previousListStarred: previousList?.find((slate) => slate.id === slateId)?.starred,
        previousDetailStarred: previousDetail?.starred,
        pageSnapshots,
      };
    },
    onError: (err, { slateId }, context) => {
      const previousListStarred = context?.previousListStarred;
      const previousDetailStarred = context?.previousDetailStarred;
      if (previousListStarred !== undefined) {
        queryClient.setQueryData<SlateSummary[]>(slatesQueryOptions.queryKey, (current) =>
          current?.map((slate) =>
            slate.id === slateId ? { ...slate, starred: previousListStarred } : slate,
          ),
        );
      }
      if (previousDetailStarred !== undefined) {
        queryClient.setQueryData<SlateDetail>(["slates", slateId], (current) =>
          current ? { ...current, starred: previousDetailStarred } : current,
        );
      }
      for (const snapshot of context?.pageSnapshots ?? []) {
        queryClient.setQueryData<SlatePagesData>(snapshot.queryKey, (current) => {
          if (!current) return current;
          const currentSlate = current.pages
            .flatMap((page) => page.slates)
            .find((slate) => slate.id === slateId);
          const pages = current.pages.map((page) => ({
            ...page,
            slates: page.slates.filter((slate) => slate.id !== slateId),
          }));
          for (const placement of snapshot.placements) {
            const page = pages[placement.pageIndex];
            if (!page) continue;
            const slate = currentSlate
              ? { ...currentSlate, starred: placement.slate.starred }
              : placement.slate;
            page.slates.splice(placement.slateIndex, 0, slate);
          }
          return { ...current, pages };
        });
      }
      toastManager.add({
        type: "error",
        title: "Could not update starred",
        description: err.response?.data?.message ?? "Please try again.",
      });
    },
    onSettled: (_data, _error, { slateId }) => {
      queryClient.invalidateQueries({ queryKey: slatesQueryOptions.queryKey });
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
      queryClient.invalidateQueries({ queryKey: ["slates", slateId] });
    },
  });
}
