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
  CloudDownload,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Folder,
  GraduationCap,
  KeyRound,
  ListPlus,
  MapPin,
  Palette,
  Paperclip,
  Pencil,
  RefreshCw,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  REPEAT_LABELS,
  WEEKDAY_NAMES_MON,
  type AiAssistantAction,
  type AiBatchCoursesAction,
  type AiBatchExamsAction,
  type AiChatMessage,
  type AiConfig,
  type AiCreateTaskAction,
  type AiRescheduleCourseAction,
  type AppDataSnapshot,
} from '../types';
import {
  AI_PROVIDER_PRESETS,
  askAiAssistantWithAttachments,
  buildChatFileAttachment,
  fetchAvailableAiModels,
  hasAiApiKey,
  testAiConnection,
  type ChatFileAttachment,
} from '../services/aiService';
import { extractDocumentContent } from '../utils/documentExtractor';
import {
  checkCreateTaskConflicts,
  checkRescheduleConflicts,
} from '../utils/aiActions';
import { generateId, nowIso } from '../utils/id';
import type { MobileDockMode } from '../utils/dockMode';
import { APP_VERSION } from '../utils/version';
import type { AiTransitionPhase } from './AiTransitionOverlay';
import { DockModePicker } from './DockModePicker';
import { GeminiStarIcon } from './GeminiStarIcon';

interface AiAssistantDrawerProps {
  open: boolean;
  transitionPhase?: AiTransitionPhase;
  initialTab?: 'chat' | 'config';
  data: AppDataSnapshot;
  aiConfig: AiConfig;
  cloudUserEmail?: string | null;
  mobileDockMode: MobileDockMode;
  onChangeMobileDockMode: (mode: MobileDockMode) => void;
  onUpdateAiConfig: (next: AiConfig) => Promise<{ synced: boolean; error?: string }>;
  onRefreshNextPlan: () => Promise<void>;
  onExecuteReschedule: (action: AiRescheduleCourseAction) => boolean;
  onExecuteCreateTask: (action: AiCreateTaskAction) => boolean;
  onExecuteCreateTasksBatch: (actions: AiCreateTaskAction[]) => boolean;
  onExecuteBatchExams: (action: AiBatchExamsAction) => boolean;
  onExecuteBatchCourses: (action: AiBatchCoursesAction) => boolean;
  onExecuteAction: (action: AiAssistantAction) => boolean;
  onClose: () => void;
}

function renderSimpleBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={i} className="ai-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function AiAssistantDrawer({
  open,
  transitionPhase = 'open',
  initialTab = 'chat',
  data,
  aiConfig,
  cloudUserEmail,
  mobileDockMode,
  onChangeMobileDockMode,
  onUpdateAiConfig,
  onRefreshNextPlan,
  onExecuteReschedule,
  onExecuteCreateTask,
  onExecuteCreateTasksBatch,
  onExecuteBatchExams,
  onExecuteBatchCourses,
  onExecuteAction,
  onClose,
}: AiAssistantDrawerProps) {
  const [tab, setTab] = useState<'chat' | 'config'>(initialTab);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [attachments, setAttachments] = useState<ChatFileAttachment[]>([]);
  const [readingFiles, setReadingFiles] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Config form local copy
  const [draftConfig, setDraftConfig] = useState<AiConfig>(aiConfig);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [configFeedback, setConfigFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setDraftConfig(aiConfig);
      setConfigFeedback(null);
    }
  }, [open, initialTab, aiConfig]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el && tab === 'chat') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, sending, tab]);

  const currentPreset = useMemo(
    () => AI_PROVIDER_PRESETS.find((p) => p.id === draftConfig.providerId) || AI_PROVIDER_PRESETS[0],
    [draftConfig.providerId],
  );

  // Merge preset models + remotely fetched models + current custom model
  const selectableModels = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of currentPreset.models) {
      map.set(m.id, m.label);
    }
    for (const id of remoteModels) {
      if (!map.has(id)) map.set(id, id);
    }
    if (draftConfig.model.trim() && !map.has(draftConfig.model.trim())) {
      map.set(draftConfig.model.trim(), `${draftConfig.model.trim()} (当前自定义)`);
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [currentPreset, remoteModels, draftConfig.model]);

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
    setSending(true);

    try {
      const reply = await askAiAssistantWithAttachments(
        aiConfig,
        data,
        nextHistory,
        q,
        currentAttachments,
      );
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
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          content: `请求失败：${err instanceof Error ? err.message : '请检查网络与 API 配置'}`,
          createdAt: nowIso(),
          source: 'local',
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const applyPreset = (presetId: string) => {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setRemoteModels([]);
    setDraftConfig((prev) => ({
      ...prev,
      providerId: preset.id,
      baseUrl: preset.baseUrl || prev.baseUrl,
      model: preset.defaultModel || prev.model,
    }));
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setConfigFeedback(null);
    try {
      const list = await fetchAvailableAiModels(draftConfig);
      setRemoteModels(list);
      if (!draftConfig.model.trim() && list.length > 0) {
        setDraftConfig((prev) => ({ ...prev, model: list[0] }));
      }
      setConfigFeedback({
        type: 'success',
        text: `已成功拉取 ${list.length} 个可用模型，请在下方下拉框选择。`,
      });
    } catch (err) {
      setConfigFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '拉取模型列表失败',
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveConfig = async () => {
    const res = await onUpdateAiConfig(draftConfig);
    if (cloudUserEmail) {
      if (res.synced) {
        setConfigFeedback({
          type: 'success',
          text: `已保存并同步到云端账号（${cloudUserEmail}），同账号的手机与电脑将自动生效。`,
        });
      } else {
        setConfigFeedback({
          type: 'error',
          text: `已保存在本机，但云端同步失败：${res.error || '请检查网络连接后重新点击保存'}`,
        });
      }
    } else {
      setConfigFeedback({
        type: 'success',
        text: 'AI 配置已保存在本机（当前未登录云端账号；在手机和电脑登录同一邮箱后即可自动多端同步）。',
      });
    }
  };

  const handleTest = async () => {
    const saveRes = await onUpdateAiConfig(draftConfig);
    setTesting(true);
    setConfigFeedback(null);
    try {
      const res = await testAiConnection(draftConfig);
      const syncHint = cloudUserEmail
        ? saveRes.synced
          ? `（已同步至云端账号 ${cloudUserEmail}）`
          : `（本机已保存，云端同步失败：${saveRes.error || '网络异常'}）`
        : '（未登录云端账号，仅本机保存）';
      setConfigFeedback({ type: 'success', text: `连接测试通过！模型回复：${res}${syncHint}` });
      await onRefreshNextPlan();
    } catch (err) {
      setConfigFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '连接失败，请核对 URL / Model / Key',
      });
    } finally {
      setTesting(false);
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

  void onExecuteReschedule;
  void onExecuteBatchExams;
  void onExecuteBatchCourses;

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
                <GeminiStarIcon size={17} variant="gemini" style={{ flexShrink: 0 }} />
                <span>AI 助手</span>
                {apiReady && quickChatModels.length > 0 ? (
                  <select
                    className="ai-header-model-select"
                    value={aiConfig.model}
                    onChange={(e) => {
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
                ) : (
                  <button
                    type="button"
                    className="ai-mode-badge"
                    onClick={() => setTab('config')}
                    title="点击配置 AI API 密钥"
                  >
                    配置模型
                  </button>
                )}
              </>
            )}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            {tab === 'chat' && messages.length > 0 && (
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => setMessages([])}
                title="新对话"
                aria-label="清空对话"
              >
                <Trash2 size={15} />
              </button>
            )}
            <button
              type="button"
              className={`icon-btn icon-btn-sm ${tab === 'config' ? 'active' : ''}`}
              onClick={() => setTab((t) => (t === 'chat' ? 'config' : 'chat'))}
              title="模型与 API 设置"
              aria-label="模型与 API 设置"
            >
              <Settings size={16} />
            </button>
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
                <div className="ai-gemini-empty">
                  <div className="ai-gemini-hero">
                    <div className="ai-gemini-orb">
                      <GeminiStarIcon size={22} variant="gemini" />
                    </div>
                    <h3 className="ai-gemini-title">有什么可以帮你？</h3>
                    <p className="ai-gemini-sub">
                      一句话增删改任务、改考场、调课、管列表或切换外观，也支持直接传文件识图导入。
                    </p>
                  </div>

                  <div className="ai-starter-cards">
                    <button
                      type="button"
                      className="ai-starter-card"
                      onClick={() => chatFileInputRef.current?.click()}
                      disabled={readingFiles}
                    >
                      <span className="ai-starter-icon">
                        <Paperclip size={15} />
                      </span>
                      <span className="ai-starter-body">
                        <strong>上传或 Ctrl+V 粘贴截图 / 文件</strong>
                        <span>自动识图添加在线限时考试，或导入考试总表与课表</span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ai-starter-card"
                      onClick={() => fillPromptDraft('把明天的第3-4节调到下周四上午1-2节')}
                    >
                      <span className="ai-starter-icon">
                        <CalendarClock size={15} />
                      </span>
                      <span className="ai-starter-body">
                        <strong>智能调课并查冲突</strong>
                        <span>自动避开撞课并给出当天空闲节次</span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ai-starter-card"
                      onClick={() =>
                        fillPromptDraft('形势与政策网考，明天8点开始到30号23:59结束，在学习通完成')
                      }
                    >
                      <span className="ai-starter-icon">
                        <ListPlus size={15} />
                      </span>
                      <span className="ai-starter-body">
                        <strong>一句话记任务或限时考试</strong>
                        <span>支持普通日程与「开始~截止」限时窗口</span>
                      </span>
                    </button>
                  </div>

                  <div className="ai-quick-ask-section">
                    <span className="ai-quick-ask-label">常用快问</span>
                    <div className="ai-quick-ask-grid">
                      <button
                        type="button"
                        className="ai-quick-ask-btn"
                        disabled={sending}
                        onClick={() => sendQuestion('下一节课在什么时候？在哪个教室？')}
                      >
                        <BookOpen size={14} />
                        <span>下一节课</span>
                      </button>
                      <button
                        type="button"
                        className="ai-quick-ask-btn"
                        disabled={sending}
                        onClick={() => sendQuestion('明天有哪些课？分别在什么时间和教室？')}
                      >
                        <CalendarClock size={14} />
                        <span>明天什么课</span>
                      </button>
                      <button
                        type="button"
                        className="ai-quick-ask-btn"
                        disabled={sending}
                        onClick={() => sendQuestion('最近有哪些考试？分别在什么时间和考场？')}
                      >
                        <GraduationCap size={14} />
                        <span>考试什么时候</span>
                      </button>
                      <button
                        type="button"
                        className="ai-quick-ask-btn"
                        disabled={sending}
                        onClick={() => sendQuestion('我未来 7 天有哪些待办或限时任务？')}
                      >
                        <Sparkles size={14} />
                        <span>本周任务</span>
                      </button>
                    </div>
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
                    <div className="ai-bubble-text">{renderSimpleBold(m.content)}</div>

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
                        {m.source === 'ai' ? `AI · ${aiConfig.model}` : '本地即时读取课表与任务'}
                      </div>
                    )}
                  </div>
                ))}
                {sending && (
                  <div className="ai-bubble assistant">
                    <div className="ai-bubble-text" style={{ color: 'var(--text-muted)' }}>
                      正在结合你的课表与日程思考...
                    </div>
                  </div>
                )}
              </div>
            </div>

            {attachments.length > 0 && (
              <div className="ai-attach-strip">
                {attachments.map((att) => (
                  <div key={att.id} className="ai-attach-pill" title={att.summaryBadge}>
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
                style={{ width: 38, height: 38, flexShrink: 0 }}
                onClick={() => chatFileInputRef.current?.click()}
                disabled={sending || readingFiles}
                title="上传考试安排表 / 课表 / PDF / Word / 截图（也可直接拖入聊天窗）"
                aria-label="上传文件"
              >
                <Paperclip size={17} />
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
                ref={chatInputRef}
                type="text"
                className="field-control"
                style={{ borderRadius: 999, padding: '0 14px', height: 40 }}
                placeholder={
                  readingFiles
                    ? '正在解析上传的文件...'
                    : attachments.length > 0
                      ? attachments.every((a) => a.detectedRole === 'image')
                        ? '直接回车即可自动识图（考试/任务/课表），或补充说明...'
                        : attachments.every((a) => a.detectedRole === 'personal-timetable')
                          ? '直接回车即可一键解析并导入整学期课表，或输入筛选条件...'
                          : '输入你的班级/需求（如：我是2521804班，导入所有考试）...'
                      : '粘贴截图(Ctrl+V)、传文件，或直接说：调课、加任务...'
                }
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={sending || readingFiles}
              />
              <button
                type="submit"
                className="btn-primary"
                style={{ width: 40, height: 40, padding: 0, flexShrink: 0 }}
                disabled={(!question.trim() && attachments.length === 0) || sending || readingFiles}
                aria-label="发送"
              >
                <Send size={16} />
              </button>
            </form>
          </>
        ) : (
          <div className="detail-body">
            <div className={`info-banner ${cloudUserEmail ? 'success' : ''}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 2 }}>
                <KeyRound size={14} />
                {cloudUserEmail ? `云同步账号：${cloudUserEmail}` : '当前未登录云端账号（仅本机生效）'}
              </div>
              {cloudUserEmail
                ? '点击下方「保存配置」后，密钥会按账号隔离同步到同一邮箱登录的手机与电脑端；所有模型请求仍由客户端直连服务商，不经过第三方中转。'
                : '密钥目前仅保存在本机。在电脑和手机右上角头像处登录同一个邮箱账号，即可自动互通 API 配置。'}
            </div>

            {configFeedback && (
              <div className={`info-banner ${configFeedback.type}`}>{configFeedback.text}</div>
            )}

            <div className="detail-field">
              <span className="detail-label">1. 选择模型服务商（一键填充）</span>
              <div className="quick-chips">
                {AI_PROVIDER_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`chip-btn ${draftConfig.providerId === p.id ? 'active' : ''}`}
                    onClick={() => applyPreset(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              <span className="view-subtitle">{currentPreset.hint}</span>
            </div>

            <div className="detail-field">
              <label className="detail-label" htmlFor="ai-url">API Base URL（OpenAI 兼容）</label>
              <input
                id="ai-url"
                type="url"
                className="field-control"
                placeholder="https://api.deepseek.com/v1"
                value={draftConfig.baseUrl}
                onChange={(e) => setDraftConfig({ ...draftConfig, baseUrl: e.target.value })}
              />
            </div>

            <div className="detail-field">
              <label className="detail-label" htmlFor="ai-key">API Key</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id="ai-key"
                  type={showKey ? 'text' : 'password'}
                  className="field-control"
                  placeholder="sk-..."
                  value={draftConfig.apiKey}
                  onChange={(e) => setDraftConfig({ ...draftConfig, apiKey: e.target.value })}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowKey((s) => !s)}
                  aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                >
                  {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="detail-field">
              <div className="detail-label" style={{ justifyContent: 'space-between' }}>
                <label htmlFor="ai-model-select">2. 选择模型（支持预设 / 拉取线上 / 手动填写）</label>
                <button
                  type="button"
                  className="btn-text"
                  style={{ height: 24, padding: '0 8px', fontSize: 11.5, color: 'var(--primary)' }}
                  onClick={handleFetchModels}
                  disabled={fetchingModels}
                >
                  <CloudDownload size={13} />
                  {fetchingModels ? '拉取中...' : '拉取线上模型'}
                </button>
              </div>

              {selectableModels.length > 0 && (
                <select
                  id="ai-model-select"
                  className="field-control"
                  value={draftConfig.model}
                  onChange={(e) => setDraftConfig({ ...draftConfig, model: e.target.value })}
                >
                  {selectableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              )}

              <input
                id="ai-model"
                type="text"
                className="field-control"
                placeholder="或直接输入任意模型 ID，如 deepseek-chat / gpt-4o-mini"
                value={draftConfig.model}
                onChange={(e) => setDraftConfig({ ...draftConfig, model: e.target.value })}
              />
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn-primary" onClick={handleSaveConfig}>
                <Check size={14} />
                保存配置
              </button>
              <button type="button" className="btn-tonal" onClick={handleTest} disabled={testing}>
                <RefreshCw size={14} className={testing ? 'spin' : ''} />
                {testing ? '测试中...' : '测试连接并立即分析'}
              </button>
            </div>

            <div className="nav-divider" style={{ margin: '4px 0' }} />

            <label className="toggle-row">
              <span>
                <div style={{ fontWeight: 500 }}>打开应用时自动调用 AI 分析</div>
                <div className="view-subtitle">默认 15 分钟内复用缓存，避免浪费 Token</div>
              </span>
              <input
                type="checkbox"
                checked={draftConfig.autoAnalyzeOnOpen}
                onChange={(e) => {
                  const next = { ...draftConfig, autoAnalyzeOnOpen: e.target.checked };
                  setDraftConfig(next);
                  onUpdateAiConfig(next);
                }}
              />
            </label>

            <div className="nav-divider" style={{ margin: '4px 0' }} />

            <div className="detail-field">
              <div
                className="detail-label"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <SlidersHorizontal size={13} color="var(--primary)" />
                  手机端底栏与 AI 入口方案
                </span>
                <span className="version-tag-pill">v{APP_VERSION}</span>
              </div>
              <DockModePicker
                compact
                value={mobileDockMode}
                onChange={onChangeMobileDockMode}
              />
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
