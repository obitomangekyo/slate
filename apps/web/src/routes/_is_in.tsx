import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { KeyboardChordHint } from "#/components/keyboard-chord-hint";
import { authQueryOptions } from "#/lib/auth";

export const Route = createFileRoute("/_is_in")({
  beforeLoad: async ({ context, location }) => {
    // Resolve the signed-in user before showing any page in the workspace.
    const user = await context.queryClient.query({ ...authQueryOptions, staleTime: "static" });

    if (!user) {
      // Save the requested page so login can return the person to where they started.
      throw redirect({
        to: "/login",
        ...(location.href !== "/" && { search: { redirect: location.href } }),
      });
    }

    return { user };
  },
  component: () => (
    <>
      <Outlet />
      <KeyboardChordHint />
    </>
  ),
});
