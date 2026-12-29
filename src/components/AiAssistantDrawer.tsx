import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CalendarClock,
  CalendarCog,
  Check,
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  Folder,
  GraduationCap,
  ImagePlus,
  ListPlus,
  MapPin,
  Palette,
  Paperclip,
  Pencil,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  REPEAT_LABELS,
  WEEKDAY_NAMES_MON,
  type AiAssistantAction,
  type AiChatMessage,
  type AiConfig,
  type AiCreateTaskAction,
  type AppDataSnapshot,
} from '../types';
import {
  AI_PROVIDER_PRESETS,
  askAiAssistantWithAttachments,
  buildChatFileAttachment,
  formatAiRequestError,
  hasAiApiKey,
  isAbortLikeError,
  type ChatFileAttachment,
} from '../services/aiService';
import { isLikelyTextOnlyModel } from '../services/aiConfigStore';
import { extractDocumentContent } from '../utils/documentExtractor';
import { detectImageQualityWarning } from '../utils/imageVision';
import {
  checkCreateTaskConflicts,
  checkRescheduleConflicts,
} from '../utils/aiActions';
import {
  clearAiChatHistory,
  loadAiChatHistory,
  saveAiChatHistory,
} from '../utils/aiChatHistory';
import { generateId, nowIso } from '../utils/id';
import type { AiTransitionPhase } from './AiTransitionOverlay';
import { AiConfigPanel } from './AiConfigPanel';
import { AiMessageContent } from './AiMessageContent';
import { GeminiStarIcon } from './GeminiStarIcon';

interface AiAssistantDrawerProps {
  open: boolean;
  transitionPhase?: AiTransitionPhase;
  initialTab?: 'chat' | 'config';
  chatScopeId?: string | null;
  data: AppDataSnapshot;
  aiConfig: AiConfig;
  cloudUserEmail?: string | null;
  onUpdateAiConfig: (next: AiConfig) => Promise<{ synced: boolean; error?: string }>;
  onExecuteCreateTask: (action: AiCreateTaskAction) => boolean;
  onExecuteCreateTasksBatch: (actions: AiCreateTaskAction[]) => boolean;
  onExecuteAction: (action: AiAssistantAction) => boolean;
  onClose: () => void;
}

const AI_QUICK_ACTIONS: Array<{
  label: string;
  icon: typeof BookOpen;
  prompt: string;
  draft?: boolean;
}> = [
  { label: '下一节课', icon: BookOpen, prompt: '下一节课在什么时候？在哪个教室？' },
  { label: '明日课表', icon: CalendarClock, prompt: '明天有哪些课？分别在什么时间和教室？' },
  { label: '近期考试', icon: GraduationCap, prompt: '最近有哪些考试？分别在什么时间和考场？' },
  { label: '未来 7 天', icon: Sparkles, prompt: '我未来 7 天有哪些待办或限时任务？' },
  { label: '添加任务', icon: ListPlus, draft: true, prompt: '明天晚上 8 点整理课堂笔记' },
  { label: '调整课程', icon: RefreshCw, draft: true, prompt: '把明天的第3-4节调到下周四上午1-2节' },
];

