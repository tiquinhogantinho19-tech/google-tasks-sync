import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Calendar,
  Check,
  ChevronDown,
  CloudUpload,
  Database,
  Copy,
  Download,
  ExternalLink,
  LogOut,
  Palette,
  RefreshCw,
  Moon,
  Volume2,
  Upload,
  X,
} from 'lucide-react';
import type { AuthUserInfo, SupabaseConfig, SyncState } from '../types';
import { buildShareableSetupUrl } from '../services/supabase';
import { hasMigratableLocalData } from '../services/localStore';
import { checkLatestAppRelease, type AppUpdateCheckResult } from '../utils/appUpdate';
import { formatCloudAccountDisplay, validateSupabaseConfig } from '../utils/supabaseConfig';
import type { MobileDockMode } from '../utils/dockMode';
import type { AppIconId } from '../utils/appIcon';
import { APP_VERSION } from '../utils/version';
import { AppIconPicker } from './AppIconPicker';
import { DockModePicker } from './DockModePicker';

interface SyncModalProps {
  open: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  uiSoundEnabled: boolean;
  onToggleUiSound: () => void;
  reminderEnabled: boolean;
  onToggleReminder: () => void;
  onClose: () => void;
  supabaseConfig: SupabaseConfig | null;
  user: AuthUserInfo | null;
  syncState: SyncState;
  syncError: string | null;
  lastSyncedAt: Date | null;
  pendingOfflineCount?: number;
  onSaveConfig: (url: string, anonKey: string) => void;
  onResetConfig: () => void;
  onSignIn: (email: string, password: string) => Promise<string | null>;
  onSignUp: (email: string, password: string) => Promise<{ error: string | null; needsConfirm: boolean }>;
  onSignOut: () => Promise<void>;
  onManualSync: () => Promise<void>;
  onMigrateLocal: () => Promise<string | null>;
  onExportJson: () => void;
  onExportIcs: () => void;
  onImportJson: (file: File) => Promise<string | null>;
  mobileDockMode: MobileDockMode;
  onChangeMobileDockMode: (mode: MobileDockMode) => void;
  appIcon: AppIconId;
  onChangeAppIcon: (id: AppIconId) => void;
}

