import type { AiConfig } from '../types';
import {
  isNetworkFetchError,
  parseOpenAiSseLine,
  stripStreamingActionTag,
} from '../utils/aiStream';
import { hasAiApiKey } from './aiConfigStore';

export interface AiChatRequestOptions {
  signal?: AbortSignal;
  onStreamToken?: (visibleText: string) => void;
  onStreamReasoning?: () => void;
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new DOMException('已停止生成', 'AbortError');
  }
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (externalSignal?.aborted) {
      throw new DOMException('已停止生成', 'AbortError');
    }
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error(`请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或切换更快的模型`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * 调用 OpenAI 兼容的 GET /models 实时拉取该接口可用模型列表
 */
export async function fetchAvailableAiModels(config: AiConfig): Promise<string[]> {
  if (!config.baseUrl.trim() || !config.apiKey.trim()) {
    throw new Error('请先填写接口地址 (Base URL) 和 API Key');
  }
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/models`;
  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
    },
    15_000,
  );
  if (!resp.ok) {
    throw new Error(`无法拉取模型列表（HTTP ${resp.status}），可直接在下方手动输入模型名`);
  }
  const json = (await resp.json()) as { data?: Array<{ id?: string }> };
  const list = Array.isArray(json.data)
    ? json.data
        .map((m) => (typeof m?.id === 'string' ? m.id.trim() : ''))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b))
    : [];
  if (list.length === 0) {
    throw new Error('接口返回的模型列表为空，可手动输入模型名称');
  }
  return list;
}

export async function callOpenAiCompatible(
  config: AiConfig,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>,
  temperature = 0.3,
  maxTokens?: number,
  timeoutMs = 90_000,
  signal?: AbortSignal,
): Promise<string> {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const bodyPayload: Record<string, unknown> = {
    model: config.model.trim(),
    messages,
    temperature,
  };
  if (maxTokens) {
    bodyPayload.max_tokens = maxTokens;
  }
  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify(bodyPayload),
    },
    timeoutMs,
    signal,
  );

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    if (resp.status === 401) throw new Error('API Key 无效或已过期（HTTP 401）');
    if (resp.status === 404) throw new Error('接口地址或模型名称不正确（HTTP 404）');
    if (resp.status === 413) throw new Error('上传内容过大（HTTP 413），中转站拒绝接收');
    if (resp.status === 429) throw new Error('请求过于频繁或额度不足（HTTP 429）');
    if (resp.status === 400 && /image|vision|multimodal|content/i.test(errText)) {
      throw new Error(
        `当前模型「${config.model}」不支持图片识别，请在 AI 助手里切换到支持识图的模型（如 qwen-vl-plus / glm-4v-flash / gpt-4o-mini / gemini-2.5-flash）。`,
      );
    }
    throw new Error(`AI 接口返回错误（HTTP ${resp.status}）：${errText.slice(0, 140)}`);
  }

  const json = (await resp.json()) as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null;
        reasoning_content?: string | null;
      };
    }>;
  };
  const choice = json.choices?.[0];
  const rawContent = choice?.message?.content;
  let content = '';
  if (typeof rawContent === 'string') {
    content = rawContent.trim();
  } else if (Array.isArray(rawContent)) {
    content = rawContent
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }

  if (!content) {
    const reasoning = choice?.message?.reasoning_content?.trim() || '';
    if (reasoning && reasoning.includes('{') && reasoning.includes('}')) {
      return reasoning;
    }
    if (choice?.finish_reason === 'length') {
      throw new Error(
        `模型「${config.model}」思考输出达到长度上限，未生成最终正文；可切换普通快答模型（如 deepseek-chat / deepseek-flash）再试。`,
      );
    }
    throw new Error(`模型「${config.model}」返回了空内容（finish_reason: ${choice?.finish_reason || 'unknown'}）`);
  }
  return content;
}

export async function callOpenAiCompatibleStream(
  config: AiConfig,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>,
  temperature = 0.2,
  timeoutMs = 45_000,
  options?: AiChatRequestOptions,
): Promise<string> {
  const externalSignal = options?.signal;
  if (externalSignal?.aborted) {
    throw new DOMException('已停止生成', 'AbortError');
  }
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  let timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const bumpWatchdog = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };

  let emittedAny = false;
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: config.model.trim(),
        messages,
        temperature,
        stream: true,
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      if (
        (resp.status === 400 && /stream/i.test(errText)) ||
        resp.status === 405 ||
        resp.status === 501
      ) {
        window.clearTimeout(timer);
        externalSignal?.removeEventListener('abort', onExternalAbort);
        return callOpenAiCompatible(config, messages, temperature, undefined, timeoutMs, externalSignal);
      }
      if (resp.status === 401) throw new Error('API Key 无效或已过期（HTTP 401）');
      if (resp.status === 404) throw new Error('接口地址或模型名称不正确（HTTP 404）');
      if (resp.status === 429) throw new Error('请求过于频繁或额度不足（HTTP 429）');
      throw new Error(`AI 接口返回错误（HTTP ${resp.status}）：${errText.slice(0, 140)}`);
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream') || !resp.body) {
      const bodyText = await resp.text();
      if (/^\s*data:/m.test(bodyText)) {
        let sseContent = '';
        let sseReasoning = '';
        for (const line of bodyText.split(/\r?\n/)) {
          const parsed = parseOpenAiSseLine(line);
          if (!parsed) continue;
          if (parsed.done) break;
          if (parsed.reasoning) sseReasoning += parsed.reasoning;
          if (parsed.content) sseContent += parsed.content;
        }
        const trimmedSse = sseContent.trim();
        if (trimmedSse) {
          options?.onStreamToken?.(stripStreamingActionTag(trimmedSse));
          return trimmedSse;
        }
        if (sseReasoning.trim() && sseReasoning.includes('{') && sseReasoning.includes('}')) {
          return sseReasoning.trim();
        }
      }
      const json = JSON.parse(bodyText) as {
        choices?: Array<{
          message?: { content?: string | Array<{ type?: string; text?: string }> | null };
        }>;
      };
      const raw = json.choices?.[0]?.message?.content;
      const text = typeof raw === 'string'
        ? raw.trim()
        : Array.isArray(raw)
          ? raw.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('').trim()
          : '';
      if (!text) throw new Error(`模型「${config.model}」返回了空内容`);
      options?.onStreamToken?.(stripStreamingActionTag(text));
      return text;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    let reasoning = '';
    let lastEmitted = '';
    let notifiedReasoning = false;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bumpWatchdog();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const parsed = parseOpenAiSseLine(line);
          if (!parsed) continue;
          if (parsed.done) break;
          if (parsed.reasoning) {
            emittedAny = true;
            reasoning += parsed.reasoning;
            if (!notifiedReasoning && !content) {
              notifiedReasoning = true;
              options?.onStreamReasoning?.();
            }
          }
          if (parsed.content) {
            emittedAny = true;
            content += parsed.content;
            const visible = stripStreamingActionTag(content);
            if (visible !== lastEmitted) {
              lastEmitted = visible;
              options?.onStreamToken?.(visible);
            }
          }
        }
      }
      if (buffer.trim()) {
        const tail = parseOpenAiSseLine(buffer);
        if (tail?.content) {
          emittedAny = true;
          content += tail.content;
          const visible = stripStreamingActionTag(content);
          if (visible !== lastEmitted) {
            options?.onStreamToken?.(visible);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    const trimmed = content.trim();
    if (trimmed) return trimmed;
    if (reasoning.trim() && reasoning.includes('{') && reasoning.includes('}')) {
      return reasoning.trim();
    }
    throw new Error(`模型「${config.model}」返回了空内容`);
  } catch (err) {
    if (externalSignal?.aborted) {
      throw new DOMException('已停止生成', 'AbortError');
    }
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error(`请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络或切换更快的模型`);
    }
    if (!emittedAny && isNetworkFetchError(err)) {
      window.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      const fallbackText = await callOpenAiCompatible(
        config,
        messages,
        temperature,
        undefined,
        timeoutMs,
        externalSignal,
      );
      options?.onStreamToken?.(stripStreamingActionTag(fallbackText));
      return fallbackText;
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function testAiConnection(config: AiConfig): Promise<string> {
  if (!hasAiApiKey(config)) {
    throw new Error('请先完整填写接口地址、模型名和 API Key');
  }
  return callOpenAiCompatible(
    config,
    [{ role: 'user', content: '请只回复两个字：连接成功' }],
    0,
    undefined,
    15_000,
  );
}

export function extractJsonBlock(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) return raw.slice(start, end + 1);
  return raw.trim();
}
