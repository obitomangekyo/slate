import { Link } from "@tanstack/react-router";
import { Hourglass } from "iconoir-react";
import type { ReactNode } from "react";
import { useEffect, useMemo } from "react";
import SlateAppIcon from "#/assets/svgs/slate-app-icon.svg?react";
import { normalizeError, reportError } from "#/lib/error-reporting";

function reloadPage() {
  globalThis.location?.reload();
}

export function RootPending() {
  return (
    <main className="bg-paper text-ink relative flex min-h-svh flex-col overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(#b6ad99_0.55px,transparent_0.55px)] bg-size-[20px_20px] opacity-35"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-56 -right-52 size-144 rounded-full bg-[radial-gradient(circle,rgb(210_210_122/24%),transparent_68%)]"
      />

      <header className="relative z-10 container mx-auto flex w-11/12 items-center justify-between py-5 sm:py-7">
        <div className="flex items-center gap-3">
          <SlateAppIcon aria-hidden="true" className="size-10 drop-shadow-sm" />
          <div className="leading-tight">
            <p className="text-ink text-sm font-semibold tracking-tight">Slate</p>
            <p className="text-muted mt-1 text-[0.62rem] font-semibold tracking-[0.14em] uppercase">
              A shared space for ideas
            </p>
          </div>
        </div>
        <output
          aria-live="polite"
          className="border-line/70 bg-paper-raised/75 flex items-center gap-2 rounded-full border px-3 py-2 text-xs font-medium shadow-sm"
        >
          <Hourglass
            aria-hidden="true"
            className="motion-safe:animate-hourglass-flip text-mineral size-1.5 shrink-0"
          />
          Getting things ready
        </output>
      </header>

      <div className="relative z-1 container mx-auto grid w-11/12 flex-1 items-center gap-5 py-5 lg:grid-cols-[0.9fr_1.1fr] lg:gap-8 lg:py-0">
        <section className="relative z-10 mx-auto max-w-xl text-center lg:mx-0 lg:text-left">
          <p className="text-mineral mb-4 text-[0.68rem] font-semibold tracking-[0.2em] uppercase">
            Your workspace
          </p>
          <h1 className="text-ink text-4xl leading-[1.06] font-semibold tracking-tighter sm:text-5xl lg:text-[3.8rem]">
            Good things take shape
            <span className="text-mineral-dark block font-[Georgia,serif] font-normal italic">
              together.
            </span>
          </h1>
          <p className="text-muted mx-auto mt-5 max-w-sm text-sm leading-6 sm:text-base lg:mx-0">
            Your page is on its way. We&apos;re getting the pieces into place.
          </p>
          <div className="text-muted mt-8 flex items-center justify-center gap-3 text-xs font-medium lg:justify-start">
            <Hourglass
              aria-hidden="true"
              className="motion-safe:animate-hourglass-flip text-mineral size-3 shrink-0"
            />
            <span>Opening Slate</span>
            <span aria-hidden="true" className="bg-line/60 h-3 w-px" />
            <span>Just a moment</span>
          </div>
        </section>

        <div aria-hidden="true" className="relative mx-auto aspect-[1.12] w-full max-w-xl">
          <div className="border-line/30 absolute inset-[8%] rounded-full border" />
          <div className="border-line/20 absolute inset-[1%] rounded-full border" />
          <svg
            aria-hidden="true"
            viewBox="0 0 560 500"
            fill="none"
            className="absolute inset-0 size-full"
          >
            <path
              d="M150 130C228 132 218 225 290 233S390 165 434 223 390 340 315 352 208 330 135 390"
              stroke="#54776E"
              strokeOpacity=".55"
              strokeWidth="2"
              strokeDasharray="5 8"
              strokeLinecap="round"
            />
            <circle cx="150" cy="130" r="5" fill="#54776E" />
            <circle cx="290" cy="233" r="5" fill="#54776E" />
            <circle cx="434" cy="223" r="5" fill="#54776E" />
            <circle cx="315" cy="352" r="5" fill="#54776E" />
            <circle cx="135" cy="390" r="5" fill="#54776E" />
          </svg>

          <div className="bg-citron shadow-ink/10 absolute top-[12%] left-[11%] w-[34%] -rotate-6 rounded-sm p-4 shadow-xl sm:p-5">
            <span className="bg-ink/30 mb-5 block size-2 rounded-full" />
            <span className="bg-ink/70 block h-2 w-4/5 rounded-full" />
            <span className="bg-ink/35 mt-2.5 block h-1.5 w-3/5 rounded-full" />
            <span className="bg-ink/20 mt-1.5 block h-1.5 w-2/3 rounded-full" />
          </div>

          <div className="border-line/60 bg-paper-raised/95 absolute top-[34%] right-[7%] w-[38%] rotate-[4deg] rounded-sm border p-4 shadow-[0_22px_45px_-28px_rgba(24,38,43,0.45)] sm:p-5">
            <span className="text-mineral mb-4 block text-[0.58rem] font-semibold tracking-[0.16em] uppercase">
              A calmer place to think
            </span>
            <span className="bg-ink/65 block h-2 w-4/5 rounded-full" />
            <span className="bg-ink/25 mt-2.5 block h-1.5 w-3/4 rounded-full" />
            <span className="bg-ink/25 mt-1.5 block h-1.5 w-1/2 rounded-full" />
          </div>

          <div className="bg-clay shadow-ink/10 absolute bottom-[13%] left-[16%] w-[32%] rotate-3 rounded-sm p-4 shadow-xl sm:p-5">
            <span className="bg-ink/30 mb-5 block size-2 rounded-full" />
            <span className="bg-ink/70 block h-2 w-4/5 rounded-full" />
            <span className="bg-ink/35 mt-2.5 block h-1.5 w-3/5 rounded-full" />
          </div>

          <div className="bg-mineral-dark absolute right-[13%] bottom-[11%] flex size-14 rotate-6 items-center justify-center rounded-full shadow-lg sm:size-16">
            <span className="bg-citron size-3 rounded-full ring-8 ring-white/10" />
          </div>

          <div className="bg-paper-raised/90 border-line/50 absolute top-[4%] right-[25%] rounded-sm border px-3 py-2 text-[0.6rem] font-medium tracking-wide shadow-md sm:px-4 sm:py-2.5">
            A new connection
          </div>
        </div>
      </div>

      <footer className="border-line/30 text-muted/80 relative z-10 container mx-auto flex w-11/12 items-center justify-between border-t py-4 text-[0.62rem] font-semibold tracking-[0.14em] uppercase">
        <span>Ideas, in good company</span>
        <span>Slate / Studio</span>
      </footer>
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
      <section className="border-line bg-paper-raised relative grid w-full max-w-4xl gap-8 overflow-hidden rounded-sm border p-7 shadow-[0_30px_90px_-50px_rgba(24,38,43,0.45)] sm:p-10 md:grid-cols-[1fr_0.7fr] md:items-center md:p-12">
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
          <div className="bg-citron absolute top-8 left-4 w-32 -rotate-6 rounded-sm p-4 shadow-lg">
            <span className="bg-ink/25 mb-3 block size-2 rounded-full" />
            <span className="bg-ink/55 block h-2 w-20 rounded-full" />
            <span className="bg-ink/25 mt-2 block h-1.5 w-14 rounded-full" />
          </div>
          <div className="bg-mineral absolute right-3 bottom-7 w-36 rotate-3 rounded-sm p-4 shadow-lg">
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
