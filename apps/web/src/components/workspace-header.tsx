import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import SlateAppIcon from "#/assets/svgs/slate-app-icon.svg?react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Skeleton } from "#/components/ui/skeleton";
import { useStepper } from "#/hooks/use-stepper";
import { authQueryOptions, useLogoutMutation } from "#/lib/auth";

export function WorkspaceHeader() {
  const { data: user, isPending: isUserPending } = useQuery(authQueryOptions);
  const logout = useLogoutMutation();
  const navigate = useNavigate();
  const logoutAndReturn = async () => {
    await logout.mutateAsync(undefined, {
      async onSuccess() {
        await navigate({ to: "/login" });
      },
    });
  };
  const logoutSteps = useStepper("Log out", async function* () {
    let confirmed = false;
    for (const seconds of [3, 2, 1]) {
      // A second click confirms; waiting through all three ticks cancels logout.
      const choice = yield { label: `Confirm log out? · ${seconds}s`, auto: 1_000 };
      if (choice === "click") {
        confirmed = true;
        break;
      }
    }
    if (!confirmed) return;

    // Advancing from this short status step starts the request below.
    yield { label: "Signing out...", busy: true, auto: 1 };
    try {
      await logoutAndReturn();
      return;
    } catch {
      const retry = yield { label: "Could not log out · click to retry" };
      if (retry !== "click") return;
      yield { label: "Signing out...", busy: true, auto: 1 };
      await logoutAndReturn();
    }
  });
  const fadeClass = logoutSteps.label.endsWith("· 3")
    ? "opacity-100"
    : logoutSteps.label.endsWith("· 2")
      ? "opacity-75"
      : logoutSteps.label.endsWith("· 1")
        ? "opacity-50"
        : "opacity-100";

  return (
    <header className="border-paper-raised/10 bg-ink/95 text-paper-raised sticky top-0 z-30 border-b backdrop-blur-md">
      <div className="container mx-auto flex h-18 w-11/12 items-center justify-between">
        <div className="flex items-center gap-4">
          <Link to="/" className="flex items-center gap-2.5 leading-none" aria-label="Slate home">
            <SlateAppIcon aria-hidden="true" className="size-10" />
            <span className="text-xl font-semibold tracking-tight">Slate</span>
          </Link>
          <span aria-hidden="true" className="bg-paper-raised/20 hidden h-6 w-px sm:block" />
          <span className="text-paper-raised/65 hidden text-[0.65rem] font-semibold tracking-[0.18em] uppercase sm:inline">
            Workspace
          </span>
        </div>
        {/* Keep profile details and account actions together in one small menu. */}
        <DropdownMenu>
          {/* Wait for the auth check before opening a menu with user-specific details. */}
          <DropdownMenuTrigger
            className="border-paper-raised/20 bg-paper-raised/10 text-paper-raised hover:bg-paper-raised/20 focus-visible:outline-citron flex size-10 items-center justify-center rounded-full border text-sm font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-label={isUserPending ? "Loading account" : "Account menu"}
            disabled={isUserPending}
          >
            {isUserPending ? (
              <Skeleton className="bg-paper-raised/25 size-5 rounded-full" />
            ) : (
              (user?.name?.slice(0, 1).toUpperCase() ?? "?")
            )}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={8}>
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                <span className="text-ink block text-sm font-semibold">{user?.name}</span>
                <span className="text-muted mt-0.5 block truncate text-xs font-normal">
                  {user?.email}
                </span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled>Settings · coming soon</DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              disabled={logoutSteps.busy || logout.isPending}
              className={cn("transition-opacity duration-700", fadeClass)}
              onClick={logoutSteps.advance}
              closeOnClick={false}
            >
              {logout.isPending ? "Signing out..." : logoutSteps.label}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
