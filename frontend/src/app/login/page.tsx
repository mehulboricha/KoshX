"use client";

import * as React from "react";
import { KeyRound, Lock, Mail, Smartphone } from "lucide-react";
import { useAuth } from "@/components/auth-context";
import { HttpsCertCard } from "@/components/https-cert-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loginWithPassword, setupFirstAdmin, verifyLogin2fa } from "@/lib/api";

export default function LoginPage() {
  const { authLoading, authenticated, setupRequired, refreshAuth } = useAuth();
  const [email, setEmail] = React.useState("");
  const [name, setName] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [challengeToken, setChallengeToken] = React.useState<string | null>(null);
  const [otpCode, setOtpCode] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handlePrimarySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (setupRequired) {
        await setupFirstAdmin({ email: email.trim(), name: name.trim(), password });
        await refreshAuth();
        window.location.href = "/";
        return;
      }

      const res = await loginWithPassword({ email: email.trim(), password });
      if (res.requires_2fa && res.challenge_token) {
        setChallengeToken(res.challenge_token);
        setOtpCode("");
      } else if (res.authenticated) {
        await refreshAuth();
        window.location.href = "/";
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  };

  const handle2faSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeToken) return;
    setBusy(true);
    setError(null);
    try {
      await verifyLogin2fa({ challenge_token: challengeToken, code: otpCode.trim() });
      await refreshAuth();
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid authenticator code");
    } finally {
      setBusy(false);
    }
  };

  if (authLoading || authenticated) {
    return (
      <div className="min-h-screen bg-[var(--background)] flex items-center justify-center p-4 pt-[calc(1rem+var(--pwa-top-inset))] pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
          <img src="/logo.png" alt="KoshX" className="h-5 w-5 object-contain animate-pulse" />
          Loading KoshX session...
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex items-center justify-center p-4 pt-[calc(1rem+var(--pwa-top-inset))] pb-[calc(1rem+env(safe-area-inset-bottom))]">
      <Card className="w-full max-w-md border-[var(--border)] bg-[var(--card)] shadow-xl">
        <CardHeader className="space-y-2 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-1">
              <img src="/logo.png" alt="KoshX" className="h-7 w-7 object-contain" />
            </div>
            <div>
              <CardTitle className="text-base">
                {setupRequired
                  ? "Initialize KoshX Admin"
                  : challengeToken
                    ? "Two-Factor Verification"
                    : "Sign in to KoshX"}
              </CardTitle>
              <CardDescription className="text-xs">
                {setupRequired
                  ? "Create the primary administrator account for your self-hosted instance"
                  : challengeToken
                    ? "Enter the 6-digit code from Google Authenticator (or a single-use backup code)"
                    : "Self-hosted Indian Family Wealth & Tax OS"}
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {error && (
            <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {error}
            </div>
          )}

          {!challengeToken ? (
            <form onSubmit={handlePrimarySubmit} className="space-y-4">
              {setupRequired && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--muted-foreground)]">Full Name</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Sharma"
                    className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm outline-none focus:border-emerald-500"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--muted-foreground)] flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5" />
                  Username or Email
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  autoComplete={setupRequired ? "username" : "username"}
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={setupRequired ? "founder or name@example.com" : "username, email, or demo"}
                  className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm outline-none focus:border-emerald-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--muted-foreground)] flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5" />
                  Password
                </label>
                <input
                  type="password"
                  required
                  minLength={setupRequired ? 8 : 1}
                  autoComplete={setupRequired ? "new-password" : "current-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm font-mono-num outline-none focus:border-emerald-500"
                />
              </div>

              <Button type="submit" className="w-full h-10" disabled={busy}>
                <KeyRound className="h-4 w-4" />
                {busy
                  ? "Verifying..."
                  : setupRequired
                    ? "Create Admin Account"
                    : "Sign In"}
              </Button>

              {!setupRequired && (
                <div className="pt-2 border-t border-[var(--border)]/60 flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                  <span>
                    Want to explore first? Demo login: <code className="font-mono-num text-[var(--foreground)]">demo</code> / <code className="font-mono-num text-[var(--foreground)]">demo</code>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEmail("demo");
                      setPassword("demo");
                      setError(null);
                    }}
                    className="shrink-0 font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
                  >
                    Fill Demo
                  </button>
                </div>
              )}
            </form>
          ) : (
            <form onSubmit={handle2faSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--muted-foreground)] flex items-center gap-1.5">
                  <Smartphone className="h-3.5 w-3.5 text-emerald-500" />
                  6-Digit Authenticator or Backup Code
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  autoComplete="one-time-code"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456 or XXXX-XXXX"
                  className="h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-center text-base tracking-widest font-mono-num outline-none focus:border-emerald-500"
                />
              </div>

              <Button type="submit" className="w-full h-10" disabled={busy}>
                {busy ? "Checking Code..." : "Verify & Sign In"}
              </Button>

              <button
                type="button"
                onClick={() => {
                  setChallengeToken(null);
                  setOtpCode("");
                  setError(null);
                }}
                className="w-full text-center text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
              >
                Use a different account
              </button>
            </form>
          )}
        </CardContent>
      </Card>
      <div className="w-full max-w-md">
        <HttpsCertCard compact />
      </div>
    </div>
  );
}
