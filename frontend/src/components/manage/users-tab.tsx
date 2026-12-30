"use client";

import * as React from "react";
import {
  Activity,
  KeyRound,
  LogIn,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
} from "lucide-react";
import { useAuth } from "@/components/auth-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  adminResetUser2fa,
  createAdminUser,
  deleteAdminUser,
  fetchAdminAuditLogs,
  fetchAdminUsers,
  fetchLogRetention,
  impersonateUser,
  pruneLogsNow,
  updateAdminUser,
  updateLogRetention,
  type AdminUserItem,
  type AuditLogItem,
} from "@/lib/api";
import { formatDateIN } from "@/lib/format";

interface UsersTabProps {
  onMessage: (msg: string | null) => void;
  onError: (err: string | null) => void;
}

export function UsersTab({ onMessage, onError }: UsersTabProps) {
  const { user: currentUser, refreshAuth } = useAuth();
  const [users, setUsers] = React.useState<AdminUserItem[]>([]);
  const [auditLogs, setAuditLogs] = React.useState<AuditLogItem[]>([]);
  const [auditActionFilter, setAuditActionFilter] = React.useState("");
  const [retentionDays, setRetentionDays] = React.useState<number>(90);
  const [savingRetention, setSavingRetention] = React.useState(false);
  const [pruningLogs, setPruningLogs] = React.useState(false);
  const [loading, setLoading] = React.useState(true);

  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [role, setRole] = React.useState<"USER" | "ADMIN">("USER");
  const [busy, setBusy] = React.useState(false);

  const [resetPwUserId, setResetPwUserId] = React.useState<number | null>(null);
  const [newUserPassword, setNewUserPassword] = React.useState("");
  const [editUser, setEditUser] = React.useState<{
    id: number;
    name: string;
    email: string;
    role: "USER" | "ADMIN";
  } | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [list, logs, ret] = await Promise.all([
        fetchAdminUsers(),
        fetchAdminAuditLogs(100, auditActionFilter || undefined),
        fetchLogRetention().catch(() => ({ retention_days: 90 })),
      ]);
      setUsers(list);
      setAuditLogs(logs);
      setRetentionDays(ret.retention_days);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to load users");
    } finally {
      setLoading(false);
    }
  }, [auditActionFilter, onError]);

  React.useEffect(() => {
    if (currentUser?.role === "ADMIN") {
      load();
    } else {
      setLoading(false);
    }
  }, [currentUser?.role, load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    onError(null);
    onMessage(null);
    try {
      await createAdminUser({
        name: name.trim(),
        email: email.trim(),
        password,
        role,
        is_active: true,
      });
      setName("");
      setEmail("");
      setPassword("");
      setRole("USER");
      onMessage("User created cleanly.");
      await load();
    } catch (e2) {
      onError(e2 instanceof Error ? e2.message : "Failed to create user");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = async (u: AdminUserItem) => {
    onError(null);
    onMessage(null);
    try {
      await updateAdminUser(u.id, { is_active: !u.is_active });
      onMessage(`${u.email} ${!u.is_active ? "enabled" : "disabled"}.`);
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to update user status");
    }
  };

  const handleResetPassword = async (userId: number) => {
    if (newUserPassword.length < 8) {
      onError("New password must be at least 8 characters.");
      return;
    }
    onError(null);
    onMessage(null);
    try {
      await updateAdminUser(userId, { password: newUserPassword });
      setResetPwUserId(null);
      setNewUserPassword("");
      onMessage("Password updated (existing sessions invalidated).");
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to reset password");
    }
  };

  const handleReset2fa = async (u: AdminUserItem) => {
    if (!window.confirm(`Disable 2FA for ${u.email}? They will sign in with password only until re-enabled.`)) return;
    onError(null);
    onMessage(null);
    try {
      await adminResetUser2fa(u.id);
      onMessage(`2FA cleared for ${u.email}.`);
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to reset 2FA");
    }
  };

  const handleDelete = async (u: AdminUserItem) => {
    if (!window.confirm(`Permanently remove ${u.email} and ALL of their PAN holders, accounts, and transactions?`)) {
      return;
    }
    onError(null);
    onMessage(null);
    try {
      await deleteAdminUser(u.id);
      onMessage(`Removed user ${u.email}.`);
      await load();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to delete user");
    }
  };

  const handleImpersonate = async (u: AdminUserItem) => {
    onError(null);
    try {
      await impersonateUser(u.id);
      await refreshAuth();
      window.location.href = "/";
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to impersonate user");
    }
  };

  const activeCount = users.filter((u) => u.is_active).length;
  const twoFaCount = users.filter((u) => u.totp_enabled).length;
  const totalHolders = users.reduce((acc, u) => acc + u.holder_count, 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Total Users</p>
            <p className="mt-1 text-xl font-semibold font-mono-num">{users.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Active Accounts</p>
            <p className="mt-1 text-xl font-semibold font-mono-num text-emerald-500">{activeCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">2FA Protected</p>
            <p className="mt-1 text-xl font-semibold font-mono-num">{twoFaCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-[11px] text-[var(--muted-foreground)]">Total PAN Holders</p>
            <p className="mt-1 text-xl font-semibold font-mono-num">{totalHolders}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Add New User</CardTitle>
          <CardDescription>Each user receives a completely isolated portfolio, CAS ledger, and tax workspace</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-5">
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Full Name"
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs outline-none focus:border-emerald-500"
            />
            <input
              type="text"
              required
              minLength={3}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Username or email"
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs outline-none focus:border-emerald-500"
            />
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min 8 chars)"
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-mono-num outline-none focus:border-emerald-500"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as "USER" | "ADMIN")}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs outline-none focus:border-emerald-500"
            >
              <option value="USER">Standard User</option>
              <option value="ADMIN">Administrator</option>
            </select>
            <Button type="submit" size="sm" disabled={busy} className="h-9">
              <Plus className="h-3.5 w-3.5" />
              {busy ? "Adding..." : "Add User"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>User Directory</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="border-y border-[var(--border)] text-[var(--muted-foreground)] bg-[var(--background)]/40">
              <tr>
                <th className="px-4 py-2.5 font-medium">User</th>
                <th className="px-4 py-2.5 font-medium">Role</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">2FA</th>
                <th className="px-4 py-2.5 font-medium text-right">PANs</th>
                <th className="px-4 py-2.5 font-medium">Last Login</th>
                <th className="px-4 py-2.5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-[var(--muted-foreground)]">
                    Loading users...
                  </td>
                </tr>
              ) : (
                users.map((u) => {
                  const isSelf = u.id === currentUser?.id;
                  return (
                    <React.Fragment key={u.id}>
                      <tr className="hover:bg-[var(--muted)]/20">
                        <td className="px-4 py-3">
                          <div className="font-medium flex items-center gap-1.5">
                            {u.name}
                            {isSelf && <Badge variant="outline">You</Badge>}
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)] font-mono-num">{u.email}</div>
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant={u.role === "ADMIN" ? "amber" : "outline"}>
                            {u.role === "ADMIN" ? (
                              <span className="inline-flex items-center gap-1">
                                <Shield className="h-3 w-3" /> ADMIN
                              </span>
                            ) : (
                              "USER"
                            )}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant={u.is_active ? "emerald" : "rose"}>
                            {u.is_active ? "Enabled" : "Disabled"}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">
                          {u.totp_enabled ? (
                            <Badge variant="emerald">
                              <span className="inline-flex items-center gap-1">
                                <ShieldCheck className="h-3 w-3" /> 2FA On
                              </span>
                            </Badge>
                          ) : (
                            <span className="text-[var(--muted-foreground)]">Off</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-num">{u.holder_count}</td>
                        <td className="px-4 py-3 font-mono-num text-[var(--muted-foreground)]">
                          {u.last_login_at ? formatDateIN(u.last_login_at.slice(0, 10)) : "Never"}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1.5">
                            {!isSelf && u.is_active && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleImpersonate(u)}
                                title="Log in as this user"
                              >
                                <LogIn className="h-3.5 w-3.5 text-emerald-500" />
                                Impersonate
                              </Button>
                            )}
                            {!isSelf && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleToggleActive(u)}
                                title={u.is_active ? "Disable user" : "Enable user"}
                              >
                                <Power className={`h-3.5 w-3.5 ${u.is_active ? "text-amber-500" : "text-emerald-500"}`} />
                                {u.is_active ? "Disable" : "Enable"}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setResetPwUserId(null);
                                setEditUser(
                                  editUser?.id === u.id
                                    ? null
                                    : { id: u.id, name: u.name, email: u.email, role: u.role },
                                );
                              }}
                              title="Edit user details"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setEditUser(null);
                                setResetPwUserId(resetPwUserId === u.id ? null : u.id);
                                setNewUserPassword("");
                              }}
                              title="Reset password"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                            </Button>
                            {u.totp_enabled && !isSelf && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleReset2fa(u)}
                                title="Reset 2FA"
                              >
                                <UserCheck className="h-3.5 w-3.5 text-amber-500" />
                                Reset 2FA
                              </Button>
                            )}
                            {!isSelf && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleDelete(u)}
                                title="Remove user"
                              >
                                <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {editUser?.id === u.id && (
                        <tr className="bg-[var(--background)]/60">
                          <td colSpan={7} className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <input
                                type="text"
                                value={editUser.name}
                                onChange={(e) => setEditUser({ ...editUser, name: e.target.value })}
                                placeholder="Full Name"
                                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs"
                              />
                              <input
                                type="text"
                                minLength={3}
                                value={editUser.email}
                                onChange={(e) => setEditUser({ ...editUser, email: e.target.value })}
                                placeholder="Username or email"
                                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-mono-num"
                              />
                              {!isSelf && (
                                <select
                                  value={editUser.role}
                                  onChange={(e) =>
                                    setEditUser({ ...editUser, role: e.target.value as "USER" | "ADMIN" })
                                  }
                                  className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
                                >
                                  <option value="USER">USER</option>
                                  <option value="ADMIN">ADMIN</option>
                                </select>
                              )}
                              <Button
                                size="sm"
                                onClick={async () => {
                                  onError(null);
                                  onMessage(null);
                                  try {
                                    await updateAdminUser(u.id, {
                                      name: editUser.name.trim(),
                                      email: editUser.email.trim(),
                                      ...(isSelf ? {} : { role: editUser.role }),
                                    });
                                    setEditUser(null);
                                    onMessage("User updated cleanly.");
                                    await refreshAuth();
                                    await load();
                                  } catch (e) {
                                    onError(e instanceof Error ? e.message : "Failed to update user");
                                  }
                                }}
                              >
                                Save
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setEditUser(null)}>
                                Cancel
                              </Button>
                            </div>
                          </td>
                        </tr>
                      )}
                      {resetPwUserId === u.id && (
                        <tr className="bg-[var(--background)]/60">
                          <td colSpan={7} className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <span className="text-[11px] text-[var(--muted-foreground)]">
                                Set new password for <span className="font-medium text-[var(--foreground)]">{u.email}</span>:
                              </span>
                              <input
                                type="password"
                                minLength={8}
                                value={newUserPassword}
                                onChange={(e) => setNewUserPassword(e.target.value)}
                                placeholder="Min 8 chars"
                                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs font-mono-num"
                              />
                              <Button size="sm" onClick={() => handleResetPassword(u.id)}>
                                Save Password
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setResetPwUserId(null)}>
                                Cancel
                              </Button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-500" />
              Security &amp; Activity Audit Log
            </CardTitle>
            <CardDescription>
              Recent logins, rate limits, 2FA events, impersonations, exports, and admin actions
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <span>Keep</span>
              <select
                value={retentionDays}
                disabled={savingRetention}
                onChange={async (e) => {
                  const next = Number(e.target.value);
                  setRetentionDays(next);
                  setSavingRetention(true);
                  onError(null);
                  onMessage(null);
                  try {
                    const saved = await updateLogRetention(next);
                    setRetentionDays(saved.retention_days);
                    onMessage(
                      saved.retention_days === 0
                        ? "Audit & sync logs set to keep forever."
                        : `Audit & sync log retention updated to ${saved.retention_days} days.`,
                    );
                    await load();
                  } catch (err) {
                    onError(err instanceof Error ? err.message : "Failed to update retention");
                  } finally {
                    setSavingRetention(false);
                  }
                }}
                className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs text-[var(--foreground)]"
              >
                <option value={30}>30 Days</option>
                <option value={90}>90 Days</option>
                <option value={180}>180 Days</option>
                <option value={365}>1 Year</option>
                <option value={0}>Keep Forever</option>
              </select>
            </label>
            {retentionDays > 0 && (
              <Button
                size="sm"
                variant="outline"
                disabled={pruningLogs}
                onClick={async () => {
                  setPruningLogs(true);
                  onError(null);
                  onMessage(null);
                  try {
                    const res = await pruneLogsNow();
                    onMessage(
                      `Pruned ${res.audit_deleted} audit and ${res.sync_deleted} sync logs older than ${res.retention_days} days.`,
                    );
                    await load();
                  } catch (err) {
                    onError(err instanceof Error ? err.message : "Failed to prune logs");
                  } finally {
                    setPruningLogs(false);
                  }
                }}
              >
                {pruningLogs ? "Pruning..." : "Prune Now"}
              </Button>
            )}
            <select
              value={auditActionFilter}
              onChange={(e) => setAuditActionFilter(e.target.value)}
              className="h-8 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs"
            >
              <option value="">All Events</option>
              <option value="LOGIN_SUCCESS">Login Success</option>
              <option value="LOGIN_FAILED">Login Failed</option>
              <option value="LOGIN_RATE_LIMITED">Rate Limited</option>
              <option value="LOGIN_2FA_SUCCESS">2FA Login</option>
              <option value="IMPERSONATE_START">Impersonate Start</option>
              <option value="USER_CREATED">User Created</option>
              <option value="USER_EXPORT_JSON">Per-User Export</option>
              <option value="ADMIN_BACKUP_JSON">Admin Backup</option>
            </select>
            <Button size="sm" variant="outline" onClick={load}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto max-h-[380px]">
          <table className="w-full text-xs text-left">
            <thead className="sticky top-0 bg-[var(--card)] border-y border-[var(--border)] text-[var(--muted-foreground)]">
              <tr>
                <th className="px-4 py-2 font-medium">When (IST)</th>
                <th className="px-4 py-2 font-medium">Action</th>
                <th className="px-4 py-2 font-medium">Actor</th>
                <th className="px-4 py-2 font-medium">Target</th>
                <th className="px-4 py-2 font-medium">IP</th>
                <th className="px-4 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted-foreground)]">
                    No audit events recorded yet.
                  </td>
                </tr>
              ) : (
                auditLogs.map((log) => {
                  const isWarn =
                    log.action.includes("FAILED") ||
                    log.action.includes("RATE_LIMITED") ||
                    log.action.includes("DISABLED") ||
                    log.action.includes("DELETED");
                  const isHighlight = log.action.includes("IMPERSONATE") || log.action.includes("2FA");
                  return (
                    <tr key={log.id} className="hover:bg-[var(--muted)]/20">
                      <td className="px-4 py-2 font-mono-num whitespace-nowrap text-[var(--muted-foreground)]">
                        {log.created_at
                          ? `${formatDateIN(log.created_at.slice(0, 10))} ${log.created_at.slice(11, 19)}`
                          : "—"}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap">
                        <Badge variant={isWarn ? "rose" : isHighlight ? "amber" : "outline"}>{log.action}</Badge>
                      </td>
                      <td className="px-4 py-2 font-mono-num">{log.actor_email || "—"}</td>
                      <td className="px-4 py-2 font-mono-num">{log.target_email || "—"}</td>
                      <td className="px-4 py-2 font-mono-num text-[var(--muted-foreground)]">{log.ip_address || "—"}</td>
                      <td className="px-4 py-2 text-[var(--muted-foreground)] max-w-md truncate">{log.details || "—"}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
