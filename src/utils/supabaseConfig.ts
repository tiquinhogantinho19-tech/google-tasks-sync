export type SupabaseConfigValidation =
  | { ok: true; url: string; anonKey: string }
  | { ok: false; field: 'url' | 'key'; error: string };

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
  const urlError = '请填写 https:// 开头的 Supabase 项目地址（如 https://example.supabase.co）。邮箱请在账号登录中填写。';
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
