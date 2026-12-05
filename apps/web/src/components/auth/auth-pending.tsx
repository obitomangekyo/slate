import { Skeleton } from "#/components/ui/skeleton";

export function AuthPending({ mode }: { mode: "login" | "register" }) {
  const fields =
    mode === "login" ? ["email", "password"] : ["name", "email", "password", "confirm"];

  return (
    <section
      aria-label={mode === "login" ? "Loading sign-in page" : "Loading registration page"}
      className="auth-form-card"
    >
      <div className="auth-form-heading">
        <Skeleton className="h-7 w-48 max-w-full" />
        <Skeleton className="mt-3 h-4 w-full" />
        <Skeleton className="mt-2 h-4 w-3/4" />
      </div>
      <div className="mt-6 space-y-5">
        <Skeleton className="h-10 w-full rounded-md" />
        <Skeleton className="h-4 w-16" />
        {fields.map((field) => (
          <Skeleton key={field} className="h-10 w-full rounded-md" />
        ))}
        <Skeleton className="h-10 w-full rounded-md" />
      </div>
      <Skeleton className="mx-auto mt-5 h-4 w-44 max-w-full" />
    </section>
  );
}
