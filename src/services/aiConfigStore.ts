import type { AiConfig, AiNextPlan } from '../types';

const AI_CONFIG_LEGACY_KEY = 'gts_ai_config_v1';
const AI_CONFIG_LOCAL_KEY = 'gts_ai_config_local_v1';
const AI_CONFIG_USER_PREFIX = 'gts_ai_config_user_';
const AI_PLAN_CACHE_KEY = 'gts_ai_plan_cache_v1';

export const DEFAULT_GLM_OCR_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/layout_parsing';

export interface AiModelOption {
  id: string;
  label: string;
}

export interface AiProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
  models: AiModelOption[];
  hint: string;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek-V3 (快答推荐)' },
      { id: 'deepseek-reasoner', label: 'DeepSeek-R1 (深度推理)' },
    ],
    hint: '性价比极高，国内直连稳定',
  },
  {
    id: 'qwen',
    name: '通义千问 (百炼)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: [
      { id: 'qwen-plus', label: 'qwen-plus (均衡推荐)' },
      { id: 'qwen-turbo', label: 'qwen-turbo (极速低价)' },
      { id: 'qwen-max', label: 'qwen-max (旗舰推理)' },
      { id: 'qwen-vl-plus', label: 'qwen-vl-plus (课表识图)' },
    ],
    hint: '阿里云百炼 OpenAI 兼容接口，识图可切换 qwen-vl-plus',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
    models: [
      { id: 'Qwen/Qwen2.5-7B-Instruct', label: 'Qwen2.5-7B (免费高速)' },
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek-V3' },
      { id: 'deepseek-ai/DeepSeek-R1', label: 'DeepSeek-R1' },
      { id: 'Qwen/Qwen2.5-VL-72B-Instruct', label: 'Qwen2.5-VL-72B (课表识图)' },
    ],
    hint: '支持多款开源模型，可点下方「拉取线上模型」获取完整列表',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    models: [
      { id: 'glm-4-flash', label: 'glm-4-flash (免费极速)' },
      { id: 'glm-4-air', label: 'glm-4-air (高性价比)' },
      { id: 'glm-4-plus', label: 'glm-4-plus (旗舰)' },
      { id: 'glm-4v-flash', label: 'glm-4v-flash (免费识图)' },
    ],
    hint: 'glm-4-flash / glm-4v-flash 免费速度快',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    models: [
      { id: 'gpt-4o-mini', label: 'gpt-4o-mini (推荐·支持识图)' },
      { id: 'gpt-4o', label: 'gpt-4o (旗舰·支持识图)' },
      { id: 'o3-mini', label: 'o3-mini (推理)' },
    ],
    hint: '原生支持文本问答与课表截图识图',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash (推荐·支持识图)' },
      { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro (最强推理)' },
      { id: 'gemini-2.0-flash', label: 'gemini-2.0-flash (极速)' },
    ],
    hint: 'Google 官方兼容端点，原生支持课表识图',
  },
  {
    id: 'custom',
    name: '自定义接口',
    baseUrl: '',
    defaultModel: '',
    models: [],
    hint: '支持任意 OpenAI 兼容中转（OneAPI/NewAPI）或本地 Ollama，支持拉取线上模型列表',
  },
];

function getAiConfigStorageKey(userId?: string | null): string {
  return userId ? `${AI_CONFIG_USER_PREFIX}${userId}` : AI_CONFIG_LOCAL_KEY;
}

export function createDefaultAiConfig(): AiConfig {
  return {
    providerId: 'deepseek',
    baseUrl: AI_PROVIDER_PRESETS[0].baseUrl,
    apiKey: '',
    model: AI_PROVIDER_PRESETS[0].defaultModel,
    autoAnalyzeOnOpen: false,
    browserNotifyEnabled: false,
    ocrEnabled: false,
    ocrApiKey: '',
    ocrEndpoint: DEFAULT_GLM_OCR_ENDPOINT,
    syncKeysToCloud: false,
  };
}

export function clearLegacyUnscopedAiConfig(): void {
  try {
    localStorage.removeItem(AI_CONFIG_LEGACY_KEY);
  } catch {
    // ignore
  }
}

export function loadAiConfig(userId?: string | null): AiConfig {
  try {
    const key = getAiConfigStorageKey(userId);
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AiConfig>;
      return {
        providerId: parsed.providerId || 'deepseek',
        baseUrl: parsed.baseUrl || AI_PROVIDER_PRESETS[0].baseUrl,
        apiKey: parsed.apiKey || '',
        model: parsed.model || AI_PROVIDER_PRESETS[0].defaultModel,
        autoAnalyzeOnOpen: Boolean(parsed.autoAnalyzeOnOpen),
        browserNotifyEnabled: Boolean(parsed.browserNotifyEnabled),
        ocrEnabled: Boolean(parsed.ocrEnabled),
        ocrApiKey: typeof parsed.ocrApiKey === 'string' ? parsed.ocrApiKey : '',
        ocrEndpoint:
          typeof parsed.ocrEndpoint === 'string' && parsed.ocrEndpoint.trim()
            ? parsed.ocrEndpoint.trim()
            : DEFAULT_GLM_OCR_ENDPOINT,
        syncKeysToCloud: parsed.syncKeysToCloud === true,
      };
    }
  } catch {
    // ignore
  }
  // A fresh device can inherit an existing account's explicit choice on first
  // download. Until that happens, undefined never authorizes a key upload.
  const defaults = createDefaultAiConfig();
  return userId ? { ...defaults, syncKeysToCloud: undefined } : defaults;
}

