import { cn } from "cn";
import type { ComponentProps } from "react";

type KbdProps = ComponentProps<"kbd"> & {
  variant?: "default" | "inverse";
};

function Kbd({ className, variant = "default", ...props }: KbdProps) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "in-data-[slot=tooltip-content]:bg-paper-raised/20 in-data-[slot=tooltip-content]:text-paper-raised dark:in-data-[slot=tooltip-content]:bg-paper-raised/10 pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm border px-1 font-sans text-xs font-medium select-none [&_svg:not([class*='size-'])]:size-3",
        variant === "inverse"
          ? "border-paper-raised/45 bg-paper-raised/15 text-paper-raised shadow-none"
          : "border-line bg-paper-raised text-ink shadow-sm",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