export function SyncModal({
  open,
  theme,
  onToggleTheme,
  uiSoundEnabled,
  onToggleUiSound,
  reminderEnabled,
  onToggleReminder,
  onClose,
  supabaseConfig,
  user,
  syncState,
  syncError,
  lastSyncedAt,
  pendingOfflineCount = 0,
  onSaveConfig,
  onResetConfig,
  onSignIn,
  onSignUp,
  onSignOut,
  onManualSync,
  onMigrateLocal,
  onExportJson,
  onExportIcs,
  onImportJson,
  mobileDockMode,
  onChangeMobileDockMode,
  appIcon,
  onChangeAppIcon,
}: SyncModalProps) {
  const [urlInput, setUrlInput] = useState(supabaseConfig?.url || '');
  const [keyInput, setKeyInput] = useState(supabaseConfig?.anonKey || '');
  const [authTab, setAuthTab] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateCheckResult | null>(null);
  const [migrating, setMigrating] = useState(false);
  const [configError, setConfigError] = useState<{ field: 'url' | 'key'; error: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setKeyInput('');
      setConfigError(null);
      setFeedback(null);
      setUpdateInfo(null);
    } else {
      setUrlInput(supabaseConfig?.url || '');
      setKeyInput(supabaseConfig?.anonKey || '');
    }
  }, [open, supabaseConfig?.url, supabaseConfig?.anonKey]);

  if (!open) return null;

  const handleSaveConfig = () => {
    const result = validateSupabaseConfig(urlInput, keyInput);
    setFeedback(null);
    if (!result.ok) {
      setConfigError(result);
      return;
    }
    setConfigError(null);
    try {
      onSaveConfig(result.url, result.anonKey);
      setFeedback({ type: 'success', text: '已连接，请登录或注册。' });
    } catch {
      setFeedback({ type: 'error', text: '未能保存云端配置，请重试。' });
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || password.length < 6) {
      setFeedback({ type: 'error', text: '请输入账号 ID 和至少 6 位密码' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      if (authTab === 'login') {
        const err = await onSignIn(email.trim(), password);
        if (err) setFeedback({ type: 'error', text: err });
        else {
          setPassword('');
          setFeedback({ type: 'success', text: '已登录' });
        }
      } else {
        const { error, needsConfirm } = await onSignUp(email.trim(), password);
        if (error) {
          setFeedback({ type: 'error', text: error });
        } else if (needsConfirm) {
          setFeedback({
            type: 'success',
            text: '已发送验证邮件，激活后登录。',
          });
        } else {
          setPassword('');
          setFeedback({ type: 'success', text: '已注册并登录' });
        }
      }
    } catch {
      setFeedback({ type: 'error', text: '无法连接云端，请检查网络。' });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyShareLink = async () => {
    if (!supabaseConfig) return;
    try {
      const shareUrl = buildShareableSetupUrl(supabaseConfig.url, supabaseConfig.anonKey);
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2400);
    } catch {
      setFeedback({ type: 'error', text: '未能复制配置链接，请检查剪贴板权限或稍后重试。' });
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setFeedback(null);
    try {
      const info = await checkLatestAppRelease(APP_VERSION);
      setUpdateInfo(info);
      if (!info.hasUpdate) {
        setFeedback({ type: 'success', text: `当前 v${info.currentVersion} 已是最新版本` });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '检查更新失败',
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="sync-settings-title" onClick={onClose}>
      <div className="modal-card sync-settings" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="sync-settings-title" className="modal-title">账号与设置</h3>
          <button
            type="button"
            className="version-tag-pill version-check-btn"
            onClick={() => void handleCheckUpdate()}
            disabled={checkingUpdate}
            title="点击检查是否有新版本"
          >
            {checkingUpdate ? '检查中…' : `v${APP_VERSION}`}
          </button>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {updateInfo?.hasUpdate && (
            <div className="info-banner success update-banner" role="status">
              <span>发现新版本 v{updateInfo.latestVersion}</span>
              <a
                href={updateInfo.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="update-banner-link"
              >
                前往下载 <ExternalLink size={12} />
              </a>
            </div>
          )}
          {feedback && (
            <div className={`info-banner ${feedback.type}`} role={feedback.type === 'error' ? 'alert' : 'status'}>{feedback.text}</div>
          )}

          {syncError && !feedback && (
            <div className="info-banner error">同步提示：{syncError}</div>
          )}

          {/* Signed in Cloud Panel */}
          {supabaseConfig && user ? (
            <>
              <div className="account-summary">
                <strong>{formatCloudAccountDisplay(user.email)}</strong>
                <span>
                  {syncState === 'synced'
                    ? '已同步'
                    : syncState === 'offline'
                      ? '离线'
                      : syncState === 'error'
                        ? '同步异常'
                        : '同步中'}
                  {pendingOfflineCount > 0 && ` · 待同步 ${pendingOfflineCount} 项`}
                  {pendingOfflineCount === 0 && lastSyncedAt && ` · ${lastSyncedAt.toLocaleTimeString('zh-CN')}`}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn-tonal"
                  onClick={async () => {
                    setBusy(true);
                    await onManualSync();
                    setBusy(false);
                  }}
                  disabled={busy}
                >
                  <RefreshCw size={14} className={busy ? 'spin' : ''} />
                  同步
                </button>

                {supabaseConfig.source === 'local' && (
                  <button type="button" className="btn-tonal" onClick={handleCopyShareLink}>
                    {copiedLink ? <Check size={14} /> : <Copy size={14} />}
                    {copiedLink ? '已复制' : '复制配置'}
                  </button>
                )}

                <button
                  type="button"
                  className="btn-text btn-danger-text"
                  style={{ marginLeft: 'auto' }}
                  onClick={async () => {
                    await onSignOut();
                    setFeedback(null);
                  }}
                >
                  <LogOut size={14} />
                  退出
                </button>
              </div>
            </>
          ) : null}

          {/* Configured Supabase, not signed in yet */}
          {supabaseConfig && !user ? (
            <form onSubmit={handleAuthSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="tabs-bar">
                <button
                  type="button"
                  className={`tab-btn ${authTab === 'login' ? 'active' : ''}`}
                  onClick={() => setAuthTab('login')}
                  disabled={busy}
                >
                  登录
                </button>
                <button
                  type="button"
                  className={`tab-btn ${authTab === 'signup' ? 'active' : ''}`}
                  onClick={() => setAuthTab('signup')}
                  disabled={busy}
                >
                  注册
                </button>
              </div>

              <label className="detail-field" htmlFor="sync-account">
                <span className="detail-label">账号 ID</span>
                <input
                  id="sync-account"
                  name="username"
                  type="text"
                  className="field-control"
                  placeholder="ID / UID 或邮箱"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </label>
              <label className="detail-field" htmlFor="sync-password">
                <span className="detail-label">密码</span>
                <input
                  id="sync-password"
                  name="password"
                  type="password"
                  autoComplete={authTab === 'login' ? 'current-password' : 'new-password'}
                  className="field-control"
                  placeholder="至少 6 位"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={6}
                  required
                />
              </label>

              <div className="sync-form-actions">
                {supabaseConfig.source === 'local' ? (
                  <button
                    type="button"
                    className="btn-text"
                    onClick={() => {
                      onResetConfig();
                      setFeedback(null);
                    }}
                  >
                    断开云端
                  </button>
                ) : (
                  <span />
                )}
                <button type="submit" className="btn-primary" disabled={busy}>
                  {busy ? '处理中…' : authTab === 'login' ? '登录' : '注册'}
                </button>
              </div>
            </form>
          ) : null}

          {/* A missing packaged service is distinct from account sign-in. */}
          {!supabaseConfig ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <details className="sync-advanced">
                <summary>云端同步配置</summary>
                <div className="sync-config-fields">
                  <div className="detail-field">
                    <label className="detail-label" htmlFor="sb-url">
                      项目地址
                    </label>
                    <input
                      id="sb-url"
                      type="url"
                      name="supabase-project-url"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-describedby={configError ? 'sync-config-error' : undefined}
                      aria-invalid={configError?.field === 'url'}
                      className="field-control"
                      placeholder="https://xxxx.supabase.co"
                      value={urlInput}
                      onChange={(e) => { setUrlInput(e.target.value); setConfigError(null); }}
                    />
                  </div>

                  <div className="detail-field">
                    <label className="detail-label" htmlFor="sb-key">
                      公开密钥
                    </label>
                    <input
                      id="sb-key"
                      type="text"
                      name="supabase-public-key"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-describedby={configError ? 'sync-config-error' : undefined}
                      aria-invalid={configError?.field === 'key'}
                      className="field-control"
                      placeholder="Publishable / anon key"
                      value={keyInput}
                      onChange={(e) => { setKeyInput(e.target.value); setConfigError(null); }}
                    />
                  </div>

                  {configError && <div className="info-banner error" id="sync-config-error" role="alert">{configError.error}</div>}
                  <div className="sync-form-actions">
                    <button type="button" className="btn-primary" onClick={handleSaveConfig}>
                      保存
                    </button>
                  </div>
                </div>
              </details>
            </div>
          ) : null}

          <div className="preferences">
            <button type="button" className="preference-row" role="switch" aria-checked={theme === 'dark'} onClick={onToggleTheme}>
              <Moon size={17} />深色模式<span className="setting-switch" />
            </button>
            <button type="button" className="preference-row" role="switch" aria-checked={uiSoundEnabled} onClick={onToggleUiSound}>
              <Volume2 size={17} />交互音效<span className="setting-switch" />
            </button>
            <button
              type="button"
              className="preference-row"
              role="switch"
              aria-checked={reminderEnabled}
              onClick={() => {
                if (
                  !reminderEnabled &&
                  typeof Notification !== 'undefined' &&
                  Notification.permission === 'default'
                ) {
                  Notification.requestPermission().catch(() => {});
                }
                onToggleReminder();
              }}
            >
              <Bell size={17} />课前与考试提醒<span className="setting-switch" />
            </button>
          </div>

          <details className="settings-section">
            <summary><Palette size={17} />外观与导航<ChevronDown size={16} /></summary>
            <div className="settings-fields">
              <span className="detail-label">应用图标</span>
              <AppIconPicker value={appIcon} onChange={onChangeAppIcon} />
              <span className="detail-label">手机底栏</span>
              <DockModePicker value={mobileDockMode} onChange={onChangeMobileDockMode} />
            </div>
          </details>
          <details className="settings-section">
            <summary><Database size={17} />备份与恢复<ChevronDown size={16} /></summary>
            <div className="backup-actions">
              <button type="button" className="chip-btn" style={{ height: 34 }} onClick={onExportJson}>
                <Download size={14} />
                导出备份
              </button>
              <button type="button" className="chip-btn" style={{ height: 34 }} onClick={onExportIcs}>
                <Calendar size={14} />
                导出日历 (.ics)
              </button>
              <button
                type="button"
                className="chip-btn"
                style={{ height: 34 }}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                导入备份
              </button>
              {supabaseConfig && user && hasMigratableLocalData() && (
                <button
                  type="button"
                  className="chip-btn"
                  style={{ height: 34 }}
                  disabled={migrating}
                  onClick={async () => {
                    setMigrating(true);
                    setFeedback(null);
                    const err = await onMigrateLocal();
                    setMigrating(false);
                    if (err) setFeedback({ type: 'error', text: err });
                    else setFeedback({ type: 'success', text: '本机数据已合并到云端。' });
                  }}
                >
                  <CloudUpload size={14} />
                  {migrating ? '合并中…' : '合并本机数据'}
                </button>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  const err = await onImportJson(file);
                  if (err) setFeedback({ type: 'error', text: err });
                  else setFeedback({ type: 'success', text: '备份已导入。' });
                }}
              />
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