export function saveAiConfig(config: AiConfig, userId?: string | null): void {
  try {
    localStorage.setItem(getAiConfigStorageKey(userId), JSON.stringify(config));
    // Remove legacy global unscoped key so switching accounts on the same device can never leak API keys
    localStorage.removeItem(AI_CONFIG_LEGACY_KEY);
  } catch {
    // ignore
  }
}

export function loadCachedAiPlan(): AiNextPlan | null {
  try {
    const raw = localStorage.getItem(AI_PLAN_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AiNextPlan;
  } catch {
    return null;
  }
}

export function saveCachedAiPlan(plan: AiNextPlan): void {
  try {
    localStorage.setItem(AI_PLAN_CACHE_KEY, JSON.stringify(plan));
  } catch {
    // ignore
  }
}

export function hasAiApiKey(config: AiConfig): boolean {
  return Boolean(config.apiKey.trim() && config.baseUrl.trim() && config.model.trim());
}

export function resolveGlmOcrCredentials(config: AiConfig): {
  enabled: boolean;
  apiKey: string;
  endpoint: string;
} {
  const endpoint = (config.ocrEndpoint || '').trim() || DEFAULT_GLM_OCR_ENDPOINT;
  const isZhipuMain =
    config.providerId === 'zhipu' || /bigmodel\.cn/i.test(config.baseUrl || '');
  const apiKey = (config.ocrApiKey || '').trim() || (isZhipuMain ? (config.apiKey || '').trim() : '');
  return {
    enabled: Boolean(config.ocrEnabled),
    apiKey,
    endpoint,
  };
}

export function hasGlmOcrReady(config: AiConfig): boolean {
  const creds = resolveGlmOcrCredentials(config);
  return creds.enabled && Boolean(creds.apiKey && creds.endpoint);
}

export function prepareAiConfigForCloudSync(config: AiConfig): AiConfig {
  if (config.syncKeysToCloud === true) return config;
  return {
    ...config,
    apiKey: '',
    ocrApiKey: '',
    syncKeysToCloud: false,
  };
}

export function mergeRemoteAiConfig(remote: Partial<AiConfig> | null | undefined, local: AiConfig): AiConfig {
  if (!remote || typeof remote !== 'object') return local;
  // Preserve cloud key hydration for legacy (<= v1.2.0) records that already stored
  // keys in Supabase before syncKeysToCloud existed, unless this device opted out.
  const remoteHasLegacyKeys =
    remote.syncKeysToCloud === undefined &&
    Boolean(remote.apiKey?.trim() || remote.ocrApiKey?.trim());
  const syncKeys = (remote.syncKeysToCloud === true || remoteHasLegacyKeys) && local.syncKeysToCloud !== false;
  const next: AiConfig = {
    ...createDefaultAiConfig(),
    ...remote,
    syncKeysToCloud: syncKeys,
    apiKey: syncKeys ? (remote.apiKey || '') : local.apiKey,
    ocrApiKey: syncKeys ? (remote.ocrApiKey || '') : (local.ocrApiKey || ''),
  };
  // Local-only credentials stay paired with the endpoints chosen on this device.
  if (!syncKeys && local.apiKey && (local.baseUrl !== next.baseUrl || local.providerId !== next.providerId)) {
    next.providerId = local.providerId;
    next.baseUrl = local.baseUrl;
    next.model = local.model;
  }
  if (!syncKeys && resolveGlmOcrCredentials(local).apiKey) {
    next.ocrEndpoint = local.ocrEndpoint;
  }
  return next;
}

export function isLikelyTextOnlyModel(modelName: string): boolean {
  const lower = (modelName || '').toLowerCase();
  if (!lower) return false;
  if (/(?:vl|vision|omni|4o|gemini|claude|qvq|internvl|glm-4\.?[56]?v|glm-4v|pixtral|llava|minicpm-v|step-1v)/.test(lower)) {
    return false;
  }
  return /(?:deepseek|qwen-turbo|qwen-plus|qwen-max|qwen2\.5|qwen3|glm-4-flash|glm-4-air|glm-4-plus|glm-4\.5(?!v)|glm-5|o1-mini|o3-mini|yi-)/.test(lower);
}
