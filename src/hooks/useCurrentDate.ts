import { useEffect, useState } from 'react';
import { getTodayYMD } from '../utils/date';

/**
 * Tracks the local calendar date (YYYY-MM-DD) with zero periodic polling:
 * fires once right after local midnight and re-checks when returning to the foreground.
 */
export function useCurrentDate(): string {
  const [today, setToday] = useState<string>(() => getTodayYMD());

  useEffect(() => {
    let timer: number | undefined;

    const syncDate = () => {
      const current = getTodayYMD();
      setToday((prev) => (prev === current ? prev : current));
    };

    const scheduleMidnight = () => {
      const now = new Date();
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        0,
        500,
      );
      const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
      timer = window.setTimeout(() => {
        syncDate();
        scheduleMidnight();
      }, delay);
    };

    scheduleMidnight();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncDate();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', syncDate);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', syncDate);
    };
  }, []);

  return today;
}
