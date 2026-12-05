import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { RootPending } from "#/components/root/root-boundaries";
import * as TanstackQuery from "#/integrations/tanstack-query";
import { routeTree } from "#/routeTree.gen";

export function getRouter() {
  const rqContext = TanstackQuery.getContext();

  return createTanStackRouter({
    routeTree,
    context: { ...rqContext },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    defaultPendingMs: 0,
    defaultPendingMinMs: 300,
    defaultPendingComponent: RootPending,
    // Each router must own its QueryClient, including build-time prerender instances.
    // biome-ignore lint/correctness/noComponentHookFactories: The wrapper closes over this router's client.
    Wrap: ({ children }) => (
      <QueryClientProvider client={rqContext.queryClient}>{children}</QueryClientProvider>
    ),
  });
}
