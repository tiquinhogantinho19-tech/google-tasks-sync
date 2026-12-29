import { useEffect, useState } from 'react';

/**
 * Fires only on real minute boundaries (and when returning to the tab) so countdown
 * components stay live without forcing a full App-tree re-render every 30 seconds.
 */
export function useMinuteTick(enabled = true): number {
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 60_000));

  useEffect(() => {
    if (!enabled) return;
    let timerId: number | undefined;

    const scheduleNext = () => {
      const now = Date.now();
      const nextMinute = Math.floor(now / 60_000);
      setTick((prev) => (prev === nextMinute ? prev : nextMinute));
      const msUntilNextMinute = 60_000 - (now % 60_000) + 50;
      timerId = window.setTimeout(scheduleNext, msUntilNextMinute);
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        window.clearTimeout(timerId);
        scheduleNext();
      }
    };

    scheduleNext();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);

  return tick;
}
