import { WEEKDAY_NAMES_MON, type CourseItem } from '../types';
import { formatCourseWeeksLabel } from './timetable';

export interface DuplicateCourseGroup {
  groupId: string;
  dayOfWeek: number;
  periodLabel: string;
  kind: 'same_course' | 'slot_conflict';
  overlapWeeks: number[];
  courses: CourseItem[];
}

export interface DedupeDecision {
  groupId: string;
  keepIds: string[];
  removeIds: string[];
  reason: string;
  source: 'ai' | 'local';
}

export function normalizeCourseNameForDedupe(name: string): string {
  return name
    .replace(/[*★☆]+/g, '')
    .replace(/[-－—]\d{3,4}$/, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
    .toLowerCase()
    .trim();
}

export function getCourseWeeksSet(course: CourseItem): Set<number> {
  const set = new Set<number>();
  if (course.weeks && course.weeks.length > 0) {
    for (const w of course.weeks) {
      if (w >= 1 && w <= 30) set.add(w);
    }
    return set;
  }
  const s = Math.max(1, course.startWeek || 1);
  const e = Math.max(s, Math.min(30, course.endWeek || s));
  for (let w = s; w <= e; w++) {
    if (course.weekType === 'odd' && w % 2 === 0) continue;
    if (course.weekType === 'even' && w % 2 === 1) continue;
    set.add(w);
  }
  return set;
}

export function coursesOverlapInTime(a: CourseItem, b: CourseItem): boolean {
  if (a.dayOfWeek !== b.dayOfWeek) return false;
  if (a.startPeriod > b.endPeriod || b.startPeriod > a.endPeriod) return false;
  const wa = getCourseWeeksSet(a);
  const wb = getCourseWeeksSet(b);
  for (const w of wa) {
    if (wb.has(w)) return true;
  }
  return false;
}

export function areNamesLikelySameCourse(aName: string, bName: string): boolean {
  const na = normalizeCourseNameForDedupe(aName);
  const nb = normalizeCourseNameForDedupe(bName);
  if (!na || !nb) return false;
  if (na === nb) return true;
  // Avoid merging "数据结构" and "数据结构课程设计" as exact same course if one is 课程设计
  const aDesign = /课程设计|课设|综合实训/.test(aName);
  const bDesign = /课程设计|课设|综合实训/.test(bName);
  if (aDesign !== bDesign) return false;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) {
    return true;
  }
  return false;
}

export function getCourseOverlapWeeksInGroup(
  course: CourseItem,
  groupCourses: CourseItem[],
): number[] {
  const myWeeks = getCourseWeeksSet(course);
  const overlap = new Set<number>();
  for (const other of groupCourses) {
    if (other.id === course.id) continue;
    if (course.dayOfWeek !== other.dayOfWeek) continue;
    if (course.startPeriod > other.endPeriod || other.startPeriod > course.endPeriod) continue;
    const otherWeeks = getCourseWeeksSet(other);
    for (const w of myWeeks) {
      if (otherWeeks.has(w)) overlap.add(w);
    }
  }
  return Array.from(overlap).sort((a, b) => a - b);
}

/**
 * 扫描当前课表，找出所有「同星期 + 节次重叠 + 周次重叠」的重复/撞车组
 */
export function detectDuplicateCourseGroups(courses: CourseItem[]): DuplicateCourseGroup[] {
  if (courses.length < 2) return [];

  const n = courses.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (coursesOverlapInTime(courses[i], courses[j])) {
        union(i, j);
      }
    }
  }

  const buckets = new Map<number, CourseItem[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = buckets.get(root);
    if (list) list.push(courses[i]);
    else buckets.set(root, [courses[i]]);
  }

  const groups: DuplicateCourseGroup[] = [];
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort(
      (a, b) =>
        a.startPeriod - b.startPeriod ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
    const minP = Math.min(...sorted.map((c) => c.startPeriod));
    const maxP = Math.max(...sorted.map((c) => c.endPeriod));
    const periodLabel = minP === maxP ? `第${minP}节` : `第${minP}-${maxP}节`;

    // Check if at least one pair in the group is the same/similar course name
    let hasSameNamePair = false;
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        if (areNamesLikelySameCourse(sorted[i].name, sorted[j].name)) {
          hasSameNamePair = true;
          break;
        }
      }
      if (hasSameNamePair) break;
    }

    const groupOverlapSet = new Set<number>();
    for (const c of sorted) {
      for (const w of getCourseOverlapWeeksInGroup(c, sorted)) {
        groupOverlapSet.add(w);
      }
    }

    groups.push({
      groupId: `dup-${sorted[0].dayOfWeek}-${minP}-${maxP}-${sorted[0].id.slice(0, 6)}`,
      dayOfWeek: sorted[0].dayOfWeek,
      periodLabel,
      kind: hasSameNamePair ? 'same_course' : 'slot_conflict',
      overlapWeeks: Array.from(groupOverlapSet).sort((a, b) => a - b),
      courses: sorted,
    });
  }

  groups.sort(
    (a, b) =>
      (a.kind === 'same_course' ? 0 : 1) - (b.kind === 'same_course' ? 0 : 1) ||
      a.dayOfWeek - b.dayOfWeek ||
      a.courses[0].startPeriod - b.courses[0].startPeriod,
  );

  return groups;
}

/**
 * 判断一条候选导入课程是否与现有课表发生同名同周次同时段重复
 */