export function AiAssistantDrawer({
  open,
  transitionPhase = 'open',
  initialTab = 'chat',
  chatScopeId = null,
  data,
  aiConfig,
  cloudUserEmail,
  onUpdateAiConfig,
  onExecuteCreateTask,
  onExecuteCreateTasksBatch,
  onExecuteAction,
  onClose,
}: AiAssistantDrawerProps) {
  const [tab, setTab] = useState<'chat' | 'config'>(initialTab);
  const [messages, setMessages] = useState<AiChatMessage[]>(() => loadAiChatHistory(chatScopeId));
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [attachments, setAttachments] = useState<ChatFileAttachment[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Config form local copy
  const [draftConfig, setDraftConfig] = useState<AiConfig>(aiConfig);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const chatRawImageInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const streamingTextRef = useRef('');

  const cancelActiveRequest = (preservePartial = false) => {
    const partial = streamingTextRef.current.trim();
    requestSeqRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    streamingTextRef.current = '';
    setSending(false);
    setStreamingText('');
    setStreamingReasoning(false);
    setElapsedSec(0);
    if (preservePartial && partial) {
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          content: `${partial}\n\n（已停止）`,
          createdAt: nowIso(),
          source: 'ai',
        },
      ]);
    }
  };

  useEffect(() => {
    saveAiChatHistory(messages, chatScopeId);
  }, [messages, chatScopeId]);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    } else {
      cancelActiveRequest(false);
    }
  }, [open, initialTab]);

  useEffect(() => () => cancelActiveRequest(false), []);

  useEffect(() => {
    if (!sending) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sending]);

  useEffect(() => {
    if (open) setDraftConfig(aiConfig);
  }, [open, aiConfig]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el && tab === 'chat' && (messages.length > 0 || streamingText)) {
      el.scrollTo({ top: el.scrollHeight, behavior: streamingText ? 'auto' : 'smooth' });
    }
  }, [messages, sending, streamingText, tab]);

  const activePresetForChat = useMemo(
    () => AI_PROVIDER_PRESETS.find((p) => p.id === aiConfig.providerId) || AI_PROVIDER_PRESETS[0],
    [aiConfig.providerId],
  );

  const quickChatModels = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of activePresetForChat.models) map.set(m.id, m.id);
    for (const id of remoteModels) if (!map.has(id)) map.set(id, id);
    if (aiConfig.model.trim() && !map.has(aiConfig.model.trim())) {
      map.set(aiConfig.model.trim(), aiConfig.model.trim());
    }
    return Array.from(map.keys());
  }, [activePresetForChat, remoteModels, aiConfig.model]);

  if (!open) return null;

  const handleAttachFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0) return;
    setReadingFiles(true);
    const files = Array.from(fileList);
    const added: ChatFileAttachment[] = [];
    const failed: string[] = [];

    for (const file of files) {
      try {
        const doc = await extractDocumentContent(file);
        added.push(buildChatFileAttachment(file.name, doc));
      } catch (err) {
        failed.push(`${file.name}（${err instanceof Error ? err.message : '读取失败'}）`);
      }
    }

    if (added.length > 0) {
      setAttachments((prev) => {
        const next = [...prev];
        for (const item of added) {
          const idx = next.findIndex((x) => x.fileName === item.fileName);
          if (idx >= 0) next[idx] = item;
          else next.push(item);
        }
        return next;
      });
      setTimeout(() => chatInputRef.current?.focus(), 30);
    }

    if (failed.length > 0) {
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          content: `部分文件读取失败：${failed.join('、')}`,
          createdAt: nowIso(),
          source: 'local',
        },
      ]);
    }
    setReadingFiles(false);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    if (tab !== 'chat') return;
    const items = e.clipboardData?.items;
    if (!items || items.length === 0) return;
    const pastedImages: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          const ext = blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
          const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
          pastedImages.push(new File([blob], `截图_${stamp}.${ext}`, { type: blob.type }));
        }
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      handleAttachFiles(pastedImages);
    }
  };

  const sendQuestion = async (raw: string) => {
    const q = raw.trim();
    if ((!q && attachments.length === 0) || sending || readingFiles) return;

    const currentAttachments = attachments;
    const imagePreviews = currentAttachments
      .map((a) => a.doc.imageDataUrl)
      .filter((url): url is string => Boolean(url));
    const nonImageNames = currentAttachments
      .filter((a) => !a.doc.imageDataUrl)
      .map((a) => a.fileName);

    const defaultPromptText =
      currentAttachments.every((a) => a.detectedRole === 'image')
        ? '识别图片中的考试、任务或课表并导入'
        : currentAttachments.every(
              (a) =>
                a.detectedRole === 'schedule-workbook' ||
                a.detectedRole === 'personal-timetable',
            )
          ? '请帮我识别并导入这份课表'
          : currentAttachments.every((a) => a.detectedRole === 'exam-workbook')
            ? '请帮我识别这份考试安排'
            : '请帮我智能识别这份文件中的安排';

    const displayContent = q
      ? nonImageNames.length > 0
        ? `[附件：${nonImageNames.join('、')}]\n${q}`
        : q
      : nonImageNames.length > 0
        ? `[附件：${nonImageNames.join('、')}]\n${defaultPromptText}`
        : defaultPromptText;

    const userMsg: AiChatMessage = {
      id: generateId(),
      role: 'user',
      content: displayContent,
      images: imagePreviews.length > 0 ? imagePreviews : undefined,
      createdAt: nowIso(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setQuestion('');
    // Auto-clear sent image screenshots while keeping Excel workbooks pinned for follow-up class queries
    if (imagePreviews.length > 0) {
      setAttachments((prev) => prev.filter((a) => a.detectedRole !== 'image'));
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const mySeq = ++requestSeqRef.current;
    streamingTextRef.current = '';
    setStreamingText('');
    setStreamingReasoning(false);
    setElapsedSec(0);
    setSending(true);

    try {
      const reply = await askAiAssistantWithAttachments(
        aiConfig,
        data,
        nextHistory,
        q,
        currentAttachments,
        {
          signal: controller.signal,
          onStreamToken: (visible) => {
            if (requestSeqRef.current !== mySeq) return;
            streamingTextRef.current = visible;
            setStreamingText(visible);
          },
          onStreamReasoning: () => {
            if (requestSeqRef.current !== mySeq) return;
            setStreamingReasoning(true);
          },
        },
      );
      if (requestSeqRef.current !== mySeq) return;
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          content: reply.content,
          createdAt: nowIso(),
          source: reply.source,
          actions: reply.actions,
        },
      ]);
    } catch (err) {
      if (requestSeqRef.current !== mySeq || isAbortLikeError(err)) return;
      const friendly = formatAiRequestError(err, {
        hasImages: imagePreviews.length > 0,
        model: aiConfig.model,
        likelyTextOnly: isLikelyTextOnlyModel(aiConfig.model),
      });
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          content: `请求失败：${friendly}`,
          createdAt: nowIso(),
          source: 'error',
        },
      ]);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (requestSeqRef.current === mySeq) {
        streamingTextRef.current = '';
        setStreamingText('');
        setStreamingReasoning(false);
        setElapsedSec(0);
        setSending(false);
      }
    }
  };

  const handleCopyMessage = async (msgId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMsgId(msgId);
      window.setTimeout(() => {
        setCopiedMsgId((cur) => (cur === msgId ? null : cur));
      }, 1800);
    } catch {
      // ignore clipboard errors on restricted contexts
    }
  };

  const updateMessageAction = (
    msgId: string,
    actionId: string,
    updater: (act: AiAssistantAction) => AiAssistantAction,
  ) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id !== msgId || !m.actions
          ? m
          : {
              ...m,
              actions: m.actions.map((a) => (a.id === actionId ? updater(a) : a)),
            },
      ),
    );
  };

  const handleConfirmAction = (msgId: string, act: AiAssistantAction) => {
    if (act.status !== 'pending') return;
    const ok = onExecuteAction(act);
    if (ok) {
      updateMessageAction(msgId, act.id, (a) => ({ ...a, status: 'executed' }));
    }
  };

  const handleDismissAction = (msgId: string, actionId: string) => {
    updateMessageAction(msgId, actionId, (a) => ({ ...a, status: 'dismissed' }));
  };

  const handleConfirmAllPendingActions = (msgId: string, pendingList: AiAssistantAction[]) => {
    if (pendingList.length === 0) return;
    const createTasks = pendingList.filter(
      (a): a is AiCreateTaskAction => a.kind === 'create_task',
    );
    const others = pendingList.filter((a) => a.kind !== 'create_task');
    const executedIds = new Set<string>();

    if (createTasks.length >= 2) {
      if (onExecuteCreateTasksBatch(createTasks)) {
        for (const t of createTasks) executedIds.add(t.id);
      }
    } else {
      for (const t of createTasks) {
        if (onExecuteCreateTask(t)) executedIds.add(t.id);
      }
    }

    for (const act of others) {
      if (onExecuteAction(act)) executedIds.add(act.id);
    }

    if (executedIds.size > 0) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id !== msgId || !m.actions
            ? m
            : {
                ...m,
                actions: m.actions.map((a) =>
                  executedIds.has(a.id) ? { ...a, status: 'executed' } : a,
                ),
              },
        ),
      );
    }
  };

  const handleDismissAllPendingActions = (msgId: string, pendingList: AiAssistantAction[]) => {
    if (pendingList.length === 0) return;
    const idSet = new Set(pendingList.map((a) => a.id));
    setMessages((prev) =>
      prev.map((m) =>
        m.id !== msgId || !m.actions
          ? m
          : {
              ...m,
              actions: m.actions.map((a) =>
                idSet.has(a.id) ? { ...a, status: 'dismissed' } : a,
              ),
            },
      ),
    );
  };

  const fillPromptDraft = (template: string) => {
    setQuestion(template);
    setTimeout(() => chatInputRef.current?.focus(), 20);
  };

  const apiReady = hasAiApiKey(aiConfig);

  return (
    <div
      className={`modal-backdrop ai-drawer-backdrop ai-transition-${transitionPhase}`}
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <aside
        className={`ai-drawer ai-transition-${transitionPhase} ${isDraggingFile ? 'dragging-file' : ''}`}
        onClick={(e) => e.stopPropagation()}
        onPaste={handlePaste}
        onDragOver={(e) => {
          e.preventDefault();
          if (tab === 'chat') setIsDraggingFile(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setIsDraggingFile(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingFile(false);
          if (tab === 'chat' && e.dataTransfer.files?.length) {
            handleAttachFiles(e.dataTransfer.files);
          }
        }}
        aria-label="AI 日程与课表助手"
      >
        <div className="detail-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 500, minWidth: 0 }}>
            {tab === 'config' ? (
              <>
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  onClick={() => setTab('chat')}
                  aria-label="返回对话"
                  title="返回对话"
                >
                  <ArrowLeft size={16} />
                </button>
                <span>模型与 API 设置</span>
              </>
            ) : (
              <>
                <span className="ai-header-title">AI 助手</span>
                {apiReady && quickChatModels.length > 0 && (
                  <select
                    className="ai-header-model-select"
                    value={aiConfig.model}
                    onChange={(e) => {
                      if (sending) cancelActiveRequest(false);
                      const next = { ...aiConfig, model: e.target.value };
                      onUpdateAiConfig(next);
                      setDraftConfig(next);
                    }}
                    aria-label="快速切换 AI 模型"
                    title="点击快速切换模型"
                  >
                    {quickChatModels.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            {tab === 'chat' && (messages.length > 0 || sending) && (
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => {
                  cancelActiveRequest(false);
                  setMessages([]);
                  clearAiChatHistory(chatScopeId);
                }}
                title="新对话"
                aria-label="清空对话"
              >
                <Trash2 size={15} />
              </button>
            )}
            {tab === 'chat' && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => setTab('config')}
                title="模型与 API 设置"
                aria-label="模型与 API 设置"
              >
                <Settings size={18} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              aria-label="关闭 AI 助手"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {tab === 'chat' ? (
          <>
            <div ref={chatScrollRef} className="ai-chat-scroll">
              {messages.length === 0 && (
                <div className="ai-welcome">
                  <GeminiStarIcon size={36} variant="gemini" />
                  <h2>今天想安排什么？</h2>
                  <div className="ai-suggestions">
                    {AI_QUICK_ACTIONS.map(({ label, icon: Icon, prompt, draft }) => (
                      <button
                        key={label}
                        type="button"
                        disabled={sending || readingFiles}
                        onClick={() => draft || attachments.length ? fillPromptDraft(prompt) : sendQuestion(prompt)}
                      >
                        <Icon size={16} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="ai-chat-list">
                {messages.map((m) => (
                  <div key={m.id} className={`ai-bubble ${m.role}`}>
                    {m.images && m.images.length > 0 && (
                      <div className="ai-bubble-images">
                        {m.images.map((src, idx) => (
                          <img
                            key={idx}
                            src={src}
                            alt={`上传图片 ${idx + 1}`}
                            className="ai-bubble-img"
                          />
                        ))}
                      </div>
                    )}
                    <div className="ai-bubble-text">
                      {m.role === 'assistant' ? (
                        <AiMessageContent text={m.content} />
                      ) : (
                        m.content
                      )}
                    </div>

                    {m.role === 'assistant' && m.actions && m.actions.length > 0 && (() => {
                      const pendingActions = m.actions.filter(
                        (a) =>
                          a.status === 'pending' &&
                          a.kind !== 'batch_import_exams' &&
                          a.kind !== 'batch_import_courses',
                      );
                      const allCreate =
                        pendingActions.length > 0 &&
                        pendingActions.every((a) => a.kind === 'create_task');
                      return (
                      <div className="ai-action-list">
                        {pendingActions.length >= 2 && (
                          <div className="ai-action-batch-bar">
                            <span className="ai-action-batch-count">
                              共 {pendingActions.length} 项待执行
                            </span>
                            <div className="ai-action-batch-btns">
                              <button
                                type="button"
                                className="btn-text"
                                style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                onClick={() =>
                                  handleDismissAllPendingActions(m.id, pendingActions)
                                }
                              >
                                全部取消
                              </button>
                              <button
                                type="button"
                                className="btn-primary"
                                style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                onClick={() =>
                                  handleConfirmAllPendingActions(m.id, pendingActions)
                                }
                              >
                                <Check size={13} />
                                {allCreate ? '一键全部导入' : '一键全部执行'}
                              </button>
                            </div>
                          </div>
                        )}
                        {m.actions.map((act) => {
                          if (act.kind === 'reschedule_course') {
                            const conflict =
                              act.status === 'pending'
                                ? checkRescheduleConflicts(act, data)
                                : null;
                            const srcWd = WEEKDAY_NAMES_MON[(act.sourceDayOfWeek - 1) % 7];
                            const tgtWd = act.targetDayOfWeek
                              ? WEEKDAY_NAMES_MON[(act.targetDayOfWeek - 1) % 7]
                              : '';
                            const modeLabel =
                              act.mode === 'permanent'
                                ? '整门课调课'
                                : act.mode === 'cancel_occurrence'
                                  ? '单次停课'
                                  : '单次调课';

                            return (
                              <div
                                key={act.id}
                                className={`ai-action-card ${act.status}`}
                              >
                                <div className="ai-action-head">
                                  <span className="ai-action-tag reschedule">
                                    <CalendarClock size={12} />
                                    {modeLabel}
                                  </span>
                                  <strong className="ai-action-title">{act.courseName}</strong>
                                </div>

                                <div className="ai-action-route">
                                  <div className="ai-route-box">
                                    <span className="ai-route-label">原时段</span>
                                    <span className="ai-route-val">
                                      {act.sourceWeek ? `第${act.sourceWeek}周 ` : ''}
                                      {srcWd}
                                      {act.sourceDate ? ` (${act.sourceDate.slice(5)})` : ''} · 第
                                      {act.sourceStartPeriod}-{act.sourceEndPeriod}节
                                    </span>
                                  </div>
                                  {act.mode !== 'cancel_occurrence' && (
                                    <>
                                      <ArrowRight size={14} className="ai-route-arrow" />
                                      <div className="ai-route-box target">
                                        <span className="ai-route-label">调至</span>
                                        <span className="ai-route-val">
                                          {act.targetWeek ? `第${act.targetWeek}周 ` : ''}
                                          {tgtWd}
                                          {act.targetDate ? ` (${act.targetDate.slice(5)})` : ''} · 第
                                          {act.targetStartPeriod}-{act.targetEndPeriod}节
                                          {act.newLocation ? ` · ${act.newLocation}` : ''}
                                        </span>
                                      </div>
                                    </>
                                  )}
                                </div>

                                {act.status === 'pending' && conflict && (
                                  <div
                                    className={`ai-conflict-bar ${
                                      conflict.hasConflict ? 'has-conflict' : 'ok'
                                    }`}
                                  >
                                    {conflict.hasConflict ? (
                                      <>
                                        <div className="ai-conflict-head">
                                          <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                                          <span>
                                            冲突预警：目标时段已有{' '}
                                            {[
                                              ...conflict.courseConflicts.map((c) => c.detail),
                                              ...conflict.taskConflicts.map((t) => t.detail),
                                            ].join('；')}
                                          </span>
                                        </div>
                                        {conflict.freeSlots.length > 0 && (
                                          <div className="ai-free-slots">
                                            <span>点选改到当天空闲时段：</span>
                                            {conflict.freeSlots.map((slot) => (
                                              <button
                                                key={`${slot.startPeriod}-${slot.endPeriod}`}
                                                type="button"
                                                className="ai-free-slot-btn"
                                                onClick={() =>
                                                  updateMessageAction(m.id, act.id, (prev) =>
                                                    prev.kind === 'reschedule_course'
                                                      ? {
                                                          ...prev,
                                                          targetStartPeriod: slot.startPeriod,
                                                          targetEndPeriod: slot.endPeriod,
                                                        }
                                                      : prev,
                                                  )
                                                }
                                              >
                                                {slot.label} ({slot.timeText})
                                              </button>
                                            ))}
                                          </div>
                                        )}
                                      </>
                                    ) : (
                                      <div className="ai-conflict-head">
                                        <CheckCircle2 size={13} style={{ flexShrink: 0 }} />
                                        <span>
                                          {act.mode === 'cancel_occurrence'
                                            ? '仅取消本次课程，不影响其他周次排课'
                                            : '冲突检查通过：目标时段空闲，无课程或考试撞车'}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                )}

                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已完成调课并同步
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className={`btn-primary ${
                                          conflict?.hasConflict ? 'btn-warn-confirm' : ''
                                        }`}
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        {conflict?.hasConflict
                                          ? '仍强制调课'
                                          : act.mode === 'cancel_occurrence'
                                            ? '确认单次停课'
                                            : '确认执行调课'}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          // Batch Import Exams Card
                          if (act.kind === 'batch_import_exams') {
                            const selectedCnt = act.exams.filter((e) => e.selected).length;
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag exam">
                                    <GraduationCap size={12} />
                                    批量导入考试
                                  </span>
                                  <strong className="ai-action-title">{act.label}</strong>
                                  {act.status === 'pending' && act.exams.length > 1 && (
                                    <button
                                      type="button"
                                      className="agenda-week-link"
                                      style={{ marginLeft: 'auto' }}
                                      onClick={() => {
                                        const allOn = selectedCnt === act.exams.length;
                                        updateMessageAction(m.id, act.id, (prev) =>
                                          prev.kind === 'batch_import_exams'
                                            ? {
                                                ...prev,
                                                exams: prev.exams.map((ex) => ({
                                                  ...ex,
                                                  selected: !allOn,
                                                })),
                                              }
                                            : prev,
                                        );
                                      }}
                                    >
                                      {selectedCnt === act.exams.length ? '全不选' : '全选'}
                                    </button>
                                  )}
                                </div>

                                <div className="ai-batch-list">
                                  {act.exams.map((ex) => (
                                    <label key={ex.id} className="ai-batch-row">
                                      <input
                                        type="checkbox"
                                        checked={ex.selected}
                                        disabled={act.status !== 'pending'}
                                        onChange={(e) =>
                                          updateMessageAction(m.id, act.id, (prev) =>
                                            prev.kind === 'batch_import_exams'
                                              ? {
                                                  ...prev,
                                                  exams: prev.exams.map((item) =>
                                                    item.id === ex.id
                                                      ? { ...item, selected: e.target.checked }
                                                      : item,
                                                  ),
                                                }
                                              : prev,
                                          )
                                        }
                                      />
                                      <div className="ai-batch-row-main">
                                        <div className="ai-batch-row-top">
                                          <span className="ai-batch-name">{ex.courseName}</span>
                                          {ex.sourceSheet && (
                                            <span className="ai-batch-sheet">{ex.sourceSheet}</span>
                                          )}
                                        </div>
                                        <div className="ai-batch-row-sub">
                                          {ex.startDate && ex.examDate ? (
                                            <span>
                                              限时窗口：{ex.startDate}
                                              {ex.startTime ? ` ${ex.startTime}` : ''} → {ex.examDate}
                                              {ex.endTime ? ` ${ex.endTime}` : ''}
                                            </span>
                                          ) : (
                                            <>
                                              <span>
                                                {ex.examDate || '日期待定'}
                                                {ex.weekNumber ? ` (第${ex.weekNumber}周` : ''}
                                                {ex.dayOfWeek
                                                  ? ` ${WEEKDAY_NAMES_MON[ex.dayOfWeek - 1]}`
                                                  : ''}
                                                {ex.weekNumber ? ')' : ''}
                                              </span>
                                              {ex.startTime && (
                                                <span>
                                                  {ex.startTime}
                                                  {ex.endTime ? `-${ex.endTime}` : ''}
                                                </span>
                                              )}
                                            </>
                                          )}
                                          {ex.location && (
                                            <span>
                                              <MapPin size={10} /> {ex.location}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </label>
                                  ))}
                                </div>

                                {act.status === 'pending' && (
                                  <label className="ai-exam-review-toggle">
                                    <input
                                      type="checkbox"
                                      checked={act.addReviewDaysBefore > 0}
                                      onChange={(e) =>
                                        updateMessageAction(m.id, act.id, (prev) =>
                                          prev.kind === 'batch_import_exams'
                                            ? {
                                                ...prev,
                                                addReviewDaysBefore: e.target.checked ? 3 : 0,
                                              }
                                            : prev,
                                        )
                                      }
                                    />
                                    <span>同时提前 3 天自动生成「考前复习」提醒</span>
                                  </label>
                                )}

                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已导入 {selectedCnt} 场考试到日程与月历
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        disabled={selectedCnt === 0}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        一键导入 {selectedCnt} 场考试
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          // Batch Import Courses Card
                          if (act.kind === 'batch_import_courses') {
                            const selectedCnt = act.courses.filter((c) => c.selected).length;
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag reschedule">
                                    <BookOpen size={12} />
                                    批量导入排课
                                  </span>
                                  <strong className="ai-action-title">{act.label}</strong>
                                  {act.status === 'pending' && act.courses.length > 1 && (
                                    <button
                                      type="button"
                                      className="agenda-week-link"
                                      style={{ marginLeft: 'auto' }}
                                      onClick={() => {
                                        const allOn = selectedCnt === act.courses.length;
                                        updateMessageAction(m.id, act.id, (prev) =>
                                          prev.kind === 'batch_import_courses'
                                            ? {
                                                ...prev,
                                                courses: prev.courses.map((co) => ({
                                                  ...co,
                                                  selected: !allOn,
                                                })),
                                              }
                                            : prev,
                                        );
                                      }}
                                    >
                                      {selectedCnt === act.courses.length ? '全不选' : '全选'}
                                    </button>
                                  )}
                                </div>

                                <div className="ai-batch-list">
                                  {act.courses.map((co) => (
                                    <label key={co.id} className="ai-batch-row">
                                      <input
                                        type="checkbox"
                                        checked={co.selected}
                                        disabled={act.status !== 'pending'}
                                        onChange={(e) =>
                                          updateMessageAction(m.id, act.id, (prev) =>
                                            prev.kind === 'batch_import_courses'
                                              ? {
                                                  ...prev,
                                                  courses: prev.courses.map((item) =>
                                                    item.id === co.id
                                                      ? { ...item, selected: e.target.checked }
                                                      : item,
                                                  ),
                                                }
                                              : prev,
                                          )
                                        }
                                      />
                                      <div className="ai-batch-row-main">
                                        <div className="ai-batch-row-top">
                                          <span className="ai-batch-name">{co.name}</span>
                                          {co.duplicateHint && (
                                            <span className="ai-batch-sheet">{co.duplicateHint}</span>
                                          )}
                                          {!co.duplicateHint && co.notes && (
                                            <span className="ai-batch-sheet">{co.notes}</span>
                                          )}
                                        </div>
                                        <div className="ai-batch-row-sub">
                                          <span>
                                            {WEEKDAY_NAMES_MON[(co.dayOfWeek - 1) % 7]} 第
                                            {co.startPeriod}-{co.endPeriod}节
                                          </span>
                                          <span>
                                            {co.weeks && co.weeks.length > 0
                                              ? co.weeks.length <= 5
                                                ? `第${co.weeks.join(',')}周`
                                                : `${co.startWeek}-${co.endWeek}周(${co.weeks.length}周)`
                                              : `${
                                                  co.startWeek === co.endWeek
                                                    ? `第${co.startWeek}周`
                                                    : `${co.startWeek}-${co.endWeek}周`
                                                }${co.weekType === 'odd' ? '(单)' : co.weekType === 'even' ? '(双)' : ''}`}
                                          </span>
                                          {co.location && (
                                            <span>
                                              <MapPin size={10} /> {co.location}
                                            </span>
                                          )}
                                          {co.teacher && <span>{co.teacher}</span>}
                                        </div>
                                      </div>
                                    </label>
                                  ))}
                                </div>

                                {act.detectedPeriods && act.detectedPeriods.length > 0 && (
                                  <div className="ai-action-notes" style={{ fontSize: 11.5 }}>
                                    同步学校作息：共 {act.detectedPeriods.length} 节（第 1 节{' '}
                                    {act.detectedPeriods[0].start}-{act.detectedPeriods[0].end}）
                                  </div>
                                )}

                                {act.status === 'pending' && data.courses.length > 0 && (
                                  <label className="ai-exam-review-toggle">
                                    <input
                                      type="checkbox"
                                      checked={act.replaceAll}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        updateMessageAction(m.id, act.id, (prev) =>
                                          prev.kind === 'batch_import_courses'
                                            ? {
                                                ...prev,
                                                replaceAll: checked,
                                                courses: checked
                                                  ? prev.courses.map((co) => ({
                                                      ...co,
                                                      selected: true,
                                                    }))
                                                  : prev.courses.map((co) => ({
                                                      ...co,
                                                      selected: !co.duplicateHint,
                                                    })),
                                              }
                                            : prev,
                                        );
                                      }}
                                    />
                                    <span>替换现有课表（不勾选则追加并跳过已有重复课）</span>
                                  </label>
                                )}

                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      {act.replaceAll ? '已替换导入' : '已导入'} {selectedCnt} 条排课
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        disabled={selectedCnt === 0}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        {act.replaceAll
                                          ? `覆盖导入 ${selectedCnt} 条排课`
                                          : `一键导入 ${selectedCnt} 条排课`}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          if (act.kind === 'update_task') {
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag edit">
                                    <Pencil size={12} />
                                    修改任务 / 考试
                                  </span>
                                  <strong className="ai-action-title">{act.originalTitle}</strong>
                                </div>
                                <ul className="ai-diff-list">
                                  {act.summaryLines.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已更新并同步
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        确认修改
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          if (act.kind === 'delete_task') {
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag danger">
                                    <Trash2 size={12} />
                                    删除任务 / 考试
                                  </span>
                                  <strong className="ai-action-title">{act.taskTitle}</strong>
                                </div>
                                {act.detailHint && (
                                  <div className="ai-action-notes">{act.detailHint}</div>
                                )}
                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已删除
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        保留
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary btn-danger-fill"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Trash2 size={12} />
                                        确认删除
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          if (act.kind === 'update_course') {
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag edit">
                                    <BookOpen size={12} />
                                    修改课程信息
                                  </span>
                                  <strong className="ai-action-title">《{act.originalName}》</strong>
                                </div>
                                <ul className="ai-diff-list">
                                  {act.summaryLines.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已更新课表
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        确认修改
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          if (act.kind === 'delete_course') {
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag danger">
                                    <Trash2 size={12} />
                                    {act.mode === 'remove_weeks' ? '删指定周课程' : '删除整门课程'}
                                  </span>
                                  <strong className="ai-action-title">《{act.courseName}》</strong>
                                </div>
                                <div className="ai-action-notes">
                                  {act.detailHint}
                                  {act.mode === 'remove_weeks' && act.removeWeeks
                                    ? ` · 仅移出第 ${act.removeWeeks.join(', ')} 周`
                                    : ''}
                                </div>
                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已执行删除
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        保留
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary btn-danger-fill"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Trash2 size={12} />
                                        确认删除
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          if (act.kind === 'manage_list') {
                            const opLabel =
                              act.operation === 'create'
                                ? '新建列表'
                                : act.operation === 'delete'
                                  ? '删除列表'
                                  : '修改列表';
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span
                                    className={`ai-action-tag ${
                                      act.operation === 'delete' ? 'danger' : 'edit'
                                    }`}
                                  >
                                    <Folder size={12} />
                                    {opLabel}
                                  </span>
                                  <strong className="ai-action-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    {act.color && (
                                      <span
                                        className="list-dot"
                                        style={{ width: 9, height: 9, background: act.color }}
                                      />
                                    )}
                                    {act.operation === 'update' && act.originalName && act.name && act.originalName !== act.name
                                      ? `${act.originalName} → ${act.name}`
                                      : act.name || act.originalName}
                                  </strong>
                                </div>
                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已完成列表操作
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className={`btn-primary ${act.operation === 'delete' ? 'btn-danger-fill' : ''}`}
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        确认{opLabel}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          if (act.kind === 'update_timetable_settings') {
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag pref">
                                    <CalendarCog size={12} />
                                    更新学期与作息设置
                                  </span>
                                </div>
                                <ul className="ai-diff-list">
                                  {act.summaryLines.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已更新学期与作息
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        确认应用
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          if (act.kind === 'update_app_preference') {
                            return (
                              <div key={act.id} className={`ai-action-card ${act.status}`}>
                                <div className="ai-action-head">
                                  <span className="ai-action-tag pref">
                                    <Palette size={12} />
                                    修改外观与偏好
                                  </span>
                                </div>
                                <ul className="ai-diff-list">
                                  {act.summaryLines.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                                <div className="ai-action-foot">
                                  {act.status === 'executed' ? (
                                    <span className="ai-action-done">
                                      <CheckCircle2 size={13} />
                                      已应用设置
                                    </span>
                                  ) : act.status === 'dismissed' ? (
                                    <span className="ai-action-dismissed">已取消</span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-text"
                                        style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                        onClick={() => handleDismissAction(m.id, act.id)}
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-primary"
                                        style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                        onClick={() => handleConfirmAction(m.id, act)}
                                      >
                                        <Check size={13} />
                                        立即应用
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          // Create task / exam card
                          const taskConflict =
                            act.status === 'pending'
                              ? checkCreateTaskConflicts(act, data)
                              : null;

                          return (
                            <div key={act.id} className={`ai-action-card ${act.status}`}>
                              <div className="ai-action-head">
                                <span
                                  className={`ai-action-tag ${act.isExam ? 'exam' : 'task'}`}
                                >
                                  {act.isExam ? (
                                    <GraduationCap size={12} />
                                  ) : (
                                    <ListPlus size={12} />
                                  )}
                                  {act.startDate && act.dueDate
                                    ? act.isExam
                                      ? '限时窗口考试'
                                      : '限时窗口任务'
                                    : act.isExam
                                      ? '添加考试'
                                      : '添加任务'}
                                </span>
                                <strong className="ai-action-title">{act.title}</strong>
                                {act.status === 'pending' && (
                                  <button
                                    type="button"
                                    className="icon-btn icon-btn-sm"
                                    style={{ marginLeft: 'auto', width: 24, height: 24 }}
                                    onClick={() =>
                                      updateMessageAction(m.id, act.id, (prev) =>
                                        prev.kind === 'create_task'
                                          ? { ...prev, isStarred: !prev.isStarred }
                                          : prev,
                                      )
                                    }
                                    title={act.isStarred ? '取消星标' : '加星标'}
                                  >
                                    <Star
                                      size={14}
                                      fill={act.isStarred ? '#E37400' : 'none'}
                                      color={act.isStarred ? '#E37400' : 'var(--text-muted)'}
                                    />
                                  </button>
                                )}
                              </div>

                              <div className="ai-task-meta">
                                {act.startDate && act.dueDate ? (
                                  <span className="meta-pill window-pill win-open">
                                    开放窗口：{act.startDate}
                                    {act.startTime ? ` ${act.startTime}` : ''} → {act.dueDate}
                                    {act.dueTime ? ` ${act.dueTime}` : ''}
                                  </span>
                                ) : (
                                  act.dueDate && (
                                    <span className="meta-pill today">
                                      {act.dueDate}
                                      {act.dueTime
                                        ? ` ${act.dueTime}${act.endTime ? `-${act.endTime}` : ''}`
                                        : ''}
                                    </span>
                                  )
                                )}
                                {act.location && (
                                  <span className="meta-pill subtle">
                                    <MapPin size={10} /> {act.location}
                                  </span>
                                )}
                                {act.listNameHint && (
                                  <span className="meta-pill subtle">
                                    列表：{act.listNameHint}
                                  </span>
                                )}
                                {act.repeatRule !== 'none' && (
                                  <span className="meta-pill subtle">
                                    {REPEAT_LABELS[act.repeatRule]}
                                  </span>
                                )}
                              </div>

                              {act.notes && (
                                <div className="ai-action-notes">{act.notes}</div>
                              )}

                              {act.subtasks && act.subtasks.length > 0 && (
                                <ul className="ai-action-subtasks">
                                  {act.subtasks.map((st, idx) => (
                                    <li key={idx}>{st}</li>
                                  ))}
                                </ul>
                              )}

                              {act.isExam && act.dueDate && act.status === 'pending' && (
                                <label className="ai-exam-review-toggle">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(act.addReviewDaysBefore && act.addReviewDaysBefore > 0)}
                                    onChange={(e) =>
                                      updateMessageAction(m.id, act.id, (prev) =>
                                        prev.kind === 'create_task'
                                          ? {
                                              ...prev,
                                              addReviewDaysBefore: e.target.checked ? 3 : 0,
                                            }
                                          : prev,
                                      )
                                    }
                                  />
                                  <span>同时提前 3 天生成「考前复习」提醒</span>
                                </label>
                              )}

                              {act.status === 'pending' && taskConflict?.hasConflict && (
                                <div className="ai-conflict-bar has-conflict">
                                  <div className="ai-conflict-head">
                                    <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                                    <span>时间提醒：{taskConflict.items.join('；')}</span>
                                  </div>
                                </div>
                              )}

                              <div className="ai-action-foot">
                                {act.status === 'executed' ? (
                                  <span className="ai-action-done">
                                    <CheckCircle2 size={13} />
                                    已添加到日程与月历
                                  </span>
                                ) : act.status === 'dismissed' ? (
                                  <span className="ai-action-dismissed">已取消</span>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="btn-text"
                                      style={{ height: 28, fontSize: 12, padding: '0 8px' }}
                                      onClick={() => handleDismissAction(m.id, act.id)}
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-primary"
                                      style={{ height: 28, fontSize: 12, padding: '0 12px' }}
                                      onClick={() => handleConfirmAction(m.id, act)}
                                    >
                                      <Check size={13} />
                                      {act.isExam ? '一键添加考试' : '一键添加任务'}
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      );
                    })()}

                    {m.role === 'assistant' && m.source && (
                      <div className="ai-bubble-foot">
                        <span>
                          {m.source === 'ai'
                            ? `AI · ${aiConfig.model}`
                            : m.source === 'error'
                              ? '请求未完成'
                              : '本地即时读取课表与任务'}
                        </span>
                        <button
                          type="button"
                          className="ai-copy-btn"
                          onClick={() => void handleCopyMessage(m.id, m.content)}
                          aria-label="复制回复"
                          title="复制回复"
                        >
                          {copiedMsgId === m.id ? <Check size={12} /> : <Copy size={12} />}
                          <span>{copiedMsgId === m.id ? '已复制' : '复制'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {sending && (
                  <div className="ai-bubble assistant">
                    {streamingText ? (
                      <div className="ai-bubble-text">
                        <AiMessageContent text={streamingText} />
                      </div>
                    ) : (
                      <div className="ai-bubble-text" style={{ color: 'var(--text-muted)' }}>
                        {streamingReasoning ? '模型推理中…' : '思考中…'}
                        {elapsedSec >= 3 ? ` ${elapsedSec}s` : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {attachments.length > 0 && (() => {
              const firstQualityWarn = attachments
                .map((att) =>
                  att.doc.imageMeta
                    ? detectImageQualityWarning(
                        att.doc.imageMeta.width,
                        att.doc.imageMeta.height,
                        att.doc.imageMeta.byteSize,
                      )
                    : null,
                )
                .find(Boolean);
              return (
                <>
                  {firstQualityWarn && (
                    <div className="ai-attach-warn" role="status">
                      <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                      <span>{firstQualityWarn}</span>
                    </div>
                  )}
                  <div className="ai-attach-strip">
                    {attachments.map((att) => {
                      const hasWarn = Boolean(
                        att.doc.imageMeta &&
                          detectImageQualityWarning(
                            att.doc.imageMeta.width,
                            att.doc.imageMeta.height,
                            att.doc.imageMeta.byteSize,
                          ),
                      );
                      return (
                        <div
                          key={att.id}
                          className={`ai-attach-pill${hasWarn ? ' is-warning' : ''}`}
                          title={att.summaryBadge}
                        >
                          {att.doc.imageDataUrl ? (
                            <img
                              src={att.doc.imageDataUrl}
                              alt={att.fileName}
                              className="ai-attach-thumb"
                            />
                          ) : (
                            <FileSpreadsheet size={14} color="var(--primary)" style={{ flexShrink: 0 }} />
                          )}
                          <div className="ai-attach-info">
                            <span className="ai-attach-name">{att.fileName}</span>
                            <span className="ai-attach-badge">{att.summaryBadge}</span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            style={{ width: 20, height: 20 }}
                            onClick={() =>
                              setAttachments((prev) => prev.filter((x) => x.id !== att.id))
                            }
                            aria-label={`移除附件 ${att.fileName}`}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </>
              );
            })()}

            {messages.length > 0 && (
              <div className="ai-quick-strip" role="toolbar" aria-label="快捷指令">
                {AI_QUICK_ACTIONS.map(({ label, icon: Icon, prompt, draft }) => (
                  <button
                    key={label}
                    type="button"
                    className="ai-quick-chip"
                    disabled={sending || readingFiles}
                    onClick={() => draft || attachments.length ? fillPromptDraft(prompt) : sendQuestion(prompt)}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            )}

            <form
              className="ai-chat-input-bar"
              onSubmit={(e) => {
                e.preventDefault();
                sendQuestion(question);
              }}
            >
              <button
                type="button"
                className={`icon-btn ai-attach-btn ${attachments.length > 0 ? 'has-files' : ''}`}
                style={{ width: 36, height: 36, flexShrink: 0 }}
                onClick={() => chatFileInputRef.current?.click()}
                disabled={sending || readingFiles}
                title="上传考试安排表 / 课表 / PDF / Word / 相册截图（也可直接拖入聊天窗）"
                aria-label="上传文件"
              >
                <Paperclip size={16} />
              </button>
              <button
                type="button"
                className="ai-raw-img-btn"
                onClick={() => chatRawImageInputRef.current?.click()}
                disabled={sending || readingFiles}
                title="从文件管理导入未压缩原图（绕过手机相册压缩，支持超长截屏自动分块识图）"
                aria-label="导入原图"
              >
                <ImagePlus size={14} />
                <span>原图</span>
              </button>
              <input
                ref={chatFileInputRef}
                type="file"
                multiple
                accept=".xlsx,.xls,.pdf,.docx,.csv,.tsv,.txt,.html,.htm,image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const files = e.target.files;
                  handleAttachFiles(files);
                  e.target.value = '';
                }}
              />
              <input
                ref={chatRawImageInputRef}
                type="file"
                multiple
                accept=".png,.jpg,.jpeg,.webp,.bmp,.gif,.heic,application/octet-stream"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const files = Array.from(e.target.files || []).filter(
                    (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif|heic)$/i.test(f.name),
                  );
                  if (files.length > 0) {
                    void handleAttachFiles(files);
                  } else if (e.target.files && e.target.files.length > 0) {
                    setMessages((prev) => [
                      ...prev,
                      {
                        id: generateId(),
                        role: 'assistant',
                        content: '请选择 PNG / JPG / WebP 等图片原文件。',
                        createdAt: nowIso(),
                        source: 'local',
                      },
                    ]);
                  }
                  e.target.value = '';
                }}
              />
              <input
                ref={chatInputRef}
                type="text"
                className="field-control"
                aria-label="消息"
                placeholder={readingFiles ? '正在读取文件…' : attachments.length ? '补充说明或直接发送' : '提问或添加任务'}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={sending || readingFiles}
              />
              {sending ? (
                <button
                  type="button"
                  className="btn-tonal ai-stop-btn"
                  style={{ width: 40, height: 40, padding: 0, flexShrink: 0 }}
                  onClick={() => cancelActiveRequest(true)}
                  aria-label="停止生成"
                  title="停止"
                >
                  <Square size={14} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn-primary"
                  style={{ width: 40, height: 40, padding: 0, flexShrink: 0 }}
                  disabled={(!question.trim() && attachments.length === 0) || readingFiles}
                  aria-label="发送"
                >
                  <Send size={16} />
                </button>
              )}
            </form>
          </>
        ) : (
          <AiConfigPanel
            draftConfig={draftConfig}
            setDraftConfig={setDraftConfig}
            remoteModels={remoteModels}
            setRemoteModels={setRemoteModels}
            cloudUserEmail={cloudUserEmail}
            onUpdateAiConfig={onUpdateAiConfig}
          />
        )}
      </aside>
    </div>
  );
}
