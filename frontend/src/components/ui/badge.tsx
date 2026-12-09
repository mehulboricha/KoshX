import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-[var(--secondary)] text-[var(--secondary-foreground)]",
        emerald:
          "border-emerald-500/30 bg-emerald-500/10 text-emerald-500 dark:text-emerald-400",
        rose:
          "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400",
        amber:
          "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
        outline: "border-[var(--border)] text-[var(--muted-foreground)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
