import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFoundPage() {
  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-xl border border-[var(--border)] bg-[var(--card)] p-6 space-y-4 text-center">
        <div className="text-3xl font-bold font-mono-num text-emerald-500">404</div>
        <h1 className="text-base font-semibold">Page Not Found</h1>
        <p className="text-xs text-[var(--muted-foreground)]">
          The page you requested does not exist or has been moved.
        </p>
        <Link href="/">
          <Button size="sm">Back to Dashboard</Button>
        </Link>
      </div>
    </div>
  );
}
