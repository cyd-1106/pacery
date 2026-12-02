import { useEffect, useState } from "react";
import { localDay } from "./calendar";

function readCalendar() {
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return { day: localDay(new Date(), timeZone), timeZone };
}

export function useLocalCalendar() {
  const [calendar, setCalendar] = useState(readCalendar);
  useEffect(() => {
    function refresh() {
      const current = readCalendar();
      setCalendar((previous) => previous.day === current.day && previous.timeZone === current.timeZone ? previous : current);
    }
    const timer = window.setInterval(refresh, 5_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return calendar;
}
