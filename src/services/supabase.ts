import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseConfig } from '../types';

const CONFIG_STORAGE_KEY = 'gts_supabase_config_v1';

let cachedClient: SupabaseClient | null = null;
let cachedKey = '';

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64UrlUtf8(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * 支持通过链接 `#setup=<base64>` 一键同步公开配置到手机端（仅含 URL 与公开 Anon Key，不含密码）
 */
export function consumeSetupFromUrlHash(): SupabaseConfig | null {
  try {
    const hash = window.location.hash || '';
    if (!hash.startsWith('#setup=')) return null;
    const encoded = hash.slice('#setup='.length);
    const json = decodeBase64UrlUtf8(encoded);
    const parsed = JSON.parse(json) as { url?: string; anonKey?: string };
    if (parsed.url && parsed.anonKey && parsed.url.startsWith('https://')) {
      const cfg: SupabaseConfig = {
        url: normalizeUrl(parsed.url),
        anonKey: parsed.anonKey.trim(),
        source: 'local',
      };
      localStorage.setItem(
        CONFIG_STORAGE_KEY,
        JSON.stringify({ url: cfg.url, anonKey: cfg.anonKey }),
      );
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return cfg;
    }
  } catch {
    // Ignore malformed setup hash
  }
  return null;
}

export function buildShareableSetupUrl(url: string, anonKey: string): string {
  const payload = JSON.stringify({ url: normalizeUrl(url), anonKey: anonKey.trim() });
  const encoded = encodeBase64UrlUtf8(payload);
  return `${window.location.origin}${window.location.pathname}#setup=${encoded}`;
}

export function loadSupabaseConfig(): SupabaseConfig | null {
  const fromHash = consumeSetupFromUrlHash();
  if (fromHash) return fromHash;

  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { url?: string; anonKey?: string };
      if (parsed.url && parsed.anonKey) {
        return {
          url: normalizeUrl(parsed.url),
          anonKey: parsed.anonKey.trim(),
          source: 'local',
        };
      }
    }
  } catch {
    // ignore storage errors
  }

  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  const envKey = (
    (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ||
    (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)
  )?.trim();
  if (envUrl && envKey && !envUrl.includes('your-project-id')) {
    return {
      url: normalizeUrl(envUrl),
      anonKey: envKey,
      source: 'env',
    };
  }

  return null;
}

export function saveLocalSupabaseConfig(url: string, anonKey: string): SupabaseConfig {
  const cleaned: SupabaseConfig = {
    url: normalizeUrl(url),
    anonKey: anonKey.trim(),
    source: 'local',
  };
  localStorage.setItem(
    CONFIG_STORAGE_KEY,
    JSON.stringify({ url: cleaned.url, anonKey: cleaned.anonKey }),
  );
  cachedClient = null;
  cachedKey = '';
  return cleaned;
}

export function clearLocalSupabaseConfig(): void {
  localStorage.removeItem(CONFIG_STORAGE_KEY);
  cachedClient = null;
  cachedKey = '';
}

export function getSupabaseClient(config: SupabaseConfig | null): SupabaseClient | null {
  if (!config || !config.url || !config.anonKey) return null;
  const key = `${config.url}::${config.anonKey}`;
  if (cachedClient && cachedKey === key) {
    return cachedClient;
  }
  cachedClient = createClient(config.url, config.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    realtime: {
      params: {
        eventsPerSecond: 5,
      },
    },
  });
  cachedKey = key;
  return cachedClient;
}
