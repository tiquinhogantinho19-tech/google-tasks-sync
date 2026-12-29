/**
 * Pure helpers for AI chat streaming (SSE), action-intent routing,
 * and instant local quick-query detection.
 */

export interface SseChunkDelta {
  content: string;
  reasoning: string;
  done: boolean;
}

/**
 * Parses a single SSE `data: ...` line from an OpenAI-compatible chat/completions stream.
 */
export function parseOpenAiSseLine(rawLine: string): SseChunkDelta | null {
  const line = rawLine.trim();
  if (!line || !line.startsWith('data:')) return null;
  const payload = line.slice(5).trim();
  if (!payload) return null;
  if (payload === '[DONE]') {
    return { content: '', reasoning: '', done: true };
  }
  try {
    const json = JSON.parse(payload) as {
      choices?: Array<{
        delta?: {
          content?: string | Array<{ type?: string; text?: string }> | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          thinking?: string | null;
        };
      }>;
    };
    const delta = json.choices?.[0]?.delta;
    if (!delta) return null;

    let content = '';
    if (typeof delta.content === 'string') {
      content = delta.content;
    } else if (Array.isArray(delta.content)) {
      content = delta.content
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('');
    }
    const reasoning =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : typeof delta.thinking === 'string'
            ? delta.thinking
            : '';
    if (!content && !reasoning) return null;
    return { content, reasoning, done: false };
  } catch {
    return null;
  }
}

/**
 * Strips any complete or in-progress `<ACTIONS_JSON>...` tail from partial streamed text
 * so raw JSON cards never flash in the chat bubble while streaming.
 */
export function stripStreamingActionTag(partial: string): string {
  if (!partial) return '';
  const fullIdx = partial.search(/<ACTIONS_JSON\b/i);
  if (fullIdx >= 0) {
    return partial.slice(0, fullIdx).trimEnd();
  }
  // Hide partial opening tag at the tail (e.g. "<ACT", "<ACTIONS_")
  const partialTag = partial.match(/<A(?:C(?:T(?:I(?:O(?:N(?:S(?:_(?:J(?:S(?:O(?:N)?)?)?)?)?)?)?)?)?)?)?$/i);
  if (partialTag && partialTag.index !== undefined) {
    return partial.slice(0, partialTag.index).trimEnd();
  }
  return partial;
}

const ACTION_INTENT_RE =
  /调课|调到|改到|改为|改成|修改|挪到|停课|取消|添加|新建|帮我加|提醒我|加个|记一下|记个|安排一个|删除|删掉|移除|完成|勾选|标星|星标|换图标|深色|浅色|主题|静音|音效|底栏|校准|第.{1,3}周|导入|重命名|列表|子任务|改教室|换老师|改时间|改考场|改地点|改期/i;

/**
 * Determines whether the user's message (or recent chat context) might need
 * the full 10-action JSON schema prompt instead of the lean fast-answer prompt.
 */
export function needsActionSchemaPrompt(question: string, recentMessages: string[] = []): boolean {
  if (ACTION_INTENT_RE.test(question)) return true;
  return recentMessages.slice(-2).some((msg) => ACTION_INTENT_RE.test(msg));
}

/**
 * Detects deterministic read-only schedule/exam queries (including the 4 quick-action
 * buttons) that can be answered locally in 0ms with 100% accuracy.
 */
export function isInstantLocalScheduleQuery(question: string): boolean {
  const q = question.trim();
  if (!q || q.length > 42) return false;
  if (ACTION_INTENT_RE.test(q)) return false;
  if (/规划|建议|怎么|如何|复习|总结|分析|推荐|解释|为什么|帮我排/.test(q)) return false;
  return (
    /^(?:我的?)?(?:下一节|下节)课?(?:在什么时候|什么时候|几点|在哪上?|在哪个教室)?[？?。!！]*(?:在哪个教室[？?。!！]*)?$/.test(q) ||
    /^(?:明天|明日|今天|今日)(?:有哪些课|有什么课|的?课表)[？?。!！]*(?:分别在什么时间和教室[？?。!！]*)?$/.test(q) ||
    /^(?:最近|近期)(?:有哪些|有什么)?考试[？?。!！]*(?:分别在什么时间和考场[？?。!！]*)?$/.test(q) ||
    /^(?:我)?(?:未来\s*7\s*天|未来一周|本周|这周)(?:有哪些|有什么)?(?:待办|任务|安排|限时任务)(?:或限时任务)?[？?。!！]*$/.test(q)
  );
}

export function isAbortLikeError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && (err.name === 'AbortError' || err.message === '已停止生成')) return true;
  return false;
}

export function isNetworkFetchError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /(?:failed to fetch|load failed|networkerror|network request failed|fetch failed|err_connection|err_network)/i.test(
    msg,
  );
}

export function formatAiRequestError(
  err: unknown,
  opts?: { hasImages?: boolean; model?: string; likelyTextOnly?: boolean },
): string {
  const raw = err instanceof Error ? err.message.trim() : String(err || '').trim();
  if (isNetworkFetchError(err)) {
    if (opts?.hasImages) {
      const modelHint =
        opts.likelyTextOnly && opts.model
          ? `当前模型「${opts.model}」可能不支持识图，建议切到多模态模型或开启 GLM-OCR。`
          : '也可能是中转站限制了图片体积或当前模型不支持识图。';
      return `无法连接到 AI 接口（网络中断、中转不可达或需要代理）；${modelHint}可先点右上角 ⚙ →「测试连接」排查。`;
    }
    return '无法连接到 AI 接口（网络中断、中转站不可达，或需要开启/切换代理）。可点右上角 ⚙ →「测试连接」排查。';
  }
  return raw || '请检查网络与 API 配置';
}
