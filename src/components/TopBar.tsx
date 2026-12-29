import { useEffect, useRef } from 'react';
import { Menu, Search, X } from 'lucide-react';
import type { AuthUserInfo, SyncState } from '../types';
import { getAppIconUrl, type AppIconId } from '../utils/appIcon';
import { formatCloudAccountDisplay } from '../utils/supabaseConfig';
import type { AiStarOrigin } from './AiTransitionOverlay';
import { GeminiStarIcon } from './GeminiStarIcon';

interface TopBarProps {
  appIcon: AppIconId;
  sidebarExpanded: boolean;
  onToggleSidebar: () => void;
  searchQuery: string;
  mobileSearchOpen: boolean;
  onMobileSearchChange: (open: boolean) => void;
  onSearchChange: (q: string) => void;
  syncState: SyncState;
  user: AuthUserInfo | null;
  aiConfigured: boolean;
  onOpenAi: (origin?: AiStarOrigin) => void;
  onOpenSyncModal: () => void;
}

export function TopBar({
  appIcon,
  onToggleSidebar,
  sidebarExpanded,
  searchQuery,
  mobileSearchOpen,
  onMobileSearchChange,
  onSearchChange,
  syncState,
  user,
  aiConfigured,
  onOpenAi,
  onOpenSyncModal,
}: TopBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[role="dialog"], .sidebar.mobile-open, .g-menu')) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      onMobileSearchChange(true);
      setTimeout(() => inputRef.current?.focus(), 0);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onMobileSearchChange]);

  const status = {
    synced: '已同步',
    syncing: '正在同步',
    connecting: '正在连接',
    offline: '离线',
    error: '同步异常',
    disconnected: '登录同步',
    local: '仅本机',
  }[syncState];

  const displayAccount = formatCloudAccountDisplay(user?.email);
  const avatarChar = displayAccount ? displayAccount.charAt(0).toUpperCase() : '我';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn sidebar-toggle-btn"
          onClick={onToggleSidebar}
          aria-label="切换导航栏"
          aria-controls="workspace-sidebar"
          aria-expanded={sidebarExpanded}
          title="导航栏"
        >
          <Menu size={20} />
        </button>
        <div className="brand-group">
          <span className="brand-logo brand-logo-3d" aria-hidden="true">
            <img src={getAppIconUrl(appIcon)} alt="" className="brand-logo-img" />
          </span>
          <span className="brand-title">日程清单</span>
        </div>
      </div>

      <div className={`topbar-search-wrap ${mobileSearchOpen ? 'mobile-open' : ''}`}>
        <Search size={18} className="search-icon" />
        <input
          ref={inputRef}
          type="text"
          className="topbar-search"
          aria-label="搜索任务"
          placeholder="搜索任务"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.stopPropagation();
              onSearchChange('');
              onMobileSearchChange(false);
              inputRef.current?.blur();
            }
          }}
        />
        {searchQuery || mobileSearchOpen ? (
          <button
            type="button"
            className="search-clear-btn"
            aria-label="清除搜索"
            onClick={() => {
              onSearchChange('');
              onMobileSearchChange(false);
            }}
          >
            <X size={16} />
          </button>
        ) : (
          <span className="search-kbd" aria-hidden="true">
            /
          </span>
        )}
      </div>

      <div className="topbar-right">
        <button
          type="button"
          className="icon-btn mobile-search-btn"
          aria-label="搜索"
          onClick={() => {
            onMobileSearchChange(true);
            setTimeout(() => inputRef.current?.focus(), 20);
          }}
        >
          <Search size={19} />
        </button>

        <button
          type="button"
          className={`sync-pill ai-trigger-pill ${aiConfigured ? 'ai-on' : ''}`}
          onClick={(e) => {
            const starEl = e.currentTarget.querySelector('[data-ai-star-anchor="desktop"]') as HTMLElement | null;
            const rect = (starEl || e.currentTarget).getBoundingClientRect();
            onOpenAi({
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
              size: 16,
            });
          }}
          title="AI 助手"
          aria-label="打开 AI 助手"
        >
          <span
            data-ai-star-anchor="desktop"
            style={{ display: 'inline-grid', placeItems: 'center' }}
          >
            <GeminiStarIcon size={18} variant="gemini" />
          </span>
          <span className="sync-pill-text">AI 助手</span>
        </button>

        <button
          type="button"
          className="avatar-btn"
          onClick={onOpenSyncModal}
          aria-label="账号与云端同步设置"
          title={`账号与设置 · ${status}`}
          aria-description={status}
        >
          {avatarChar}
          {syncState !== 'local' && syncState !== 'disconnected' && (
            <span className={`account-status ${syncState}`} aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
}
