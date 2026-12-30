"use client";

import * as React from "react";
import { ChevronDown, ChevronUp, Download, ExternalLink, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchHttpsStatus } from "@/lib/api";

interface HttpsCertCardProps {
  compact?: boolean;
}

export function HttpsCertCard({ compact = false }: HttpsCertCardProps) {
  const [showGuide, setShowGuide] = React.useState(false);
  const [httpsPort, setHttpsPort] = React.useState<number>(8002);
  const [httpsUrl, setHttpsUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    fetchHttpsStatus()
      .then((res) => {
        if (!active) return;
        const port = res.https_port || 8002;
        setHttpsPort(port);
        if (typeof window !== "undefined" && window.location.protocol === "http:") {
          setHttpsUrl(`https://${window.location.hostname}:${port}${window.location.pathname}`);
        }
      })
      .catch(() => {
        if (typeof window !== "undefined" && window.location.protocol === "http:") {
          setHttpsUrl(`https://${window.location.hostname}:8002${window.location.pathname}`);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div
      className={`rounded-xl border border-[var(--border)] bg-[var(--card)]/90 ${
        compact ? "p-3.5" : "p-4"
      } space-y-2.5 text-xs`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
          <div>
            <p className="font-medium text-[var(--foreground)]">HTTPS &amp; PWA Root Certificate</p>
            <p className="text-[11px] text-[var(--muted-foreground)]">
              Install once on mobile or laptop to use KoshX PWA over HTTPS (:{httpsPort})
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/api/system/https/ca-cert" download="koshx-root-ca.crt">
            <Button type="button" size="sm" variant="outline">
              <Download className="h-3.5 w-3.5" />
              Download Root CA (.crt)
            </Button>
          </a>
          {httpsUrl && (
            <a href={httpsUrl}>
              <Button type="button" size="sm">
                <ExternalLink className="h-3.5 w-3.5" />
                Open HTTPS (:{httpsPort})
              </Button>
            </a>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={() => setShowGuide((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] text-emerald-500 hover:text-emerald-400 cursor-pointer"
      >
        {showGuide ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        {showGuide ? "Hide device trust instructions" : "How to trust on iPhone, macOS, Android & Windows"}
      </button>

      {showGuide && (
        <div className="grid gap-2 sm:grid-cols-2 rounded-lg border border-[var(--border)] bg-[var(--background)]/70 p-3 text-[11px] text-[var(--muted-foreground)]">
          <div>
            <p className="font-semibold text-[var(--foreground)]">iPhone / iPad (iOS Safari PWA)</p>
            <p>1. Tap Download Root CA (.crt) &rarr; Allow profile.</p>
            <p>2. Settings &rarr; General &rarr; VPN &amp; Device Management &rarr; Install.</p>
            <p>3. Settings &rarr; General &rarr; About &rarr; Certificate Trust Settings &rarr; Enable.</p>
          </div>
          <div>
            <p className="font-semibold text-[var(--foreground)]">macOS</p>
            <p>1. Open <span className="font-mono-num">koshx-root-ca.crt</span> in Keychain Access.</p>
            <p>2. Double-click KoshX Local Root CA &rarr; Trust &rarr; Always Trust.</p>
          </div>
          <div>
            <p className="font-semibold text-[var(--foreground)]">Android</p>
            <p>Settings &rarr; Security &rarr; Encryption &amp; Credentials &rarr; Install CA certificate.</p>
          </div>
          <div>
            <p className="font-semibold text-[var(--foreground)]">Windows</p>
            <p>Open .crt &rarr; Install Certificate &rarr; Trusted Root Certification Authorities.</p>
          </div>
        </div>
      )}
    </div>
  );
}
