"use client";

import * as React from "react";

interface ThemeContextValue {
  theme: "dark" | "light";
  toggleTheme: () => void;
  privacyMode: boolean;
  togglePrivacyMode: () => void;
}

const ThemeContext = React.createContext<ThemeContextValue>({
  theme: "dark",
  toggleTheme: () => {},
  privacyMode: false,
  togglePrivacyMode: () => {},
});

export function AppThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = React.useState<"dark" | "light">("dark");
  const [privacyMode, setPrivacyMode] = React.useState(false);

  React.useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem("koshx_theme");
    } catch {
      saved = null;
    }
    const initial = saved === "light" ? "light" : "dark";
    setTheme(initial);
    document.documentElement.classList.toggle("dark", initial === "dark");
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", initial === "dark" ? "#0b1120" : "#f8fafc");
  }, []);

  const toggleTheme = React.useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      document.documentElement.classList.toggle("dark", next === "dark");
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "dark" ? "#0b1120" : "#f8fafc");
      try {
        window.localStorage.setItem("koshx_theme", next);
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);

  const togglePrivacyMode = React.useCallback(() => {
    setPrivacyMode((prev) => !prev);
  }, []);

  return (
    <ThemeContext.Provider
      value={{ theme, toggleTheme, privacyMode, togglePrivacyMode }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useAppTheme() {
  return React.useContext(ThemeContext);
}
