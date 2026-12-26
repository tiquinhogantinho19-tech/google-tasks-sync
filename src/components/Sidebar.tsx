import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Calendar,
  CheckSquare,
  ChevronDown,
  FileSpreadsheet,
  Globe,
  GraduationCap,
  ListPlus,
  Pencil,
  Plus,
  QrCode,
  Star,
  Sun,
  Upload,
} from 'lucide-react';
import type { ActiveView, SmartViewType, TaskList } from '../types';
import type { ImportTimetableMode } from './ImportTimetableModal';

interface SidebarProps {
  collapsed: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  lists: TaskList[];
  counts: {
    today: number;
    scheduled: number;
    starred: number;
    all: number;
    todayCourses: number;
    byList: Record<string, number>;
  };
  onQuickCreate: () => void;
  onImportTimetable: (mode?: ImportTimetableMode) => void;
  onOpenSmartQuery: () => void;
  onImportExams: () => void;
  onOpenNewList: () => void;
  onEditList: (list: TaskList) => void;
}

type NavDef = {
  id: SmartViewType;
  label: string;
  icon: typeof Sun;
  countKey?: 'today' | 'scheduled' | 'starred' | 'all' | 'todayCourses';
};

// Group 1: Daily schedule & core views (Google Workspace style)
const PRIMARY_VIEWS: NavDef[] = [
  { id: 'today', label: '今天', icon: Sun, countKey: 'today' },
  { id: 'calendar', label: '日历', icon: Calendar },
  { id: 'timetable', label: '课表', icon: BookOpen, countKey: 'todayCourses' },
];

// Group 2: Task filters (keep minimal & high-value; Scheduled is covered by Today + 7-day preview + Calendar)
const TASK_VIEWS: NavDef[] = [
  { id: 'starred', label: '已加星标', icon: Star, countKey: 'starred' },
  { id: 'all', label: '全部任务', icon: CheckSquare, countKey: 'all' },
];

export function Sidebar({
  collapsed,
  mobileOpen,
  onCloseMobile,
  activeView,
  onSelectView,
  lists,
  counts,
  onQuickCreate,
  onImportTimetable,
  onOpenSmartQuery,
  onImportExams,
  onOpenNewList,
  onEditList,
}: SidebarProps) {
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const createWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!createMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (createWrapRef.current && !createWrapRef.current.contains(e.target as Node)) {
        setCreateMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCreateMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [createMenuOpen]);

  const handlePick = (view: ActiveView) => {
    onSelectView(view);
    onCloseMobile();
  };

  const runCreateAction = (fn: () => void) => {
    setCreateMenuOpen(false);
    onCloseMobile();
    fn();
  };

  const renderNavItem = (item: NavDef) => {
    const Icon = item.icon;
    const isActive = activeView.kind === 'smart' && activeView.id === item.id;
    const badge = item.countKey ? counts[item.countKey] : 0;
    return (
      <button
        key={item.id}
        type="button"
        className={`nav-item ${isActive ? 'active' : ''}`}
        onClick={() => handlePick({ kind: 'smart', id: item.id })}
      >
        <span className="nav-item-left">
          <Icon size={18} strokeWidth={isActive ? 2.1 : 1.85} />
          <span className="nav-item-label">{item.label}</span>
        </span>
        {badge > 0 && (
          <span
            className="nav-badge"
            title={item.id === 'timetable' ? '今日剩余未上完课程数' : undefined}
          >
            {badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="mobile-drawer-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="主导航"
      >
        <div className="sidebar-mobile-header">
          <span className="sidebar-mobile-title">任务与列表</span>
        </div>

        {/* Unified Google Calendar-style "+ 创建 ▾" Entry (desktop only; mobile uses bottom FAB & page actions) */}
        <div className="compose-wrap sidebar-desktop-only" ref={createWrapRef}>
          <button
            type="button"
            className={`compose-btn ${createMenuOpen ? 'open' : ''}`}
            onClick={() => setCreateMenuOpen((o) => !o)}
            aria-expanded={createMenuOpen}
            aria-haspopup="menu"
          >
            <Plus size={20} strokeWidth={2.4} className="compose-plus" />
            <span>创建</span>
            <ChevronDown size={15} className="compose-caret" />
          </button>

          {createMenuOpen && (
            <div className="g-menu compose-menu" role="menu">
              <button
                type="button"
                className="g-menu-item"
                role="menuitem"
                onClick={() => runCreateAction(onQuickCreate)}
              >
                <ListPlus size={16} />
                <span className="g-menu-text">任务 / 限时考试</span>
                <span className="g-menu-hint">N</span>
              </button>
              <div className="g-menu-divider" />
              <button
                type="button"
                className="g-menu-item"
                role="menuitem"
                onClick={() => runCreateAction(() => onImportTimetable('file'))}
              >
                <Upload size={16} />
                <span className="g-menu-text">导入个人课表</span>
              </button>
              <button
                type="button"
                className="g-menu-item"
                role="menuitem"
                onClick={() => runCreateAction(() => onImportTimetable('portal'))}
              >
                <Globe size={16} />
                <span className="g-menu-text">教务登录导课</span>
              </button>
              <button
                type="button"
                className="g-menu-item"
                role="menuitem"
                onClick={() => runCreateAction(() => onImportTimetable('qr'))}
              >
                <QrCode size={16} />
                <span className="g-menu-text">二维码导入课表</span>
              </button>
              <button
                type="button"
                className="g-menu-item"
                role="menuitem"
                onClick={() => runCreateAction(onOpenSmartQuery)}
              >
                <FileSpreadsheet size={16} />
                <span className="g-menu-text">查学院课表总表</span>
              </button>
              <button
                type="button"
                className="g-menu-item"
                role="menuitem"
                onClick={() => runCreateAction(onImportExams)}
              >
                <GraduationCap size={16} />
                <span className="g-menu-text">导入考试安排</span>
              </button>
            </div>
          )}
        </div>

        <nav className="nav-section sidebar-desktop-only" aria-label="核心视图">
          {PRIMARY_VIEWS.map(renderNavItem)}
        </nav>

        <div className="nav-divider sidebar-desktop-only" />

        <nav className="nav-section" aria-label="任务筛选">
          {TASK_VIEWS.map(renderNavItem)}
        </nav>

        <div className="nav-divider" />

        <div className="nav-section-header">
          <span>列表</span>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={onOpenNewList}
            title="新建列表"
            aria-label="新建列表"
          >
            <Plus size={16} />
          </button>
        </div>

        <nav className="nav-section" aria-label="我的列表">
          {lists.map((list) => {
            const isActive = activeView.kind === 'list' && activeView.id === list.id;
            const count = counts.byList[list.id] || 0;
            return (
              <div key={list.id} className="list-item-row">
                <button
                  type="button"
                  className={`nav-item ${isActive ? 'active' : ''}`}
                  onClick={() => handlePick({ kind: 'list', id: list.id })}
                >
                  <span className="nav-item-left">
                    <span className="list-dot" style={{ background: list.color }} />
                    <span className="nav-item-label">{list.name}</span>
                  </span>
                  {count > 0 && <span className="nav-badge">{count}</span>}
                </button>
                <button
                  type="button"
                  className="list-edit-trigger"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditList(list);
                  }}
                  title="编辑列表"
                  aria-label={`编辑列表 ${list.name}`}
                >
                  <Pencil size={13} />
                </button>
              </div>
            );
          })}
        </nav>
      </aside>
    </>
  );
}
