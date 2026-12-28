import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Database,
  Copy,
  Download,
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
import { validateSupabaseConfig } from '../utils/supabaseConfig';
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
  onClose: () => void;
  supabaseConfig: SupabaseConfig | null;
  user: AuthUserInfo | null;
  syncState: SyncState;
  syncError: string | null;
  lastSyncedAt: Date | null;
  onSaveConfig: (url: string, anonKey: string) => void;
  onResetConfig: () => void;
  onSignIn: (email: string, password: string) => Promise<string | null>;
  onSignUp: (email: string, password: string) => Promise<{ error: string | null; needsConfirm: boolean }>;
  onSignOut: () => Promise<void>;
  onManualSync: () => Promise<void>;
  onMigrateLocal: () => Promise<string | null>;
  onExportJson: () => void;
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
  onClose,
  supabaseConfig,
  user,
  syncState,
  syncError,
  lastSyncedAt,
  onSaveConfig,
  onResetConfig,
  onSignIn,
  onSignUp,
  onSignOut,
  onManualSync,
  onExportJson,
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
  const [configError, setConfigError] = useState<{ field: 'url' | 'key'; error: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setKeyInput('');
      setConfigError(null);
      setFeedback(null);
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
      setFeedback({ type: 'success', text: '已连接，使用邮箱登录或注册。' });
    } catch {
      setFeedback({ type: 'error', text: '未能保存云端配置，请检查设备是否允许本地存储后重试。' });
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || password.length < 6) {
      setFeedback({ type: 'error', text: '请输入有效邮箱和至少 6 位密码' });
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
          setFeedback({ type: 'success', text: '已登录，同步已开启。' });
        }
      } else {
        const { error, needsConfirm } = await onSignUp(email.trim(), password);
        if (error) {
          setFeedback({ type: 'error', text: error });
        } else if (needsConfirm) {
          setFeedback({
            type: 'success',
            text: '请先查收验证邮件，激活后登录。',
          });
        } else {
          setPassword('');
          setFeedback({ type: 'success', text: '已注册并登录。' });
        }
      }
    } catch {
      setFeedback({ type: 'error', text: '暂时无法连接云端，请检查网络后重试。' });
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

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="sync-settings-title" onClick={onClose}>
      <div className="modal-card sync-settings" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="sync-settings-title" className="modal-title">账号与设置</h3>
          <span className="version-tag-pill">v{APP_VERSION}</span>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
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
                <strong>{user.email}</strong>
                <span>{syncState === 'synced' ? '已同步' : syncState === 'offline' ? '离线' : syncState === 'error' ? '同步异常' : '同步中'}
                  {lastSyncedAt && ` · ${lastSyncedAt.toLocaleTimeString('zh-CN')}`}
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
                  立即刷新
                </button>

                {supabaseConfig.source === 'local' && (
                  <button type="button" className="btn-tonal" onClick={handleCopyShareLink}>
                    {copiedLink ? <Check size={14} /> : <Copy size={14} />}
                    {copiedLink ? '已复制' : '复制配置链接'}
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
                  退出登录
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

              <label className="detail-field" htmlFor="sync-email">
                <span className="detail-label">邮箱</span>
                <input
                  id="sync-email"
                  name="email"
                  type="email"
                  className="field-control"
                  placeholder="邮箱地址"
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
                    断开自建云端
                  </button>
                ) : (
                  <span />
                )}
                <button type="submit" className="btn-primary" disabled={busy}>
                  {busy ? '处理中...' : authTab === 'login' ? '登录并同步' : '注册账号'}
                </button>
              </div>
            </form>
          ) : null}

          {/* A missing packaged service is distinct from account sign-in. */}
          {!supabaseConfig ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p className="sync-help">此版本未配置云端，日程保存在本机。</p>

              <details className="sync-advanced">
                <summary>自建云端（高级）</summary>
                <div className="sync-config-fields">
                  <p className="sync-help" id="sync-config-help">
                    请填写已初始化的 Supabase 项目地址和公开密钥。切勿在此输入邮箱或密码。
                  </p>
                  <div className="detail-field">
                    <label className="detail-label" htmlFor="sb-url">
                      项目地址（Project URL）
                    </label>
                    <input
                      id="sb-url"
                      type="url"
                      name="supabase-project-url"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-describedby={configError ? 'sync-config-help sync-config-error' : 'sync-config-help'}
                      aria-invalid={configError?.field === 'url'}
                      className="field-control"
                      placeholder="https://xxxxxxxxxxxx.supabase.co"
                      value={urlInput}
                      onChange={(e) => { setUrlInput(e.target.value); setConfigError(null); }}
                    />
                  </div>

                  <div className="detail-field">
                    <label className="detail-label" htmlFor="sb-key">
                      公开密钥（Publishable / anon）
                    </label>
                    <input
                      id="sb-key"
                      type="text"
                      name="supabase-public-key"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-describedby={configError ? 'sync-config-help sync-config-error' : 'sync-config-help'}
                      aria-invalid={configError?.field === 'key'}
                      className="field-control"
                      placeholder="sb_publishable_… 或 anon 公钥"
                      value={keyInput}
                      onChange={(e) => { setKeyInput(e.target.value); setConfigError(null); }}
                    />
                  </div>

                  {configError && <div className="info-banner error" id="sync-config-error" role="alert">{configError.error}</div>}
                  <div className="sync-form-actions">
                    <button type="button" className="btn-primary" onClick={handleSaveConfig}>
                      保存项目配置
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
              <button
                type="button"
                className="chip-btn"
                style={{ height: 34 }}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                导入备份
              </button>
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
