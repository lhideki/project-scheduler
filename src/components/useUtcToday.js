import { useEffect, useState } from "react";
import { toISO } from "../lib/calendar.js";

// Schedule dates and the CLI use UTC. Refresh once per day, and recheck
// when a suspended tab or a page restored from the back/forward cache returns.
export function useUtcToday() {
  const [today, setToday] = useState(() => toISO(new Date()));
  useEffect(() => {
    let timer;
    function refresh() {
      clearTimeout(timer);
      const now = new Date();
      setToday(toISO(now));
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      timer = setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return today;
}
