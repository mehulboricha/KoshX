"use client";

import * as React from "react";

interface ThemeContextValue {
  theme: "dark" | "light";
  toggleTheme: () => void;
  privacyMode: boolean;
  togglePrivacyMode: () => void;
  setPrivacyMode: (val: boolean) => void;
  alwaysBlur: boolean;
  setAlwaysBlur: (val: boolean) => void;
}

const ThemeContext = React.createContext<ThemeContextValue>({
  theme: "dark",
  toggleTheme: () => {},
  privacyMode: false,
  togglePrivacyMode: () => {},
  setPrivacyMode: () => {},
  alwaysBlur: false,
  setAlwaysBlur: () => {},
});

export function AppThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = React.useState<"dark" | "light">("dark");
  const [privacyMode, setPrivacyMode] = React.useState(false);
  const [alwaysBlur, setAlwaysBlurState] = React.useState(false);

  React.useEffect(() => {
    let saved: string | null = null;
    let savedBlur = false;
    try {
      saved = window.localStorage.getItem("koshx_theme");
      savedBlur = window.localStorage.getItem("koshx_always_blur") === "1";
    } catch {
      saved = null;
    }
    const initial = saved === "light" ? "light" : "dark";
    setTheme(initial);
    setAlwaysBlurState(savedBlur);
    if (savedBlur) setPrivacyMode(true);
    document.documentElement.classList.toggle("dark", initial === "dark");
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", initial === "dark" ? "#090b10" : "#f8fafc");
  }, []);

  const toggleTheme = React.useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      document.documentElement.classList.toggle("dark", next === "dark");
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "dark" ? "#090b10" : "#f8fafc");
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

  const setAlwaysBlur = React.useCallback((val: boolean) => {
    setAlwaysBlurState(val);
    setPrivacyMode(val);
    try {
      window.localStorage.setItem("koshx_always_blur", val ? "1" : "0");
    } catch {
      // ignore storage restrictions
    }
  }, []);

  return (
    <ThemeContext.Provider
      value={{ theme, toggleTheme, privacyMode, togglePrivacyMode, setPrivacyMode, alwaysBlur, setAlwaysBlur }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useAppTheme() {
  return React.useContext(ThemeContext);
}
