import * as React from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("animate-pulse rounded-md bg-[var(--muted)]/80", className)}
      aria-hidden="true"
      {...props}
    />
  );
}

export function KpiSkeletonGrid({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4" aria-busy="true" aria-label="Loading summary">
      {Array.from({ length: count }).map((_, idx) => (
        <Card key={idx}>
          <CardHeader className="pb-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-7 w-32 mt-1.5" />
          </CardHeader>
          <CardContent className="pt-1">
            <Skeleton className="h-3 w-full max-w-[160px]" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
