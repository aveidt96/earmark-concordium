"use client";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import { THEME_KEY, type ThemePreference } from "../lib/theme";

const LOCKED_THEME: ThemePreference = "norway";

const ThemeContext = createContext<{
  preference: ThemePreference;
  setPreference: (value: ThemePreference) => void;
}>({ preference: LOCKED_THEME, setPreference: () => {} });

export function useTheme() {
  return useContext(ThemeContext);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    document.documentElement.dataset.theme = LOCKED_THEME;
    try {
      if (localStorage.getItem(THEME_KEY) !== LOCKED_THEME) {
        localStorage.setItem(THEME_KEY, LOCKED_THEME);
      }
    } catch {
      /* Appearance also works without persistent storage. */
    }
  }, []);

  const setPreference = () => {
    document.documentElement.dataset.theme = LOCKED_THEME;
  };

  return (
    <ThemeContext.Provider value={{ preference: LOCKED_THEME, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function ThemeSelector() {
  return (
    <span
      className="theme-selector"
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        minHeight: "38px",
        padding: "8px 12px",
        borderRadius: "12px",
        background: "#fff",
        border: "1px solid #e4e6e0",
        fontSize: "13.5px",
        fontWeight: 500,
        color: "#11161c",
      }}
    >
      Norway
    </span>
  );
}
