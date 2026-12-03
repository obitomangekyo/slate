import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useMemo } from "react";
import SlateAppIcon from "#/assets/svgs/slate-app-icon.svg?react";
import { normalizeError, reportError } from "#/lib/error-reporting";

function reloadPage() {
  globalThis.location?.reload();
}

export function RootPending() {
  // Show this while the router waits for a route loader or server response.
  return (
    <main className="bg-paper text-ink relative grid min-h-screen place-items-center overflow-hidden px-5 py-12">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(#b6ad99_0.65px,transparent_0.65px)] bg-size-[20px_20px] opacity-35"
      />
      <output aria-live="polite" className="relative flex flex-col items-center gap-5">
        <SlateAppIcon aria-hidden="true" className="size-16 drop-shadow-lg" />
        <span className="text-muted flex items-center gap-2 text-sm font-medium">
          <span className="bg-mineral size-2 animate-pulse rounded-full" />
          Setting the table...
        </span>
      </output>
    </main>
  );
}

export function RootError({ error }: { error: unknown }) {
  const normalized = useMemo(() => normalizeError(error), [error]);

  // Report once per distinct error while showing a useful recovery action.
  useEffect(() => {
    reportError(normalized, { kind: "root.error-boundary" });
  }, [normalized]);

  return (
    <BoundaryCard
      eyebrow="A momentary pause"
      title="Something went quiet."
      description="This is on us. Refresh the page, or return home while we restore the experience."
    >
      <button
        type="button"
        onClick={reloadPage}
        className="bg-ink text-paper-raised hover:bg-mineral-dark focus-visible:outline-mineral rounded-sm px-4 py-2 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        Reload
      </button>
      <Link
        to="/"
        className="border-line hover:border-mineral focus-visible:outline-mineral rounded-sm border px-4 py-2 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        Go home
      </Link>
      {import.meta.env.DEV && (
        <pre className="text-muted mt-5 max-h-40 basis-full overflow-auto text-left text-xs whitespace-pre-wrap">
          {normalized.stack ?? normalized.message}
        </pre>
      )}
    </BoundaryCard>
  );
}

export function RootNotFound() {
  return (
    <BoundaryCard
      eyebrow="404 · Off the map"
      title="That page has drifted away."
      description="The page you're looking for does not exist."
    >
      <Link
        to="/"
        className="bg-ink text-paper-raised hover:bg-mineral-dark focus-visible:outline-mineral rounded-sm px-4 py-2 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        Return home
      </Link>
    </BoundaryCard>
  );
}

function BoundaryCard({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  // Reuse one visual layout for the root error and not-found pages.
  return (
    <main className="bg-paper text-ink relative grid min-h-screen place-items-center overflow-hidden px-5 py-12">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(#b6ad99_0.7px,transparent_0.7px)] bg-size-[20px_20px] opacity-35"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-32 -right-24 size-136 rounded-full bg-[radial-gradient(circle,rgb(84_119_110/13%),transparent_68%)]"
      />
      <section className="border-line bg-paper-raised relative grid w-full max-w-4xl gap-8 overflow-hidden rounded-3xl border p-7 shadow-[0_30px_90px_-50px_rgba(24,38,43,0.45)] sm:p-10 md:grid-cols-[1fr_0.7fr] md:items-center md:p-12">
        <div className="relative">
          <div className="mb-7 flex items-center gap-3">
            <SlateAppIcon aria-hidden="true" className="size-12 shrink-0" />
            <span className="text-ink text-lg font-semibold tracking-tight">Slate</span>
          </div>
          <p className="text-mineral text-xs font-semibold tracking-[0.16em] uppercase">
            {eyebrow}
          </p>
          <h1 className="mt-3 max-w-lg text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
            {title}
          </h1>
          <p className="text-muted mt-3 max-w-md text-sm leading-6">{description}</p>
          <div className="mt-7 flex flex-wrap gap-2">{children}</div>
        </div>
        <div aria-hidden="true" className="relative hidden min-h-56 md:block">
          <div className="border-line absolute top-1/2 left-1/2 size-48 -translate-x-1/2 -translate-y-1/2 rounded-full border" />
          <div className="border-line/70 absolute top-1/2 left-1/2 size-64 -translate-x-1/2 -translate-y-1/2 rounded-full border" />
          <div className="bg-citron absolute top-8 left-4 w-32 -rotate-6 rounded-xl p-4 shadow-lg">
            <span className="bg-ink/25 mb-3 block size-2 rounded-full" />
            <span className="bg-ink/55 block h-2 w-20 rounded-full" />
            <span className="bg-ink/25 mt-2 block h-1.5 w-14 rounded-full" />
          </div>
          <div className="bg-mineral absolute right-3 bottom-7 w-36 rotate-3 rounded-xl p-4 shadow-lg">
            <span className="bg-paper-raised/50 mb-3 block size-2 rounded-full" />
            <span className="bg-paper-raised/80 block h-2 w-24 rounded-full" />
            <span className="bg-paper-raised/35 mt-2 block h-1.5 w-16 rounded-full" />
          </div>
          <span className="bg-clay ring-clay/20 absolute top-1/2 left-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-4" />
        </div>
      </section>
    </main>
  );
}
