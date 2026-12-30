"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";

export default function AdminUsersRedirectPage() {
  const router = useRouter();

  React.useEffect(() => {
    router.replace("/manage?tab=users");
  }, [router]);

  return (
    <AppShell>
      <div className="p-6 text-xs text-[var(--muted-foreground)]">
        Redirecting to Manage &rarr; Users &amp; Access...
      </div>
    </AppShell>
  );
}
