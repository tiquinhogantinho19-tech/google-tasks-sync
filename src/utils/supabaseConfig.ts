export type SupabaseConfigValidation =
  | { ok: true; url: string; anonKey: string }
  | { ok: false; field: 'url' | 'key'; error: string };

export type CloudAccountResolution =
  | { ok: true; authEmail: string; displayId: string; isUid: boolean }
  | { ok: false; error: string };

const UID_SYNTHETIC_DOMAIN = 'uid.tasks.app';

/**
 * Accepts either a plain Account ID / UID (e.g. "longer", "2025214174") or a standard
 * email address (backward-compatible with existing accounts).
 */
export function normalizeCloudAccount(raw: unknown): CloudAccountResolution {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, error: '请输入账号 ID 或邮箱' };
  }
  if (trimmed.includes('@')) {
    const lower = trimmed.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lower)) {
      return { ok: false, error: '账号格式不正确' };
    }
    return {
      ok: true,
      authEmail: lower,
      displayId: formatCloudAccountDisplay(lower),
      isUid: lower.endsWith(`@${UID_SYNTHETIC_DOMAIN}`),
    };
  }
  const lower = trimmed.toLowerCase();
  if (lower.length < 2) {
    return { ok: false, error: '账号 ID 至少需要 2 个字符' };
  }
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,46}[a-z0-9])?$/.test(lower) || lower.includes('..')) {
    return {
      ok: false,
      error: '账号 ID 仅支持字母、数字、点、下划线或短横线',
    };
  }
  return {
    ok: true,
    authEmail: `${lower}@${UID_SYNTHETIC_DOMAIN}`,
    displayId: trimmed,
    isUid: true,
  };
}

export function formatCloudAccountDisplay(email?: string | null): string {
  const clean = (email || '').trim();
  if (!clean) return '';
  const suffix = `@${UID_SYNTHETIC_DOMAIN}`;
  if (clean.toLowerCase().endsWith(suffix)) {
    return clean.slice(0, -suffix.length);
  }
  return clean;
}

/** Classify public client keys only. Authentication remains the server's responsibility. */
function isPublicClientKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)) return true;
  const parts = key.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return false;
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const parsed: unknown = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '=')));
    return !!parsed && typeof parsed === 'object' && 'role' in parsed && parsed.role === 'anon';
  } catch {
    return false;
  }
}

export function validateSupabaseConfig(rawUrl: unknown, rawKey: unknown): SupabaseConfigValidation {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const anonKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  const urlError = '请填写 https:// 开头的项目地址（如 https://example.supabase.co）。账号请在登录栏填写。';
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
    if (!/^https:\/\//i.test(url) || /[\s\\]/.test(url) || parsedUrl.protocol !== 'https:' ||
      parsedUrl.username || parsedUrl.password || parsedUrl.pathname !== '/' ||
      parsedUrl.search || parsedUrl.hash || parsedUrl.hostname.includes('your-project-id')) {
      return { ok: false, field: 'url', error: urlError };
    }
  } catch {
    return { ok: false, field: 'url', error: urlError };
  }
  if (!isPublicClientKey(anonKey)) {
    return {
      ok: false,
      field: 'key',
      error: '请填写项目的 Publishable key 或 anon 公钥。这里不能填写账号密码、Secret key 或 service_role 密钥。',
    };
  }
  return { ok: true, url: parsedUrl.origin, anonKey };
}
