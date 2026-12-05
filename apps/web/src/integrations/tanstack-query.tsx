import { QueryClient } from "@tanstack/react-query";

export function getContext() {
  // Create one cache per router so account data does not cross browser sessions.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60 * 1_000,
        gcTime: 1_000 * 60 * 5,
        retry: 1,
        refetchOnWindowFocus: false,
        refetchOnMount: false,
      },
    },
  });

  return { queryClient };
}