export function findExistingDuplicateCourse(
  candidate: {
    name: string;
    dayOfWeek: number;
    startPeriod: number;
    endPeriod: number;
    startWeek: number;
    endWeek: number;
    weekType: CourseItem['weekType'];
    weeks?: number[];
  },
  existingCourses: CourseItem[],
): CourseItem | null {
  const probe: CourseItem = {
    id: 'probe',
    name: candidate.name,
    teacher: '',
    location: '',
    dayOfWeek: candidate.dayOfWeek,
    startPeriod: candidate.startPeriod,
    endPeriod: candidate.endPeriod,
    startWeek: candidate.startWeek,
    endWeek: candidate.endWeek,
    weekType: candidate.weekType,
    weeks: candidate.weeks,
    color: '',
    notes: '',
    createdAt: '',
    updatedAt: '',
  };

  for (const existing of existingCourses) {
    if (
      areNamesLikelySameCourse(existing.name, candidate.name) &&
      existing.dayOfWeek === candidate.dayOfWeek &&
      existing.startPeriod === candidate.startPeriod &&
      existing.endPeriod === candidate.endPeriod &&
      coursesOverlapInTime(existing, probe)
    ) {
      return existing;
    }
  }
  return null;
}

/**
 * 给同名重复组内的每条课打分：
 * - 个人教务课表早先导入的权威理论课（无「来源:sheet1_2」且有教室）优先于后追加的学院旧总表；
 * - 信息更完整（有具体实验室/教室、有老师）优先于缺信息条目；
 * - 完全相同的只留最早一条。
 */
function scoreCourseForKeep(course: CourseItem, allInGroup: CourseItem[]): number {
  let score = 0;
  const loc = course.location.trim();
  const notes = course.notes.trim();
  const isFromCollegeWideSheet = /来源[:：]\s*sheet|教学班\d{3,4}|讲课\s*·\s*必修/.test(notes);
  const isSpecificLab = /实验室|机房|天工楼|寒武楼|图书馆/.test(loc);

  if (loc) score += 20;
  if (course.teacher.trim()) score += 10;
  if (isSpecificLab) score += 12;

  // Prefer authoritative personal timetable over older appended wide academic table
  if (!isFromCollegeWideSheet) {
    score += 18;
  }

  // Tie-breaker: slightly prefer earlier imported item (original personal schedule)
  const oldestTime = Math.min(...allInGroup.map((c) => Date.parse(c.createdAt) || 0));
  const myTime = Date.parse(course.createdAt) || 0;
  if (myTime <= oldestTime + 2000) {
    score += 6;
  }

  return score;
}

/**
 * 本地智能默认去重决策（无 API Key 兜底 & 初始推荐）
 */
export function buildLocalDedupeDecisions(groups: DuplicateCourseGroup[]): DedupeDecision[] {
  return groups.map((g) => {
    if (g.kind === 'slot_conflict') {
      return {
        groupId: g.groupId,
        keepIds: g.courses.map((c) => c.id),
        removeIds: [],
        reason: '该时段存在不同课程名在同周次重叠，本地规则默认全部保留；可点「AI 智能判断」或手动勾选要删除的旧条目。',
        source: 'local',
      };
    }

    // Partition same-name clusters inside the group (in case 3+ courses overlap)
    const keepIds: string[] = [];
    const removeIds: string[] = [];
    const visited = new Set<string>();

    for (const c of g.courses) {
      if (visited.has(c.id)) continue;
      const cluster = g.courses.filter(
        (other) => !visited.has(other.id) && areNamesLikelySameCourse(c.name, other.name),
      );
      cluster.forEach((x) => visited.add(x.id));

      if (cluster.length === 1) {
        keepIds.push(cluster[0].id);
        continue;
      }

      const ranked = [...cluster].sort(
        (a, b) => scoreCourseForKeep(b, cluster) - scoreCourseForKeep(a, cluster),
      );
      keepIds.push(ranked[0].id);
      for (let i = 1; i < ranked.length; i++) {
        removeIds.push(ranked[i].id);
      }
    }

    const keptCourse = g.courses.find((c) => keepIds.includes(c.id));
    const removedCourse = g.courses.find((c) => removeIds.includes(c.id));
    let reason = '检测到同名同时段重复课程，建议保留信息更完整/更权威的一条。';
    if (keptCourse && removedCourse) {
      if (keptCourse.location && removedCourse.location && keptCourse.location !== removedCourse.location) {
        reason = `同一时段重复导入了《${keptCourse.name}》（教室分别为「${keptCourse.location}」与「${removedCourse.location}」），默认优先保留原有个人课表/更准确的「${keptCourse.location}」。`;
      } else {
        reason = `《${keptCourse.name}》在同一时段与周次完全重复，建议保留 1 条并删除多余副本。`;
      }
    }

    return {
      groupId: g.groupId,
      keepIds,
      removeIds,
      reason,
      source: 'local',
    };
  });
}

export function formatDuplicateGroupsForAi(groups: DuplicateCourseGroup[]): string {
  const lines: string[] = [];
  groups.forEach((g, idx) => {
    const wd = WEEKDAY_NAMES_MON[(g.dayOfWeek - 1) % 7];
    lines.push(
      `=== 冲突组 #${idx + 1} (groupId="${g.groupId}", ${wd} ${g.periodLabel}, 类型=${g.kind === 'same_course' ? '同名重复' : '同时段冲突'}) ===`,
    );
    g.courses.forEach((c) => {
      lines.push(
        `  - id="${c.id}" | 课名="《${c.name}》" | 教室="${c.location || '未填'}" | 教师="${c.teacher || '未填'}" | 节次=第${c.startPeriod}-${c.endPeriod}节 | 周次=${formatCourseWeeksLabel(c)} | 备注="${c.notes || '无'}" | 导入时间=${c.createdAt}`,
      );
    });
  });
  return lines.join('\n');
}
