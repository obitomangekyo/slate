import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import SlateAppIcon from "#/assets/svgs/slate-app-icon.svg?react";
import { Toaster } from "#/components/ui/toast";
import { TooltipProvider } from "#/components/ui/tooltip";
import { authQueryOptions } from "#/lib/auth";
import { listenForAuthChanges } from "#/lib/auth-sync";
import { reportError } from "#/lib/error-reporting";
import { Sentry } from "#/lib/sentry";

function reloadPage() {
  globalThis.location?.reload();
}

export function RootLayout() {
  const router = useRouter();
  const queryClient = useQueryClient();

  // Service workers are an enhancement; browsers without support keep using the website normally.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    navigator.serviceWorker.register("/sw.js").catch(() => {
      // A failed registration must not prevent the app from loading or working online.
    });
  }, []);

  // Recheck the server session and rerun route guards when another tab logs in or out.
  useEffect(
    () =>
      listenForAuthChanges(() => {
        queryClient.removeQueries({ queryKey: authQueryOptions.queryKey, exact: true });
        router.invalidate();
      }),
    [queryClient, router],
  );

  // Listen for errors outside React and show app-wide toast messages in this layout.
  useEffect(() => {
    const onUnhandledRejection = (event: PromiseRejectionEvent) =>
      reportError(event.reason, { kind: "unhandledrejection" });
    const onError = (event: ErrorEvent) =>
      reportError(event.error ?? event.message, {
        kind: "window.error",
        filename: event.filename,
        line: event.lineno,
        column: event.colno,
      });
    globalThis.addEventListener("unhandledrejection", onUnhandledRejection);
    globalThis.addEventListener("error", onError);
    return () => {
      globalThis.removeEventListener("unhandledrejection", onUnhandledRejection);
      globalThis.removeEventListener("error", onError);
    };
  }, []);

  return (
    <Sentry.ErrorBoundary fallback={RootCrashFallback}>
      <TooltipProvider>
        <Outlet />
        <Toaster />
      </TooltipProvider>
    </Sentry.ErrorBoundary>
  );
}

function RootCrashFallback() {
  return (
    <main className="bg-paper text-ink relative grid min-h-screen place-items-center overflow-hidden px-5 py-12">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(#b6ad99_0.7px,transparent_0.7px)] bg-size-[20px_20px] opacity-35"
      />
      <section className="border-line bg-paper-raised relative w-full max-w-2xl overflow-hidden rounded-sm border p-7 shadow-[0_30px_90px_-50px_rgba(24,38,43,0.45)] sm:p-10">
        <SlateAppIcon aria-hidden="true" className="mb-7 size-14" />
        <p className="text-mineral text-xs font-semibold tracking-[0.16em] uppercase">
          A momentary pause
        </p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">
          Something went quiet.
        </h1>
        <p className="text-muted mt-3 max-w-sm text-sm leading-6">Please refresh and try again.</p>
        <button
          type="button"
          onClick={reloadPage}
          className="bg-ink text-paper-raised hover:bg-mineral-dark focus-visible:outline-mineral mt-7 rounded-full px-5 py-2.5 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Reload Slate
        </button>
      </section>
    </main>
  );
}
