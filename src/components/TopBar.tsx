import { useEffect, useRef, useState } from 'react';
import {
  Cloud,
  CloudOff,
  Menu,
  Moon,
  RefreshCw,
  Search,
  Sun,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { AuthUserInfo, SyncState } from '../types';
import { getAppIconUrl, type AppIconId } from '../utils/appIcon';
import type { AiStarOrigin } from './AiTransitionOverlay';
import { GeminiStarIcon } from './GeminiStarIcon';

interface TopBarProps {
  theme: 'light' | 'dark';
  appIcon: AppIconId;
  onToggleTheme: () => void;
  uiSoundEnabled: boolean;
  onToggleUiSound: () => void;
  onToggleSidebar: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  syncState: SyncState;
  user: AuthUserInfo | null;
  aiConfigured: boolean;
  onOpenAi: (origin?: AiStarOrigin) => void;
  onOpenSyncModal: () => void;
  onManualSync: () => void;
}

export function TopBar({
  theme,
  appIcon,
  onToggleTheme,
  uiSoundEnabled,
  onToggleUiSound,
  onToggleSidebar,
  searchQuery,
  onSearchChange,
  syncState,
  user,
  aiConfigured,
  onOpenAi,
  onOpenSyncModal,
  onManualSync,
}: TopBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      setMobileSearchOpen(true);
      setTimeout(() => inputRef.current?.focus(), 0);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  const syncMeta = (() => {
    switch (syncState) {
      case 'synced':
        return { label: '云端已同步', cls: 'synced', icon: <Cloud size={14} /> };
      case 'syncing':
      case 'connecting':
        return { label: '同步中...', cls: 'syncing', icon: <RefreshCw size={14} className="spin" /> };
      case 'offline':
        return { label: '离线缓存', cls: '', icon: <CloudOff size={14} /> };
      case 'error':
        return { label: '同步异常', cls: 'error', icon: <CloudOff size={14} /> };
      case 'disconnected':
        return { label: '登录同步', cls: '', icon: <Cloud size={14} /> };
      default:
        return { label: '本地模式', cls: '', icon: <Cloud size={14} /> };
    }
  })();

  const avatarChar = user?.email ? user.email.charAt(0).toUpperCase() : '我';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn sidebar-toggle-btn"
          onClick={onToggleSidebar}
          aria-label="切换导航栏"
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
          placeholder="搜索任务、备注或子任务..."
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onSearchChange('');
              setMobileSearchOpen(false);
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
              setMobileSearchOpen(false);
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
            setMobileSearchOpen(true);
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
          title="打开 AI 助手（对话调课、传文件导入考试或课表）"
          aria-label="打开 AI 助手"
        >
          <span
            data-ai-star-anchor="desktop"
            style={{ display: 'inline-grid', placeItems: 'center' }}
          >
            <GeminiStarIcon size={15} variant="gemini" />
          </span>
          <span className="sync-pill-text">AI</span>
        </button>

        <button
          type="button"
          className={`icon-btn sound-toggle-btn ${uiSoundEnabled ? 'sound-on' : 'sound-off'}`}
          onClick={onToggleUiSound}
          title={uiSoundEnabled ? '交互音效已开启 · 点击静音' : '交互音效已静音 · 点击开启'}
          aria-label={uiSoundEnabled ? '静音交互音效' : '开启交互音效'}
        >
          {uiSoundEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>

        <button
          type="button"
          className={`icon-btn sync-icon-btn ${syncMeta.cls}`}
          onClick={syncState === 'synced' ? onManualSync : onOpenSyncModal}
          title={
            syncState === 'synced'
              ? `${syncMeta.label} · 点击立即刷新`
              : `${syncMeta.label} · 点击管理云端同步`
          }
          aria-label={syncMeta.label}
        >
          {syncMeta.icon}
          <span className="sync-status-dot" />
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          aria-label="切换深色或浅色主题"
          title={theme === 'light' ? '深色外观' : '浅色外观'}
        >
          {theme === 'light' ? <Moon size={19} /> : <Sun size={19} />}
        </button>

        <button
          type="button"
          className="avatar-btn"
          onClick={onOpenSyncModal}
          aria-label="账号与云端同步设置"
          title={user ? `${user.email} · 点击管理同步` : '账号与同步设置'}
        >
          {avatarChar}
        </button>
      </div>
    </header>
  );
}
