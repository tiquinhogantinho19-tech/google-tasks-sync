export interface CnHolidayInfo {
  kind: 'rest' | 'work';
  /** Corner badge rendered on the calendar day cell */
  badge: '休' | '班';
  /** Official statutory holiday group name */
  holidayName: string;
  /** Short label displayed on the actual festival date */
  dayLabel?: string;
}

interface HolidayRangeSpec {
  holidayName: string;
  start: string;
  end: string;
  dayLabels?: Record<string, string>;
  workdays?: string[];
}

/**
 * Official State Council statutory holiday & adjusted workday schedules (2025–2027):
 * - 2025: 国办发明电〔2024〕12号
 * - 2026: 国办发明电〔2025〕7号
 * - 2027: 国办发明电〔2026〕10号
 */
const OFFICIAL_SCHEDULES: HolidayRangeSpec[] = [
  // 2025
  { holidayName: '元旦', start: '2025-01-01', end: '2025-01-01', dayLabels: { '2025-01-01': '元旦' } },
  {
    holidayName: '春节',
    start: '2025-01-28',
    end: '2025-02-04',
    dayLabels: { '2025-01-28': '除夕', '2025-01-29': '春节' },
    workdays: ['2025-01-26', '2025-02-08'],
  },
  { holidayName: '清明节', start: '2025-04-04', end: '2025-04-06', dayLabels: { '2025-04-04': '清明' } },
  {
    holidayName: '劳动节',
    start: '2025-05-01',
    end: '2025-05-05',
    dayLabels: { '2025-05-01': '劳动节' },
    workdays: ['2025-04-27'],
  },
  { holidayName: '端午节', start: '2025-05-31', end: '2025-06-02', dayLabels: { '2025-05-31': '端午' } },
  {
    holidayName: '国庆中秋',
    start: '2025-10-01',
    end: '2025-10-08',
    dayLabels: { '2025-10-01': '国庆', '2025-10-06': '中秋' },
    workdays: ['2025-09-28', '2025-10-11'],
  },

  // 2026
  {
    holidayName: '元旦',
    start: '2026-01-01',
    end: '2026-01-03',
    dayLabels: { '2026-01-01': '元旦' },
    workdays: ['2026-01-04'],
  },
  {
    holidayName: '春节',
    start: '2026-02-15',
    end: '2026-02-23',
    dayLabels: { '2026-02-16': '除夕', '2026-02-17': '春节' },
    workdays: ['2026-02-14', '2026-02-28'],
  },
  { holidayName: '清明节', start: '2026-04-04', end: '2026-04-06', dayLabels: { '2026-04-05': '清明' } },
  {
    holidayName: '劳动节',
    start: '2026-05-01',
    end: '2026-05-05',
    dayLabels: { '2026-05-01': '劳动节' },
    workdays: ['2026-05-09'],
  },
  { holidayName: '端午节', start: '2026-06-19', end: '2026-06-21', dayLabels: { '2026-06-19': '端午' } },
  { holidayName: '中秋节', start: '2026-09-25', end: '2026-09-27', dayLabels: { '2026-09-25': '中秋' } },
  {
    holidayName: '国庆节',
    start: '2026-10-01',
    end: '2026-10-07',
    dayLabels: { '2026-10-01': '国庆' },
    workdays: ['2026-09-20', '2026-10-10'],
  },

  // 2027
  { holidayName: '元旦', start: '2027-01-01', end: '2027-01-03', dayLabels: { '2027-01-01': '元旦' } },
  {
    holidayName: '春节',
    start: '2027-02-05',
    end: '2027-02-13',
    dayLabels: { '2027-02-05': '除夕', '2027-02-06': '春节' },
    workdays: ['2027-01-31', '2027-02-14'],
  },
  { holidayName: '清明节', start: '2027-04-03', end: '2027-04-05', dayLabels: { '2027-04-05': '清明' } },
  {
    holidayName: '劳动节',
    start: '2027-05-01',
    end: '2027-05-05',
    dayLabels: { '2027-05-01': '劳动节' },
    workdays: ['2027-05-08'],
  },
  { holidayName: '端午节', start: '2027-06-09', end: '2027-06-09', dayLabels: { '2027-06-09': '端午' } },
  { holidayName: '中秋节', start: '2027-09-15', end: '2027-09-15', dayLabels: { '2027-09-15': '中秋' } },
  {
    holidayName: '国庆节',
    start: '2027-10-01',
    end: '2027-10-07',
    dayLabels: { '2027-10-01': '国庆' },
    workdays: ['2027-09-26', '2027-10-09'],
  },
];

const OFFICIAL_YEARS = new Set([2025, 2026, 2027]);

const FIXED_SOLAR_FALLBACKS: Record<string, { holidayName: string; dayLabel: string }> = {
  '01-01': { holidayName: '元旦', dayLabel: '元旦' },
  '05-01': { holidayName: '劳动节', dayLabel: '劳动节' },
  '10-01': { holidayName: '国庆节', dayLabel: '国庆' },
  '10-02': { holidayName: '国庆节', dayLabel: '' },
  '10-03': { holidayName: '国庆节', dayLabel: '' },
};

function expandYmdRange(startYmd: string, endYmd: string): string[] {
  const [sy, sm, sd] = startYmd.split('-').map(Number);
  const [ey, em, ed] = endYmd.split('-').map(Number);
  const cur = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  const res: string[] = [];
  while (cur.getTime() <= end.getTime()) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, '0');
    const d = String(cur.getDate()).padStart(2, '0');
    res.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
  }
  return res;
}

const HOLIDAY_MAP: ReadonlyMap<string, CnHolidayInfo> = (() => {
  const map = new Map<string, CnHolidayInfo>();
  for (const spec of OFFICIAL_SCHEDULES) {
    for (const ymd of expandYmdRange(spec.start, spec.end)) {
      map.set(ymd, {
        kind: 'rest',
        badge: '休',
        holidayName: spec.holidayName,
        dayLabel: spec.dayLabels?.[ymd],
      });
    }
    for (const workYmd of spec.workdays || []) {
      map.set(workYmd, {
        kind: 'work',
        badge: '班',
        holidayName: spec.holidayName,
      });
    }
  }
  return map;
})();

/**
 * Returns China statutory holiday / adjusted-workday metadata for a YYYY-MM-DD date, or null on regular days.
 */
export function getCnHolidayInfo(ymd: string): CnHolidayInfo | null {
  const exact = HOLIDAY_MAP.get(ymd);
  if (exact) return exact;

  const year = Number(ymd.slice(0, 4));
  if (OFFICIAL_YEARS.has(year) || !Number.isFinite(year)) return null;

  const mmdd = ymd.slice(5, 10);
  const fallback = FIXED_SOLAR_FALLBACKS[mmdd];
  if (!fallback) return null;
  return {
    kind: 'rest',
    badge: '休',
    holidayName: fallback.holidayName,
    dayLabel: fallback.dayLabel || undefined,
  };
}
