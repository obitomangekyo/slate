import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter as createTanStackRouter, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { RootPending } from "#/components/root/root-boundaries";
import * as TanstackQuery from "#/integrations/tanstack-query";
import { routeTree } from "#/routeTree.gen";

function QueryClientProviderWrapper({ children }: { children: ReactNode }) {
  const router = useRouter();

  return (
    <QueryClientProvider client={router.options.context.queryClient}>
      {children}
    </QueryClientProvider>
  );
}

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
    InnerWrap: QueryClientProviderWrapper,
  });
}
