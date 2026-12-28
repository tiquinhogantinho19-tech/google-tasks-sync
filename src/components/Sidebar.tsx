import { BookOpen, Calendar, CheckSquare, Pencil, Plus, Star, Sun, X } from 'lucide-react';
import type { ActiveView, SmartViewType, TaskList } from '../types';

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
  onOpenNewList: () => void;
  onEditList: (list: TaskList) => void;
}

type NavDef = {
  id: SmartViewType;
  label: string;
  icon: typeof Sun;
  countKey?: 'today' | 'scheduled' | 'starred' | 'all' | 'todayCourses';
};

const PRIMARY_VIEWS: NavDef[] = [
  { id: 'today', label: '今天', icon: Sun, countKey: 'today' },
  { id: 'timetable', label: '课表', icon: BookOpen, countKey: 'todayCourses' },
  { id: 'calendar', label: '日历', icon: Calendar },
];

const TASK_VIEWS: NavDef[] = [
  { id: 'all', label: '全部任务', icon: CheckSquare, countKey: 'all' },
  { id: 'starred', label: '星标任务', icon: Star, countKey: 'starred' },
];

export function Sidebar({
  collapsed,
  mobileOpen,
  onCloseMobile,
  activeView,
  onSelectView,
  lists,
  counts,
  onOpenNewList,
  onEditList,
}: SidebarProps) {
  const handlePick = (view: ActiveView) => {
    onSelectView(view);
    onCloseMobile();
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
        aria-current={isActive ? 'page' : undefined}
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
        id="workspace-sidebar"
        aria-label="主导航"
      >
        <div className="sidebar-mobile-header">
          <span className="sidebar-mobile-title">任务与列表</span>
          <button className="icon-btn" type="button" onClick={onCloseMobile} aria-label="关闭导航栏">
            <X size={19} />
          </button>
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
          <span>我的列表</span>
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
                  aria-current={isActive ? 'page' : undefined}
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
