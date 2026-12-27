import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Download,
  LogOut,
  Palette,
  RefreshCw,
  SlidersHorizontal,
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
      setFeedback({ type: 'success', text: '云端配置已保存，请使用邮箱和密码登录或注册。' });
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
          setFeedback({ type: 'success', text: '登录成功，已连接云端实时同步！' });
        }
      } else {
        const { error, needsConfirm } = await onSignUp(email.trim(), password);
        if (error) {
          setFeedback({ type: 'error', text: error });
        } else if (needsConfirm) {
          setFeedback({
            type: 'success',
            text: '注册成功！请查收验证邮件，完成激活后再登录。',
          });
        } else {
          setPassword('');
          setFeedback({ type: 'success', text: '注册并登录成功！' });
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
          <h3 id="sync-settings-title" className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Cloud size={20} color="var(--primary)" />
            云同步与设置
          </h3>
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
              <div className="info-banner success">
                <div style={{ fontWeight: 600, marginBottom: 2 }}>已开启手机 / 电脑自动实时云同步</div>
                <div>当前账号：{user.email}</div>
                <div>
                  状态：{syncState === 'synced' ? '实时在线（增删改自动同步，无需手动上传）' : syncState === 'offline' ? '离线缓存模式' : '同步中'}
                  {lastSyncedAt ? ` · 最近同步 ${lastSyncedAt.toLocaleTimeString('zh-CN')}` : ''}
                </div>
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
                    {copiedLink ? '已复制手机配置链接' : '复制手机一键配置链接'}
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
              <div className="info-banner">
                云端服务已就绪。
                手机和电脑登录<strong>同一个邮箱账号</strong>即可实时共享所有日程。
              </div>

              <div className="tabs-bar">
                <button
                  type="button"
                  className={`tab-btn ${authTab === 'login' ? 'active' : ''}`}
                  onClick={() => setAuthTab('login')}
                  disabled={busy}
                >
                  登录账号
                </button>
                <button
                  type="button"
                  className={`tab-btn ${authTab === 'signup' ? 'active' : ''}`}
                  onClick={() => setAuthTab('signup')}
                  disabled={busy}
                >
                  注册新账号
                </button>
              </div>

              <label className="detail-field" htmlFor="sync-email">
                <span className="detail-label">邮箱</span>
                <input
                  id="sync-email"
                  name="email"
                  type="email"
                  className="field-control"
                  placeholder="邮箱地址（如 me@example.com）"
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
                  placeholder="密码（至少 6 位）"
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
                    修改/断开云端地址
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
              <div className="info-banner">
                <strong>当前版本未连接云端服务</strong>
                <p className="sync-help">日程仍保存在本机。请安装已配置云同步的最新版，随后使用邮箱和密码登录。</p>
              </div>

              <details className="sync-advanced">
                <summary>高级：连接自建云端</summary>
                <div className="sync-config-fields">
                  <p className="sync-help" id="sync-config-help">
                    仅供自行部署时使用。请从 Supabase 项目设置复制项目地址和公开密钥，完成数据库初始化后连接。邮箱和密码请在连接后的账号登录页填写。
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

          {/* App Icon Style Switcher */}
          <div style={{ borderTop: '1px solid var(--border-light)', paddingTop: 12 }}>
            <div
              className="detail-label"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 8,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Palette size={13} color="var(--primary)" />
                应用图标样式（桌面与顶栏同步）
              </span>
              <span className="version-tag-pill">v{APP_VERSION}</span>
            </div>
            <AppIconPicker value={appIcon} onChange={onChangeAppIcon} />
          </div>

          {/* Mobile Dock Layout Switcher */}
          <div style={{ borderTop: '1px solid var(--border-light)', paddingTop: 12 }}>
            <div
              className="detail-label"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 8,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <SlidersHorizontal size={13} color="var(--primary)" />
                手机端底栏与 AI 入口方案
              </span>
            </div>
            <DockModePicker value={mobileDockMode} onChange={onChangeMobileDockMode} />
          </div>

          {/* JSON Backup Section */}
          <div style={{ borderTop: '1px solid var(--border-light)', paddingTop: 12 }}>
            <div className="detail-label" style={{ marginBottom: 8 }}>
              本地备份与恢复（随时导出自己的数据）
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="chip-btn" style={{ height: 34 }} onClick={onExportJson}>
                <Download size={14} />
                导出 JSON 备份
              </button>
              <button
                type="button"
                className="chip-btn"
                style={{ height: 34 }}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                导入 JSON 备份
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
                  else setFeedback({ type: 'success', text: '备份导入成功！' });
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
