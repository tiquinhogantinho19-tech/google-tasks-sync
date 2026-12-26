import { useRef, useState } from 'react';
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

  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const handleSaveConfig = () => {
    const u = urlInput.trim();
    const k = keyInput.trim();
    if (!u.startsWith('https://') || !k) {
      setFeedback({ type: 'error', text: '请填写完整的 https:// Supabase Project URL 和 Anon Key' });
      return;
    }
    onSaveConfig(u, k);
    setFeedback({ type: 'success', text: '云端连接配置已保存，现在登录或注册账号即可多端互通。' });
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
        const err = await onSignIn(email, password);
        if (err) setFeedback({ type: 'error', text: err });
        else setFeedback({ type: 'success', text: '登录成功，已连接云端实时同步！' });
      } else {
        const { error, needsConfirm } = await onSignUp(email, password);
        if (error) {
          setFeedback({ type: 'error', text: error });
        } else if (needsConfirm) {
          setFeedback({
            type: 'success',
            text: '注册成功！请查收验证邮件完成激活（或在 Supabase Auth 设置里关闭 Confirm email 后直接登录）。',
          });
        } else {
          setFeedback({ type: 'success', text: '注册并登录成功！' });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyShareLink = async () => {
    if (!supabaseConfig) return;
    const shareUrl = buildShareableSetupUrl(supabaseConfig.url, supabaseConfig.anonKey);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2400);
    } catch {
      setFeedback({ type: 'error', text: '复制失败，请手动在部署环境变量中配置' });
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Cloud size={20} color="var(--primary)" />
            多端云同步与数据管理
          </h3>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {feedback && (
            <div className={`info-banner ${feedback.type}`}>{feedback.text}</div>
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
                已连接到云端服务（{supabaseConfig.source === 'env' ? '部署环境变量' : '自定义配置'}）。
                手机和电脑登录<strong>同一个邮箱账号</strong>即可实时共享所有日程。
              </div>

              <div className="tabs-bar">
                <button
                  type="button"
                  className={`tab-btn ${authTab === 'login' ? 'active' : ''}`}
                  onClick={() => setAuthTab('login')}
                >
                  登录账号
                </button>
                <button
                  type="button"
                  className={`tab-btn ${authTab === 'signup' ? 'active' : ''}`}
                  onClick={() => setAuthTab('signup')}
                >
                  注册新账号
                </button>
              </div>

              <input
                type="email"
                className="field-control"
                placeholder="邮箱地址（如 me@example.com）"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <input
                type="password"
                className="field-control"
                placeholder="密码（至少 6 位）"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={6}
                required
              />

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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

          {/* Not configured yet: Local Mode + Easy Supabase Setup */}
          {!supabaseConfig ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="info-banner">
                当前为<strong>本地离线模式</strong>（数据仅保存在当前浏览器）。填入免费的{' '}
                <strong>Supabase</strong> 项目配置并执行项目中的 <code>supabase/schema.sql</code>{' '}
                后，即可实现手机与电脑公网毫秒级实时互通。
              </div>

              <div className="detail-field">
                <label className="detail-label" htmlFor="sb-url">
                  Supabase Project URL
                </label>
                <input
                  id="sb-url"
                  type="url"
                  className="field-control"
                  placeholder="https://xxxxxxxxxxxx.supabase.co"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                />
              </div>

              <div className="detail-field">
                <label className="detail-label" htmlFor="sb-key">
                  Supabase Anon Public Key
                </label>
                <input
                  id="sb-key"
                  type="text"
                  className="field-control"
                  placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="btn-primary" onClick={handleSaveConfig}>
                  保存并连接云端
                </button>
              </div>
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
