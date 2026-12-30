"use client";

import * as React from "react";
import { Download, ExternalLink, Lock, RefreshCw, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchHttpsStatus,
  generateHttpsCert,
  updateHttpsSettings,
  type HttpsStatusResponse,
} from "@/lib/api";
import { formatDateIN } from "@/lib/format";

interface HttpsTabProps {
  onMessage: (msg: string | null) => void;
  onError: (err: string | null) => void;
}

export function HttpsTab({ onMessage, onError }: HttpsTabProps) {
  const [status, setStatus] = React.useState<HttpsStatusResponse | null>(null);
  const [urlsInput, setUrlsInput] = React.useState("");
  const [generating, setGenerating] = React.useState(false);
  const [savingToggle, setSavingToggle] = React.useState(false);
  const [httpsPort, setHttpsPort] = React.useState<number>(8002);
  const [httpsUrl, setHttpsUrl] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const res = await fetchHttpsStatus();
      setStatus(res);
      const port = res.https_port || 8002;
      setHttpsPort(port);
      if (typeof window !== "undefined" && window.location.protocol === "http:") {
        setHttpsUrl(`https://${window.location.hostname}:${port}/manage?tab=https`);
      }
      if (typeof res.urls_input === "string") {
        setUrlsInput(res.urls_input);
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to load HTTPS status");
    }
  }, [onError]);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    onMessage(null);
    onError(null);
    try {
      const res = await generateHttpsCert(urlsInput);
      setStatus(res);
      onMessage(`Server certificate generated (${res.sans.length} SANs) and hot-reloaded on port 8002.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to generate certificate");
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleHttpsOnly = async () => {
    if (!status) return;
    const next = !status.https_only;
    if (
      next &&
      !window.confirm(
        "Enable HTTPS-Only Mode? All HTTP (:8001) traffic will redirect to HTTPS (:8002). Make sure you have installed the Root CA certificate on your device first.",
      )
    ) {
      return;
    }
    setSavingToggle(true);
    onMessage(null);
    onError(null);
    try {
      const res = await updateHttpsSettings(next);
      setStatus(res);
      onMessage(
        res.https_only
          ? "HTTPS-Only mode enabled. HTTP (:8001) now redirects to HTTPS (:8002)."
          : "HTTPS-Only mode disabled. Both HTTP (:8001) and HTTPS (:8002) are active.",
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to update HTTPS-Only setting");
    } finally {
      setSavingToggle(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              Local HTTPS &amp; PWA Certificate Authority
            </CardTitle>
            <CardDescription>
              Generate an 825-day TLS certificate signed by your private KoshX Local Root CA for HTTPS (:8002) and end-to-end backend TLS (:8003)
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a href="/api/system/https/ca-cert" download="koshx-root-ca.crt">
              <Button size="sm" variant="outline">
                <Download className="h-3.5 w-3.5" />
                Download Root CA (.crt)
              </Button>
            </a>
            {httpsUrl && (
              <a href={httpsUrl}>
                <Button size="sm" variant="outline">
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open HTTPS (:{httpsPort})
                </Button>
              </a>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <form onSubmit={handleGenerate} className="space-y-2.5">
            <label className="block space-y-1">
              <span className="font-medium">Allowed URLs, Hostnames &amp; IPs (comma-separated)</span>
              <input
                type="text"
                value={urlsInput}
                onChange={(e) => setUrlsInput(e.target.value)}
                placeholder="e.g. koshx.local, 192.168.1.50, pi.tailnet.ts.net"
                className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono-num"
              />
              <p className="text-[11px] text-[var(--muted-foreground)]">
                <code>localhost</code>, <code>127.0.0.1</code>, <code>::1</code>, and <code>backend</code> are always included automatically. Re-generating keeps the same Root CA so trusted devices never need to re-install it.
              </p>
            </label>
            <Button type="submit" size="sm" disabled={generating}>
              <RefreshCw className={`h-3.5 w-3.5 ${generating ? "animate-spin" : ""}`} />
              {generating ? "Generating..." : "Generate / Update Certificate"}
            </Button>
          </form>

          {status && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <Badge variant={status.configured ? "emerald" : "rose"}>
                  {status.configured ? "TLS Ready (:8002 & :8003)" : "Not Generated"}
                </Badge>
                {status.leaf_expires_at && (
                  <span className="text-[var(--muted-foreground)]">
                    Server Cert Expires:{" "}
                    <strong className="font-mono-num text-[var(--foreground)]">
                      {formatDateIN(status.leaf_expires_at.slice(0, 10))}
                    </strong>
                  </span>
                )}
                {status.ca_expires_at && (
                  <span className="text-[var(--muted-foreground)]">
                    Root CA Expires:{" "}
                    <strong className="font-mono-num text-[var(--foreground)]">
                      {formatDateIN(status.ca_expires_at.slice(0, 10))}
                    </strong>
                  </span>
                )}
              </div>

              {status.ca_fingerprint_sha256 && (
                <p className="text-[11px] text-[var(--muted-foreground)] break-all">
                  Root CA SHA-256:{" "}
                  <span className="font-mono-num text-[var(--foreground)] select-all">
                    {status.ca_fingerprint_sha256}
                  </span>
                </p>
              )}

              {status.sans.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--muted-foreground)] mr-1">Active SANs:</span>
                  {status.sans.map((san) => (
                    <Badge key={san} variant="outline" className="font-mono-num">
                      {san}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-emerald-500" />
              HTTPS-Only Mode
            </span>
            <Badge variant={status?.https_only ? "emerald" : "outline"}>
              {status?.https_only ? "HTTPS Only" : "HTTP + HTTPS"}
            </Badge>
          </CardTitle>
          <CardDescription>
            Automatically redirect all HTTP (:8001) browser traffic to HTTPS (:8002) and enable HSTS. Root CA download remains reachable on :8001 for onboarding new devices.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <p className="text-[var(--muted-foreground)]">
            Install and trust <span className="font-mono-num text-[var(--foreground)]">koshx-root-ca.crt</span> on your phone and laptop before enabling.
          </p>
          <Button
            size="sm"
            variant={status?.https_only ? "outline" : "default"}
            disabled={savingToggle || !status?.configured}
            onClick={handleToggleHttpsOnly}
          >
            {savingToggle
              ? "Updating..."
              : status?.https_only
                ? "Disable HTTPS-Only"
                : "Enable HTTPS-Only"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
