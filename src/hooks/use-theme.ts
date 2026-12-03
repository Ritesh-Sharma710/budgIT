import { useEffect } from "react";
import { useSettings } from "@/state/hooks";

/**
 * Applies the persisted theme to <html>. "system" follows the OS setting live,
 * so a user who switches their laptop to dark mode sees the app follow.
 */
export function useThemeEffect(): void {
  const { theme } = useSettings();

  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");

    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);

      // Theme changes can happen while a page is hidden or throttled, which can
      // leave CSS colour transitions stuck between the old and new palette.
      // Disable transitions for the swap so the final palette is applied at
      // once; this also avoids a mixed-contrast frame during startup.
      root.classList.add("no-theme-transition");
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
      // Commit the new palette while transitions are disabled, then re-enable
      // them. This works even when the page is in a background tab where
      // requestAnimationFrame may be throttled.
      void root.offsetWidth;
      root.classList.remove("no-theme-transition");
    };

    apply();
    if (theme === "system") {
      media.addEventListener("change", apply);
      return () => media.removeEventListener("change", apply);
    }
    return undefined;
  }, [theme]);
}
