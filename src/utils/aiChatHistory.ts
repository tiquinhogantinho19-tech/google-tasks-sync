import type { AiChatMessage } from '../types/index.ts';

const CHAT_HISTORY_PREFIX = 'gts_ai_chat_history_v1_';
const MAX_SAVED_MESSAGES = 24;
const MAX_MESSAGE_CHARS = 4000;

function getKey(scopeId?: string | null): string {
  return `${CHAT_HISTORY_PREFIX}${scopeId || 'local'}`;
}

export function loadAiChatHistory(scopeId?: string | null): AiChatMessage[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(getKey(scopeId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is AiChatMessage =>
          Boolean(
            m &&
              typeof m.id === 'string' &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.content === 'string',
          ),
      )
      .slice(-MAX_SAVED_MESSAGES);
  } catch {
    return [];
  }
}

export function saveAiChatHistory(messages: AiChatMessage[], scopeId?: string | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (messages.length === 0) {
      localStorage.removeItem(getKey(scopeId));
      return;
    }
    // Strip heavy base64 images and stale unexecuted batch payloads to stay lightweight in localStorage
    const compact: AiChatMessage[] = messages.slice(-MAX_SAVED_MESSAGES).map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content.slice(0, MAX_MESSAGE_CHARS),
      createdAt: m.createdAt,
      source: m.source,
    }));
    localStorage.setItem(getKey(scopeId), JSON.stringify(compact));
  } catch {
    // ignore storage quota errors
  }
}

export function clearAiChatHistory(scopeId?: string | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(getKey(scopeId));
  } catch {
    // ignore
  }
}
