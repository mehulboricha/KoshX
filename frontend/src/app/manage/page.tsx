"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Activity, DatabaseBackup, ShieldAlert, ShieldCheck, SlidersHorizontal, Users } from "lucide-react";
import { useAuth } from "@/components/auth-context";
import { AppShell } from "@/components/layout/app-shell";
import { BackupsTab } from "@/components/manage/backups-tab";
import { HttpsTab } from "@/components/manage/https-tab";
import { SystemTab } from "@/components/manage/system-tab";
import { UsersTab } from "@/components/manage/users-tab";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

type ManageTabKey = "users" | "backups" | "https" | "system";

function ManageContent() {
  const { user } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get("tab");
  const activeTab: ManageTabKey =
    rawTab === "backups" || rawTab === "https" || rawTab === "system" ? rawTab : "users";

  const [msg, setMsg] = React.useState<string | null>(null);
  const [errMsg, setErrMsg] = React.useState<string | null>(null);

  const setTab = (tab: ManageTabKey) => {
    setMsg(null);
    setErrMsg(null);
    router.replace(`/manage?tab=${tab}`, { scroll: false });
  };

  if (user && user.role !== "ADMIN") {
    return (
      <AppShell>
        <Card className="border-rose-500/40 bg-rose-500/5">
          <CardContent className="p-6 flex items-center gap-3 text-sm text-rose-400">
            <ShieldAlert className="h-5 w-5" />
            Admin privileges required to access instance management.
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  const tabs: { key: ManageTabKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { key: "users", label: "Users & Access", icon: Users },
    { key: "backups", label: "Backups & Storage", icon: DatabaseBackup },
    { key: "https", label: "HTTPS / TLS", icon: ShieldCheck },
    { key: "system", label: "Sync & System", icon: Activity },
  ];

  return (
    <AppShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-5 w-5 text-emerald-500" />
              <h1 className="text-xl font-semibold tracking-tight">Manage Instance</h1>
            </div>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              Admin controls for family users, audit logs, SQLite/JSON backups, and market price sync
            </p>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--card)] p-1">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors select-none ${
                    active
                      ? "bg-emerald-500/15 text-emerald-500 border border-emerald-500/30"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)]/40"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        {msg && <Badge variant="emerald">{msg}</Badge>}
        {errMsg && <Badge variant="rose">{errMsg}</Badge>}

        {activeTab === "users" && <UsersTab onMessage={setMsg} onError={setErrMsg} />}
        {activeTab === "backups" && <BackupsTab onMessage={setMsg} onError={setErrMsg} />}
        {activeTab === "https" && <HttpsTab onMessage={setMsg} onError={setErrMsg} />}
        {activeTab === "system" && <SystemTab onMessage={setMsg} onError={setErrMsg} />}
      </div>
    </AppShell>
  );
}

export default function ManagePage() {
  return (
    <React.Suspense
      fallback={
        <AppShell>
          <div className="p-6 text-xs text-[var(--muted-foreground)]">Loading admin console...</div>
        </AppShell>
      }
    >
      <ManageContent />
    </React.Suspense>
  );
}
