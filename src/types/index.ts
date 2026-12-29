export type RepeatRule = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';

export type SortMode = 'manual' | 'due_date' | 'starred' | 'created_at';

export type SmartViewType = 'today' | 'scheduled' | 'calendar' | 'timetable' | 'starred' | 'all';

export type ActiveView =
  | { kind: 'smart'; id: SmartViewType }
  | { kind: 'list'; id: string };

export interface TaskList {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Subtask {
  id: string;
  taskId: string;
  title: string;
  isCompleted: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskItem {
  id: string;
  listId: string;
  title: string;
  notes: string;
  location?: string; // Optional venue/classroom/exam room
  startDate?: string | null; // Optional YYYY-MM-DD (for time-window tasks/online exams)
  startTime?: string | null; // Optional HH:mm
  dueDate: string | null; // YYYY-MM-DD (local date, timezone-safe)
  dueTime: string | null; // HH:mm
  tags?: string[]; // Optional labels e.g. ['考试', '作业', '限时任务', '课程', ...]
  repeatRule: RepeatRule;
  isStarred: boolean;
  isCompleted: boolean;
  completedAt: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export type WeekParity = 'all' | 'odd' | 'even';

export interface PeriodTime {
  period: number; // 1..12
  start: string;  // HH:mm
  end: string;    // HH:mm
}

export interface TimetableSettings {
  semesterName: string;
  semesterStartDate: string; // YYYY-MM-DD (Monday of Week 1)
  totalWeeks: number;
  periods: PeriodTime[];
}

export interface CourseItem {
  id: string;
  name: string;
  teacher: string;
  location: string;
  dayOfWeek: number; // 1=Mon .. 7=Sun
  startPeriod: number;
  endPeriod: number;
  startTime?: string; // Optional explicit HH:mm overriding period start
  endTime?: string;   // Optional explicit HH:mm overriding period end
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[]; // Optional explicit week numbers e.g. [1,2,4,6]
  color: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppDataSnapshot {
  lists: TaskList[];
  tasks: TaskItem[];
  subtasks: Subtask[];
  courses: CourseItem[];
  timetableSettings: TimetableSettings;
  aiConfig?: AiConfig | null;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  source: 'env' | 'local';
}

export type SyncState =
  | 'local'
  | 'disconnected'
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error';

export interface AuthUserInfo {
  id: string;
  email: string;
}

export interface SnackbarMessage {
  id: string;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface AiConfig {
  providerId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  autoAnalyzeOnOpen: boolean;
  browserNotifyEnabled: boolean;
  /** 可选：启用智谱 GLM-OCR（layout_parsing）高精度文档/图片表格解析 */
  ocrEnabled?: boolean;
  /** 可选：智谱 BigModel API Key；若主服务商已是智谱且此处留空，自动复用 apiKey */
  ocrApiKey?: string;
  /** 可选：自定义 GLM-OCR layout_parsing 接口地址 */
  ocrEndpoint?: string;
  /** 可选：是否将 API 密钥同步至云端账号（默认 true；关闭时密钥仅存本机） */
  syncKeysToCloud?: boolean;
}

export interface AiPlanStep {
  timeLabel: string;
  title: string;
  detail?: string;
  kind: 'course' | 'task' | 'suggestion';
}

export interface AiNextPlan {
  headline: string;
  urgencyNote?: string;
  steps: AiPlanStep[];
  generatedAt: string;
  source: 'ai' | 'local';
}

export interface AiRescheduleCourseAction {
  id: string;
  kind: 'reschedule_course';
  mode: 'single_occurrence' | 'permanent' | 'cancel_occurrence';
  courseId: string;
  courseName: string;
  sourceWeek?: number;
  sourceDate?: string; // YYYY-MM-DD
  sourceDayOfWeek: number;
  sourceStartPeriod: number;
  sourceEndPeriod: number;
  targetWeek?: number;
  targetDate?: string; // YYYY-MM-DD
  targetDayOfWeek?: number;
  targetStartPeriod?: number;
  targetEndPeriod?: number;
  newLocation?: string;
  note?: string;
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiCreateTaskAction {
  id: string;
  kind: 'create_task';
  isExam: boolean;
  title: string;
  notes: string;
  startDate?: string | null; // Optional YYYY-MM-DD for open-window exams/tasks
  startTime?: string | null; // Optional HH:mm
  dueDate: string | null; // YYYY-MM-DD
  dueTime: string | null; // HH:mm
  endTime?: string | null; // HH:mm
  location?: string;
  tags?: string[];
  repeatRule: RepeatRule;
  isStarred: boolean;
  listNameHint?: string;
  subtasks?: string[];
  addReviewDaysBefore?: number;
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiBatchExamItem {
  id: string;
  courseName: string;
  weekNumber: number | null;
  dayOfWeek: number | null;
  startDate?: string | null; // Optional YYYY-MM-DD for open-window online exams
  examDate: string | null; // YYYY-MM-DD (deadline date for window exams)
  startTime: string | null;
  endTime: string | null;
  location: string;
  targetClass: string;
  notes: string;
  sourceSheet?: string;
  selected: boolean;
}

export interface AiBatchExamsAction {
  id: string;
  kind: 'batch_import_exams';
  label: string;
  exams: AiBatchExamItem[];
  addReviewDaysBefore: number;
  starExams: boolean;
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiBatchCourseItem {
  id: string;
  name: string;
  teacher: string;
  location: string;
  dayOfWeek: number;
  startPeriod: number;
  endPeriod: number;
  startTime?: string;
  endTime?: string;
  startWeek: number;
  endWeek: number;
  weekType: WeekParity;
  weeks?: number[];
  category: 'theory' | 'lab' | 'design' | 'other';
  notes: string;
  duplicateHint?: string;
  sourceSheet?: string;
  selected: boolean;
}

export interface AiBatchCoursesAction {
  id: string;
  kind: 'batch_import_courses';
  label: string;
  courses: AiBatchCourseItem[];
  detectedPeriods?: PeriodTime[];
  replaceAll: boolean;
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiUpdateTaskAction {
  id: string;
  kind: 'update_task';
  taskId: string;
  originalTitle: string;
  patch: {
    title?: string;
    notes?: string;
    location?: string;
    startDate?: string | null;
    startTime?: string | null;
    dueDate?: string | null;
    dueTime?: string | null;
    tags?: string[];
    repeatRule?: RepeatRule;
    isStarred?: boolean;
    isCompleted?: boolean;
    listId?: string;
    listNameHint?: string;
  };
  addSubtasks?: string[];
  toggleSubtasks?: Array<{ subtaskId: string; title: string; isCompleted: boolean }>;
  deleteSubtaskIds?: string[];
  summaryLines: string[];
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiDeleteTaskAction {
  id: string;
  kind: 'delete_task';
  taskId: string;
  taskTitle: string;
  detailHint?: string;
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiUpdateCourseAction {
  id: string;
  kind: 'update_course';
  courseId: string;
  originalName: string;
  patch: {
    name?: string;
    teacher?: string;
    location?: string;
    dayOfWeek?: number;
    startPeriod?: number;
    endPeriod?: number;
    startTime?: string;
    endTime?: string;
    startWeek?: number;
    endWeek?: number;
    weekType?: WeekParity;
    weeks?: number[];
    color?: string;
    notes?: string;
  };
  summaryLines: string[];
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiDeleteCourseAction {
  id: string;
  kind: 'delete_course';
  courseId: string;
  courseName: string;
  mode: 'delete_all' | 'remove_weeks';
  removeWeeks?: number[];
  detailHint?: string;
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiManageListAction {
  id: string;
  kind: 'manage_list';
  operation: 'create' | 'update' | 'delete';
  listId?: string;
  originalName?: string;
  name?: string;
  color?: string;
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiUpdateTimetableSettingsAction {
  id: string;
  kind: 'update_timetable_settings';
  semesterName?: string;
  semesterStartDate?: string;
  currentWeekNumber?: number;
  totalWeeks?: number;
  periods?: PeriodTime[];
  summaryLines: string[];
  status: 'pending' | 'executed' | 'dismissed';
}

export interface AiUpdateAppPreferenceAction {
  id: string;
  kind: 'update_app_preference';
  theme?: 'light' | 'dark';
  mobileDockMode?: 'split' | 'google-fab' | 'unified';
  appIcon?: 'porcelain' | 'sapphire' | 'midnight' | 'acrylic';
  uiSoundEnabled?: boolean;
  summaryLines: string[];
  status: 'pending' | 'executed' | 'dismissed';
}

export type AiAssistantAction =
  | AiRescheduleCourseAction
  | AiCreateTaskAction
  | AiUpdateTaskAction
  | AiDeleteTaskAction
  | AiUpdateCourseAction
  | AiDeleteCourseAction
  | AiManageListAction
  | AiUpdateTimetableSettingsAction
  | AiUpdateAppPreferenceAction
  | AiBatchExamsAction
  | AiBatchCoursesAction;

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  images?: string[];
  createdAt: string;
  source?: 'ai' | 'local' | 'error';
  actions?: AiAssistantAction[];
}

export const LIST_COLORS = [
  { name: '谷歌蓝', value: '#1A73E8' },
  { name: '鼠尾草绿', value: '#188038' },
  { name: '琥珀橙', value: '#E37400' },
  { name: '葡萄紫', value: '#8430CE' },
  { name: '珊瑚红', value: '#D93025' },
  { name: '孔雀青', value: '#007B83' },
  { name: '石墨灰', value: '#5F6368' },
] as const;

export const COURSE_COLORS = [
  '#1A73E8',
  '#007B83',
  '#188038',
  '#E37400',
  '#8430CE',
  '#D93025',
  '#3F51B5',
  '#0B8043',
] as const;

export const REPEAT_LABELS: Record<RepeatRule, string> = {
  none: '不重复',
  daily: '每天',
  weekdays: '每个工作日',
  weekly: '每周',
  monthly: '每月',
};

export const WEEKDAY_NAMES_MON = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;
