"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

export default function LegacyFixedIncomeRedirect() {
  const router = useRouter();
  React.useEffect(() => {
    router.replace("/fixed-deposits");
  }, [router]);
  return null;
}
