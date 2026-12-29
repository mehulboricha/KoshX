"use client";

import * as React from "react";
import { Check, Copy, Download, KeyRound, Lock, Pencil, Plus, ShieldCheck, Smartphone, Trash2, Unlock, Upload, X } from "lucide-react";
import { useAuth } from "@/components/auth-context";
import { useGlobalFilters } from "@/components/filter-context";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  changePassword,
  confirm2fa,
  createHolder,
  deleteMyFinanceData,
  deleteNightlyBackup,
  disable2fa,
  disableUserPin,
  fetchBackupConfig,
  fetchSyncStatus,
  fetchSystemStorage,
  fetchTargetAllocation,
  importMyDataJson,
  optimizeSystemCache,
  restoreJsonBackup,
  restoreSqliteBackup,
  runBackupNow,
  setup2fa,
  setupUserPin,
  updateBackupConfig,
  updateHolder,
  updateOwnProfile,
  updateTargetAllocation,
  verifyLatestBackup,
  type Holder,
  type SyncStatusResponse,
  type SystemBackupConfig,
  type SystemStorageResponse,
} from "@/lib/api";

export default function SettingsPage() {
  const { user, refreshAuth, lockNow, recordPinUnlock } = useAuth();
  const { holders, refreshHolders } = useGlobalFilters();
  const [syncStatus, setSyncStatus] = React.useState<SyncStatusResponse | null>(null);
  const [alloc, setAlloc] = React.useState({
    equity_pct: 60,
    debt_pct: 25,
    gold_pct: 10,
    cash_pct: 5,
    monthly_expenses: 100000,
  });
  const [holderName, setHolderName] = React.useState("");
  const [holderPan, setHolderPan] = React.useState("");
  const [holderType, setHolderType] = React.useState<"INDIVIDUAL" | "SENIOR_CITIZEN" | "SUPER_SENIOR" | "HUF">("INDIVIDUAL");
  const [regime, setRegime] = React.useState<"NEW" | "OLD">("NEW");

  // Profile & password change state
  const [profileName, setProfileName] = React.useState("");
  const [profileEmail, setProfileEmail] = React.useState("");
  const [curPassword, setCurPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmNewPassword, setConfirmNewPassword] = React.useState("");

  React.useEffect(() => {
    if (user) {
      setProfileName(user.name);
      setProfileEmail(user.email);
    }
  }, [user]);

  // 2FA state
  const [twoFaPassword, setTwoFaPassword] = React.useState("");
  const [twoFaSetup, setTwoFaSetup] = React.useState<{ secret: string; otpauth_uri: string; qr_data_uri: string } | null>(null);
  const [twoFaCode, setTwoFaCode] = React.useState("");
  const [backupCodes, setBackupCodes] = React.useState<string[] | null>(null);
  const [disablePw, setDisablePw] = React.useState("");
  const [disableCode, setDisableCode] = React.useState("");

  const restoreRef = React.useRef<HTMLInputElement | null>(null);
  const restoreSqliteRef = React.useRef<HTMLInputElement | null>(null);
  const importMyDataRef = React.useRef<HTMLInputElement | null>(null);

  // Per-user 30-min PIN lock state
  const [pinNew, setPinNew] = React.useState("");
  const [pinSetupPw, setPinSetupPw] = React.useState("");
  const [pinDisableSecret, setPinDisableSecret] = React.useState("");

  // Manage personal data state
  const [showDeleteConfirm, setShowDeleteConfirm] = React.useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = React.useState("");
  const [personalBusy, setPersonalBusy] = React.useState(false);
  const [sqliteRestoring, setSqliteRestoring] = React.useState(false);
  const [storage, setStorage] = React.useState<SystemStorageResponse | null>(null);
  const [optimizingCache, setOptimizingCache] = React.useState(false);
  const [backupCfg, setBackupCfg] = React.useState<SystemBackupConfig>({
    enabled: true,
    frequency: "DAILY",
    hour: 23,
    minute: 15,
    day_of_week: "sun",
    interval_hours: 24,
    keep_last: 14,
  });
  const [savingBackupCfg, setSavingBackupCfg] = React.useState(false);
  const [runningBackupNow, setRunningBackupNow] = React.useState(false);
  const [verifyingBackup, setVerifyingBackup] = React.useState(false);
  const [deletingBackup, setDeletingBackup] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState<string | null>(null);
  const [errMsg, setErrMsg] = React.useState<string | null>(null);
  const [editingHolder, setEditingHolder] = React.useState<{
    id: number;
    name: string;
    holder_type: NonNullable<Holder["holder_type"]>;
    default_tax_regime: Holder["default_tax_regime"];
  } | null>(null);

  const load = React.useCallback(async () => {
    try {
      const [sync, tgt] = await Promise.all([
        fetchSyncStatus(),
        fetchTargetAllocation(),
      ]);
      setSyncStatus(sync);
      setAlloc(tgt);
      if (user?.role === "ADMIN") {
        fetchSystemStorage().then(setStorage).catch(() => undefined);
        fetchBackupConfig().then(setBackupCfg).catch(() => undefined);
      }
    } catch {
      // ignore
    }
  }, [user?.role]);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleAddHolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (holderPan.length !== 10) return;
    try {
      await createHolder({
        name: holderName.trim(),
        pan: holderPan.toUpperCase(),
        dob: null,
        is_senior_citizen: holderType === "SENIOR_CITIZEN" || holderType === "SUPER_SENIOR",
        holder_type: holderType,
        default_tax_regime: regime,
      });
      setHolderName("");
      setHolderPan("");
      await refreshHolders();
      setMsg(
        holderName.trim()
          ? "Family member added with custom name (prioritized over CAS)."
          : "PAN added — CAS import will populate the investor name automatically.",
      );
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to add holder");
    }
  };

  const handleSaveHolderEdit = async () => {
    if (!editingHolder) return;
    try {
      await updateHolder(editingHolder.id, {
        name: editingHolder.name.trim(),
        holder_type: editingHolder.holder_type,
        is_senior_citizen:
          editingHolder.holder_type === "SENIOR_CITIZEN" || editingHolder.holder_type === "SUPER_SENIOR",
        default_tax_regime: editingHolder.default_tax_regime,
      });
      setEditingHolder(null);
      await refreshHolders();
      setMsg("Holder updated.");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to update holder");
    }
  };

  const handleSaveAlloc = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateTargetAllocation(alloc);
      setMsg("Target allocation saved.");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Allocation must sum to 100%");
    }
  };

  return (
    <AppShell onDataMutated={load}>
      {msg && <Badge variant="emerald">{msg}</Badge>}
      {errMsg && <Badge variant="rose">{errMsg}</Badge>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Family PAN Holders</CardTitle>
            <CardDescription>Manage multi-PAN family members &amp; default tax regimes</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleAddHolder} className="grid gap-2 sm:grid-cols-5">
              <input
                value={holderName}
                onChange={(e) => setHolderName(e.target.value)}
                placeholder="Custom Name (optional; CAS fills if blank)"
                className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs sm:col-span-2"
              />
              <input
                value={holderPan}
                onChange={(e) => setHolderPan(e.target.value.toUpperCase())}
                placeholder="PAN (10 chars)"
                maxLength={10}
                className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-mono-num uppercase"
              />
              <select
                value={holderType}
                onChange={(e) => setHolderType(e.target.value as typeof holderType)}
                className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
              >
                <option value="INDIVIDUAL">Individual</option>
                <option value="SENIOR_CITIZEN">Senior (60+)</option>
                <option value="SUPER_SENIOR">Super Senior (80+)</option>
                <option value="HUF">HUF</option>
              </select>
              <div className="flex gap-1.5">
                <select
                  value={regime}
                  onChange={(e) => setRegime(e.target.value as "NEW" | "OLD")}
                  className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                >
                  <option value="NEW">NEW</option>
                  <option value="OLD">OLD</option>
                </select>
                <Button type="submit" size="sm">
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>
            </form>

            <div className="divide-y divide-[var(--border)] text-xs">
              {holders.map((h) =>
                editingHolder?.id === h.id ? (
                  <div key={h.id} className="flex flex-wrap items-center gap-2 py-2">
                    <input
                      value={editingHolder.name}
                      onChange={(e) => setEditingHolder({ ...editingHolder, name: e.target.value })}
                      placeholder="Custom Name (leave blank for CAS name)"
                      className="h-8 flex-1 min-w-[160px] rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
                    />
                    <select
                      value={editingHolder.holder_type}
                      onChange={(e) =>
                        setEditingHolder({
                          ...editingHolder,
                          holder_type: e.target.value as NonNullable<Holder["holder_type"]>,
                        })
                      }
                      className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                    >
                      <option value="INDIVIDUAL">Individual</option>
                      <option value="SENIOR_CITIZEN">Senior (60+)</option>
                      <option value="SUPER_SENIOR">Super Senior (80+)</option>
                      <option value="HUF">HUF</option>
                    </select>
                    <select
                      value={editingHolder.default_tax_regime}
                      onChange={(e) =>
                        setEditingHolder({
                          ...editingHolder,
                          default_tax_regime: e.target.value as "NEW" | "OLD",
                        })
                      }
                      className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                    >
                      <option value="NEW">NEW</option>
                      <option value="OLD">OLD</option>
                    </select>
                    <Button type="button" size="sm" variant="outline" onClick={handleSaveHolderEdit} aria-label="Save holder">
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditingHolder(null)}
                      aria-label="Cancel editing holder"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : (
                  <div key={h.id} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <span className="font-medium">{h.name}</span>
                      <span className="ml-2 font-mono-num text-[var(--muted-foreground)]">{h.pan}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Badge variant={h.is_custom_name === false ? "amber" : "outline"}>
                        {h.is_custom_name === false ? "CAS" : "Custom"}
                      </Badge>
                      <Badge variant="outline">{h.default_tax_regime}</Badge>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setEditingHolder({
                            id: h.id,
                            name: h.name,
                            holder_type: h.holder_type ?? "INDIVIDUAL",
                            default_tax_regime: h.default_tax_regime,
                          })
                        }
                        aria-label={`Edit ${h.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ),
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Target Asset Allocation &amp; Runway</CardTitle>
            <CardDescription>Drives the Dashboard Rebalancing &amp; Emergency Runway widgets</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveAlloc} className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span>Equity %</span>
                <input
                  type="number"
                  value={alloc.equity_pct}
                  onChange={(e) => setAlloc({ ...alloc, equity_pct: Number(e.target.value) })}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span>Debt %</span>
                <input
                  type="number"
                  value={alloc.debt_pct}
                  onChange={(e) => setAlloc({ ...alloc, debt_pct: Number(e.target.value) })}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span>Gold %</span>
                <input
                  type="number"
                  value={alloc.gold_pct}
                  onChange={(e) => setAlloc({ ...alloc, gold_pct: Number(e.target.value) })}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </label>
              <label className="space-y-1">
                <span>Cash %</span>
                <input
                  type="number"
                  value={alloc.cash_pct}
                  onChange={(e) => setAlloc({ ...alloc, cash_pct: Number(e.target.value) })}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </label>
              <label className="col-span-2 space-y-1">
                <span>Monthly Household Expenses (₹)</span>
                <input
                  type="number"
                  value={alloc.monthly_expenses}
                  onChange={(e) => setAlloc({ ...alloc, monthly_expenses: Number(e.target.value) })}
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </label>
              <div className="col-span-2">
                <Button type="submit" size="sm">Save Target Allocation</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-emerald-500" />
              Change Password
            </CardTitle>
            <CardDescription>
              Signed in as <span className="font-mono-num">{user?.email}</span>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setMsg(null);
                setErrMsg(null);
                if (newPassword !== confirmNewPassword) {
                  setErrMsg("New passwords do not match.");
                  return;
                }
                try {
                  const res = await changePassword({
                    current_password: curPassword,
                    new_password: newPassword,
                  });
                  setCurPassword("");
                  setNewPassword("");
                  setConfirmNewPassword("");
                  setMsg(res.message);
                } catch (err) {
                  setErrMsg(err instanceof Error ? err.message : "Failed to change password");
                }
              }}
              className="space-y-3 text-xs"
            >
              <input
                type="password"
                required
                value={curPassword}
                onChange={(e) => setCurPassword(e.target.value)}
                placeholder="Current password"
                className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password (min 8 chars)"
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder="Confirm new password"
                  className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
              </div>
              <Button type="submit" size="sm">
                <Lock className="h-3.5 w-3.5" />
                Update Password
              </Button>
            </form>
            <div className="pt-3 border-t border-[var(--border)]/60">
              <p className="text-[11px] font-medium text-[var(--muted-foreground)] mb-2">
                Account Profile (Display Name &amp; Username / Email)
              </p>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setMsg(null);
                  setErrMsg(null);
                  try {
                    await updateOwnProfile({ name: profileName.trim(), email: profileEmail.trim() });
                    await refreshAuth();
                    setMsg("Profile updated cleanly.");
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : "Failed to update profile");
                  }
                }}
                className="grid grid-cols-1 sm:grid-cols-3 gap-2"
              >
                <input
                  type="text"
                  required
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="Display Name"
                  className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3"
                />
                <input
                  type="text"
                  required
                  minLength={3}
                  value={profileEmail}
                  onChange={(e) => setProfileEmail(e.target.value)}
                  placeholder="Username or Email"
                  className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
                <Button type="submit" size="sm" variant="outline">
                  Save Profile
                </Button>
              </form>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-emerald-500" />
                Two-Factor Authentication (2FA)
              </span>
              <Badge variant={user?.totp_enabled ? "emerald" : "outline"}>
                {user?.totp_enabled ? "2FA Enabled" : "2FA Disabled"}
              </Badge>
            </CardTitle>
            <CardDescription>
              Protect login with a 6-digit Google Authenticator TOTP code
              {user?.totp_enabled ? ` • ${user.backup_codes_remaining} backup codes remaining` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {backupCodes && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-amber-400">
                    Save These 8 Single-Use Backup Codes
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      navigator.clipboard?.writeText(backupCodes.join("\n"));
                      setMsg("Backup codes copied to clipboard.");
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy
                  </Button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 font-mono-num text-[11px]">
                  {backupCodes.map((c) => (
                    <div key={c} className="rounded bg-[var(--background)] px-2 py-1 text-center border border-[var(--border)]">
                      {c}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {!user?.totp_enabled && !twoFaSetup && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setMsg(null);
                  setErrMsg(null);
                  try {
                    const res = await setup2fa(twoFaPassword);
                    setTwoFaSetup(res);
                    setTwoFaPassword("");
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : "Failed to initialize 2FA");
                  }
                }}
                className="flex flex-wrap items-center gap-2"
              >
                <input
                  type="password"
                  required
                  value={twoFaPassword}
                  onChange={(e) => setTwoFaPassword(e.target.value)}
                  placeholder="Confirm account password to begin"
                  className="h-9 flex-1 min-w-[180px] rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
                />
                <Button type="submit" size="sm">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Set Up Authenticator
                </Button>
              </form>
            )}

            {twoFaSetup && (
              <div className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-3">
                <div className="flex flex-col sm:flex-row gap-4 items-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={twoFaSetup.qr_data_uri}
                    alt="Scan with Google Authenticator"
                    className="h-36 w-36 rounded-lg border border-[var(--border)] bg-white p-1 shrink-0"
                  />
                  <div className="space-y-2 min-w-0 flex-1">
                    <p className="font-medium">1. Scan this QR code in Google Authenticator</p>
                    <p className="text-[11px] text-[var(--muted-foreground)]">
                      Or enter setup key manually:{" "}
                      <span className="font-mono-num text-[var(--foreground)] select-all">{twoFaSetup.secret}</span>
                    </p>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setMsg(null);
                        setErrMsg(null);
                        try {
                          const res = await confirm2fa(twoFaCode);
                          setTwoFaSetup(null);
                          setTwoFaCode("");
                          setBackupCodes(res.backup_codes);
                          await refreshAuth();
                          setMsg("Two-factor authentication is now enabled.");
                        } catch (err) {
                          setErrMsg(err instanceof Error ? err.message : "Invalid verification code");
                        }
                      }}
                      className="flex flex-wrap items-center gap-2 pt-1"
                    >
                      <input
                        type="text"
                        required
                        maxLength={6}
                        value={twoFaCode}
                        onChange={(e) => setTwoFaCode(e.target.value)}
                        placeholder="Enter 6-digit code"
                        className="h-9 w-36 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-center font-mono-num tracking-widest"
                      />
                      <Button type="submit" size="sm">Verify &amp; Activate</Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setTwoFaSetup(null);
                          setTwoFaCode("");
                        }}
                      >
                        Cancel
                      </Button>
                    </form>
                  </div>
                </div>
              </div>
            )}

            {user?.totp_enabled && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setMsg(null);
                  setErrMsg(null);
                  try {
                    await disable2fa({ password: disablePw, code: disableCode });
                    setDisablePw("");
                    setDisableCode("");
                    setBackupCodes(null);
                    await refreshAuth();
                    setMsg("Two-factor authentication disabled.");
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : "Failed to disable 2FA");
                  }
                }}
                className="flex flex-wrap items-center gap-2 pt-1"
              >
                <input
                  type="password"
                  required
                  value={disablePw}
                  onChange={(e) => setDisablePw(e.target.value)}
                  placeholder="Account password"
                  className="h-8 flex-1 min-w-[140px] rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
                <input
                  type="text"
                  required
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value)}
                  placeholder="6-digit OTP or backup code"
                  className="h-8 w-44 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono-num"
                />
                <Button type="submit" size="sm" variant="outline">
                  <Unlock className="h-3.5 w-3.5" />
                  Disable 2FA
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-emerald-500" />
              App PIN Lock (6-Digit Per Device)
            </span>
            <Badge variant={user?.pin_enabled ? "emerald" : "outline"}>
              {user?.pin_enabled ? "PIN Enabled" : "PIN Disabled"}
            </Badge>
          </CardTitle>
          <CardDescription>
            Require a strict 6-digit numeric PIN whenever you reopen the app/tab, or every 30 minutes while open.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 lg:grid-cols-2 text-xs">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setMsg(null);
              setErrMsg(null);
              if (pinNew.length !== 6) {
                setErrMsg("PIN must be exactly 6 numeric digits.");
                return;
              }
              try {
                await setupUserPin({ pin: pinNew, password: pinSetupPw });
                setPinNew("");
                setPinSetupPw("");
                await refreshAuth();
                recordPinUnlock();
                setMsg("6-digit PIN lock saved. This device is unlocked for the current session (up to 30 minutes).");
              } catch (err) {
                setErrMsg(err instanceof Error ? err.message : "Failed to save PIN lock");
              }
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="password"
              inputMode="numeric"
              required
              minLength={6}
              maxLength={6}
              value={pinNew}
              onChange={(e) => setPinNew(e.target.value.replace(/\D+/g, "").slice(0, 6))}
              placeholder={user?.pin_enabled ? "New 6-digit PIN" : "Set 6-digit PIN"}
              className="h-9 w-40 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num tracking-widest"
            />
            <input
              type="password"
              required
              value={pinSetupPw}
              onChange={(e) => setPinSetupPw(e.target.value)}
              placeholder="Account password"
              className="h-9 flex-1 min-w-[160px] rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
            />
            <Button type="submit" size="sm">
              <Lock className="h-3.5 w-3.5" />
              {user?.pin_enabled ? "Update PIN" : "Enable PIN Lock"}
            </Button>
          </form>

          {user?.pin_enabled && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setMsg(null);
                setErrMsg(null);
                const val = pinDisableSecret.trim();
                try {
                  await disableUserPin(
                    /^\d{6}$/.test(val) ? { pin: val, password: val } : { password: val },
                  );
                  setPinDisableSecret("");
                  await refreshAuth();
                  setMsg("App PIN lock disabled for your account.");
                } catch (err) {
                  setErrMsg(err instanceof Error ? err.message : "Failed to disable PIN lock");
                }
              }}
              className="flex flex-wrap items-center justify-end gap-2"
            >
              <input
                type="password"
                required
                value={pinDisableSecret}
                onChange={(e) => setPinDisableSecret(e.target.value)}
                placeholder="Current PIN or account password"
                className="h-9 flex-1 min-w-[180px] rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
              />
              <Button type="submit" size="sm" variant="outline">
                <Unlock className="h-3.5 w-3.5" />
                Disable PIN
              </Button>
              <Button type="button" size="sm" variant="secondary" onClick={lockNow}>
                <Lock className="h-3.5 w-3.5" />
                Lock Now
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      <div className={user?.role === "ADMIN" ? "grid gap-4 lg:grid-cols-2" : undefined}>
        <Card>
          <CardHeader>
            <CardTitle>Manage Personal Data</CardTitle>
            <CardDescription>
              Export, restore/import, or reset all of your personal PANs, holdings, bank accounts, loans, tax entries, and goals
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <a href="/api/system/export/my-data" download="koshx-my-data.json">
                <Button size="sm" variant="outline" disabled={personalBusy}>
                  <Download className="h-3.5 w-3.5" />
                  Export My Data (JSON)
                </Button>
              </a>
              <input
                ref={importMyDataRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setMsg(null);
                  setErrMsg(null);
                  setPersonalBusy(true);
                  try {
                    const res = await importMyDataJson(file);
                    await refreshHolders();
                    await load();
                    setMsg(
                      `Personal data imported (${res.counts.holders ?? 0} PAN holders, ${res.counts.transactions ?? 0} transactions).`,
                    );
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : "Failed to import personal data");
                  } finally {
                    setPersonalBusy(false);
                  }
                }}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={personalBusy}
                onClick={() => importMyDataRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                Import My Data (JSON)
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={personalBusy}
                className="border-rose-500/40 text-rose-400 hover:bg-rose-500/10"
                onClick={() => {
                  setShowDeleteConfirm((prev) => !prev);
                  setDeleteConfirmText("");
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Finance Data
              </Button>
            </div>

            {showDeleteConfirm && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setMsg(null);
                  setErrMsg(null);
                  setPersonalBusy(true);
                  try {
                    await deleteMyFinanceData(deleteConfirmText);
                    setShowDeleteConfirm(false);
                    setDeleteConfirmText("");
                    await refreshHolders();
                    await load();
                    setMsg("All personal finance data wiped. Your account is now a clean slate.");
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : "Failed to delete finance data");
                  } finally {
                    setPersonalBusy(false);
                  }
                }}
                className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 space-y-2"
              >
                <p className="text-rose-300">
                  This permanently erases all of your PAN holders, holdings, transactions, bank accounts, FDs, PPF, NPS, loans, goals, and tax records. Your login, 2FA, PIN lock, and shared prices remain untouched. Type <span className="font-mono-num font-bold">DELETE</span> to confirm:
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    required
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="Type DELETE to confirm"
                    className="h-8 w-44 rounded border border-rose-500/40 bg-[var(--background)] px-2.5 font-mono-num"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={personalBusy || deleteConfirmText.trim().toUpperCase() !== "DELETE"}
                    className="bg-rose-600 hover:bg-rose-700 text-white"
                  >
                    {personalBusy ? "Erasing..." : "Confirm Clean Slate"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setShowDeleteConfirm(false);
                      setDeleteConfirmText("");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>

        {user?.role === "ADMIN" && (
          <Card>
            <CardHeader>
              <CardTitle>Admin System Backup &amp; Restore</CardTitle>
              <CardDescription>
                Full multi-user SQLite (.db) snapshot (fast binary restore for SQLite instances) &amp; portable JSON archive
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <a href="/api/system/backup/sqlite" download="koshx-backup.db">
                  <Button size="sm" variant="outline"><Download className="h-3.5 w-3.5" />SQLite .db Backup</Button>
                </a>
                <input
                  ref={restoreSqliteRef}
                  type="file"
                  accept=".db,.gz,.sqlite,.sqlite3"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    setMsg(null);
                    setErrMsg(null);
                    setSqliteRestoring(true);
                    try {
                      const res = await restoreSqliteBackup(file);
                      await refreshAuth();
                      if (res.reauth_required) {
                        setMsg("SQLite backup restored. Please sign in with your restored account.");
                        return;
                      }
                      await refreshHolders();
                      await load();
                      setMsg(`SQLite backup restored (${(res.size_bytes / (1024 * 1024)).toFixed(2)} MB).`);
                    } catch (err) {
                      setErrMsg(err instanceof Error ? err.message : "Failed to restore SQLite backup.");
                    } finally {
                      setSqliteRestoring(false);
                    }
                  }}
                />
                <Button size="sm" disabled={sqliteRestoring} onClick={() => restoreSqliteRef.current?.click()}>
                  <Upload className="h-3.5 w-3.5" />
                  {sqliteRestoring ? "Restoring .db..." : "Restore SQLite (.db)"}
                </Button>
                <a href="/api/system/backup/json" download="koshx-backup.json">
                  <Button size="sm" variant="outline"><Download className="h-3.5 w-3.5" />Full JSON Backup</Button>
                </a>
                <input
                  ref={restoreRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    setMsg(null);
                    setErrMsg(null);
                    try {
                      const res = await restoreJsonBackup(file);
                      await refreshAuth();
                      if (res.reauth_required) {
                        setMsg("JSON backup restored. Please sign in with your restored account.");
                        return;
                      }
                      await refreshHolders();
                      await load();
                      setMsg("JSON backup restored.");
                    } catch (err) {
                      setErrMsg(err instanceof Error ? err.message : "Failed to restore JSON backup.");
                    }
                  }}
                />
                <Button size="sm" variant="outline" onClick={() => restoreRef.current?.click()}>
                  <Upload className="h-3.5 w-3.5" />Restore JSON
                </Button>
              </div>

              {storage && (
                <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-3 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-4">
                      <div>
                        <span className="text-[var(--muted-foreground)]">Config DB: </span>
                        <strong className="font-mono-num">{(storage.config_db_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
                      </div>
                      <div>
                        <span className="text-[var(--muted-foreground)]">Cache DB: </span>
                        <strong className="font-mono-num">{(storage.cache_db_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
                      </div>
                      <div>
                        <span className="text-[var(--muted-foreground)]">Nightly Backups ({storage.backup_count}): </span>
                        <strong className="font-mono-num">{(storage.backup_total_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {storage.backups.length > 0 && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={verifyingBackup}
                          onClick={async () => {
                            setVerifyingBackup(true);
                            setMsg(null);
                            setErrMsg(null);
                            try {
                              const res = await verifyLatestBackup();
                              setStorage(res);
                              if (res.verified) {
                                setMsg(`Integrity check passed for ${res.verification.filename}.`);
                              } else {
                                setErrMsg(`Integrity check failed for ${res.verification.filename}: ${res.verification.detail}`);
                              }
                            } catch (err) {
                              setErrMsg(err instanceof Error ? err.message : "Failed to verify backup.");
                            } finally {
                              setVerifyingBackup(false);
                            }
                          }}
                        >
                          {verifyingBackup ? "Verifying..." : "Verify Latest"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={optimizingCache}
                        onClick={async () => {
                          setOptimizingCache(true);
                          setMsg(null);
                          setErrMsg(null);
                          try {
                            const res = await optimizeSystemCache();
                            setStorage(res);
                            setMsg("Response cache cleared and SQLite PRAGMA optimize + WAL checkpoint completed.");
                          } catch (err) {
                            setErrMsg(err instanceof Error ? err.message : "Failed to optimize caches.");
                          } finally {
                            setOptimizingCache(false);
                          }
                        }}
                      >
                        {optimizingCache ? "Optimizing..." : "Optimize & Trim Cache"}
                      </Button>
                    </div>
                  </div>

                  {storage.last_verification && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <Badge variant={storage.last_verification.ok ? "emerald" : "rose"}>
                        {storage.last_verification.ok ? "Integrity OK" : "Integrity Failed"}
                      </Badge>
                      <span className="font-mono-num text-[var(--muted-foreground)]">
                        {storage.last_verification.filename}
                      </span>
                      <span className="text-[var(--muted-foreground)]">
                        checked {storage.last_verification.checked_at.slice(0, 19).replace("T", " ")} IST
                      </span>
                    </div>
                  )}

                  {storage.backups.length > 0 ? (
                    <div className="max-h-44 overflow-y-auto divide-y divide-[var(--border)] rounded border border-[var(--border)]">
                      {storage.backups.map((b) => (
                        <div key={b.filename} className="flex items-center justify-between px-2.5 py-1.5">
                          <span className="font-mono-num">{b.filename}</span>
                          <div className="flex items-center gap-3">
                            <span className="text-[var(--muted-foreground)] font-mono-num">
                              {(b.size_bytes / (1024 * 1024)).toFixed(2)} MB
                            </span>
                            <a href={`/api/system/backups/${encodeURIComponent(b.filename)}`} download={b.filename}>
                              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs">
                                <Download className="h-3 w-3 mr-1" />
                                Download
                              </Button>
                            </a>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-xs text-rose-400 hover:text-rose-300"
                              disabled={deletingBackup === b.filename}
                              onClick={async () => {
                                if (!window.confirm(`Delete backup snapshot ${b.filename}?`)) return;
                                setDeletingBackup(b.filename);
                                setMsg(null);
                                setErrMsg(null);
                                try {
                                  const res = await deleteNightlyBackup(b.filename);
                                  setStorage(res);
                                  setMsg(`Deleted snapshot ${res.deleted}.`);
                                } catch (err) {
                                  setErrMsg(err instanceof Error ? err.message : "Failed to delete snapshot.");
                                } finally {
                                  setDeletingBackup(null);
                                }
                              }}
                              title={`Delete ${b.filename}`}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[var(--muted-foreground)]">
                      No snapshots found yet. Configure the automated schedule below or run one now.
                    </p>
                  )}

                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setSavingBackupCfg(true);
                      setMsg(null);
                      setErrMsg(null);
                      try {
                        const saved = await updateBackupConfig(backupCfg);
                        setBackupCfg(saved);
                        setMsg("Automated backup schedule updated.");
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : "Failed to save backup schedule.");
                      } finally {
                        setSavingBackupCfg(false);
                      }
                    }}
                    className="border-t border-[var(--border)] pt-3 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-2 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={backupCfg.enabled}
                          onChange={(e) => setBackupCfg({ ...backupCfg, enabled: e.target.checked })}
                        />
                        <span>Enable Automated Scheduled Backups (Gzip .db.gz)</span>
                      </label>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={runningBackupNow}
                        onClick={async () => {
                          setRunningBackupNow(true);
                          setMsg(null);
                          setErrMsg(null);
                          try {
                            const res = await runBackupNow();
                            setStorage(res);
                            setMsg(`Created snapshot ${res.created}.`);
                          } catch (err) {
                            setErrMsg(err instanceof Error ? err.message : "Failed to run backup.");
                          } finally {
                            setRunningBackupNow(false);
                          }
                        }}
                      >
                        {runningBackupNow ? "Backing up..." : "Run Backup Now"}
                      </Button>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-5">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted-foreground)]">Frequency</span>
                        <select
                          value={backupCfg.frequency}
                          onChange={(e) =>
                            setBackupCfg({
                              ...backupCfg,
                              frequency: e.target.value as SystemBackupConfig["frequency"],
                            })
                          }
                          className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2"
                        >
                          <option value="DAILY">Daily (IST)</option>
                          <option value="WEEKLY">Weekly (IST)</option>
                          <option value="INTERVAL_HOURS">Every N Hours</option>
                        </select>
                      </label>

                      {backupCfg.frequency === "INTERVAL_HOURS" ? (
                        <label className="space-y-1">
                          <span className="text-[11px] text-[var(--muted-foreground)]">Interval (Hours)</span>
                          <input
                            type="number"
                            min={1}
                            max={168}
                            value={backupCfg.interval_hours}
                            onChange={(e) =>
                              setBackupCfg({ ...backupCfg, interval_hours: Number(e.target.value || 24) })
                            }
                            className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                          />
                        </label>
                      ) : (
                        <>
                          {backupCfg.frequency === "WEEKLY" && (
                            <label className="space-y-1">
                              <span className="text-[11px] text-[var(--muted-foreground)]">Day</span>
                              <select
                                value={backupCfg.day_of_week}
                                onChange={(e) =>
                                  setBackupCfg({
                                    ...backupCfg,
                                    day_of_week: e.target.value as SystemBackupConfig["day_of_week"],
                                  })
                                }
                                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2"
                              >
                                <option value="sun">Sunday</option>
                                <option value="mon">Monday</option>
                                <option value="tue">Tuesday</option>
                                <option value="wed">Wednesday</option>
                                <option value="thu">Thursday</option>
                                <option value="fri">Friday</option>
                                <option value="sat">Saturday</option>
                              </select>
                            </label>
                          )}
                          <label className="space-y-1">
                            <span className="text-[11px] text-[var(--muted-foreground)]">Hour (0-23 IST)</span>
                            <input
                              type="number"
                              min={0}
                              max={23}
                              value={backupCfg.hour}
                              onChange={(e) => setBackupCfg({ ...backupCfg, hour: Number(e.target.value || 0) })}
                              className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[11px] text-[var(--muted-foreground)]">Minute (0-59)</span>
                            <input
                              type="number"
                              min={0}
                              max={59}
                              value={backupCfg.minute}
                              onChange={(e) => setBackupCfg({ ...backupCfg, minute: Number(e.target.value || 0) })}
                              className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                            />
                          </label>
                        </>
                      )}

                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted-foreground)]">Keep Last (Files)</span>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={backupCfg.keep_last}
                          onChange={(e) => setBackupCfg({ ...backupCfg, keep_last: Number(e.target.value || 14) })}
                          className="h-8 w-full rounded border border-[var(--border)] bg-[var(--card)] px-2 font-mono-num"
                        />
                      </label>

                      <div className="flex items-end">
                        <Button type="submit" size="sm" className="w-full" disabled={savingBackupCfg}>
                          {savingBackupCfg ? "Saving..." : "Save Schedule"}
                        </Button>
                      </div>
                    </div>
                  </form>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Price Sync Engine Logs</CardTitle>
          <CardDescription>
            {syncStatus?.schedule ?? "Daily at 23:00 IST (Asia/Kolkata)"} &bull; Shared NAVs &amp; market prices across all users (30-min cooldown between manual syncs)
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-2 text-xs">
            {(syncStatus?.sources ?? []).length > 0 ? (
              (syncStatus?.sources ?? []).map((s) => (
                <div key={s.source} className="flex items-center justify-between gap-2 rounded border border-[var(--border)] px-3 py-2">
                  <div className="min-w-0">
                    <span className="font-medium">{s.source}</span>
                    {s.error_message && <p className="text-[11px] text-rose-500 truncate">{s.error_message}</p>}
                  </div>
                  <span className="text-[var(--muted-foreground)] shrink-0">
                    Updated {s.assets_updated} assets / {s.prices_inserted} prices
                  </span>
                  <Badge variant={s.status === "SUCCESS" ? "emerald" : s.status === "PARTIAL" ? "amber" : "rose"}>
                    {s.status}
                  </Badge>
                </div>
              ))
            ) : (
              <p className="text-[var(--muted-foreground)]">No price syncs recorded yet. Click &ldquo;Sync Prices&rdquo; in the top bar.</p>
            )}
          </div>
        </CardContent>
      </Card>
    </AppShell>
  );
}
