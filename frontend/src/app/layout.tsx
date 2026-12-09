import type { Metadata, Viewport } from "next";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "./globals.css";
import { AuthProvider } from "@/components/auth-context";
import { FilterProvider } from "@/components/filter-context";
import { AppThemeProvider } from "@/components/theme-provider";

export const metadata: Metadata = {
  title: "KoshX — Indian Family Wealth & Tax OS",
  description:
    "Self-hosted, privacy-first Indian family wealth, investment & income tax operating system",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.svg",
  },
};

export const viewport: Viewport = {
  themeColor: "#090b10",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen antialiased">
        <AppThemeProvider>
          <AuthProvider>
            <FilterProvider>{children}</FilterProvider>
          </AuthProvider>
        </AppThemeProvider>
      </body>
    </html>
  );
}
