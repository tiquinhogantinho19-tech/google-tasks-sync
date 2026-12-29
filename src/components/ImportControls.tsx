import { FileText, Image, Lock, Sparkles } from 'lucide-react';
import { hasAiApiKey } from '../services/aiConfigStore';
import type { AiConfig } from '../types';

interface SourcesProps {
  busy: boolean;
  onFile: () => void;
  onImage: () => void;
}

export function ImportSources({ busy, onFile, onImage }: SourcesProps) {
  return (
    <div className="import-sources">
      <button type="button" className="btn-tonal" onClick={onFile} disabled={busy}>
        <FileText size={16} />选择文件
      </button>
      <button type="button" className="btn-tonal" onClick={onImage} disabled={busy}>
        <Image size={16} />选择截图
      </button>
    </div>
  );
}

interface ActionsProps {
  busy: boolean;
  aiConfig: AiConfig;
  hasText: boolean;
  onLocal: () => void;
  onAi: () => void;
  onOpenAiSettings: () => void;
}

export function ImportActions({ busy, aiConfig, hasText, onLocal, onAi, onOpenAiSettings }: ActionsProps) {
  const ready = hasAiApiKey(aiConfig);
  return (
    <>
      <div className="portal-privacy-note">
        <Lock size={13} />
        <span>{hasText && '本地解析无需上传。'}AI 识别会发送内容至所选模型，请先移除个人信息。</span>
      </div>
      <div className="import-actions">
        {hasText && (
          <button type="button" className="btn-primary" onClick={onLocal} disabled={busy}>本地解析</button>
        )}
        <button
          type="button"
          className={hasText ? 'btn-tonal' : 'btn-primary'}
          onClick={ready ? onAi : onOpenAiSettings}
          disabled={busy}
          title={ready ? aiConfig.model : '设置密钥与模型'}
        >
          <Sparkles size={15} />
          {busy ? '处理中…' : ready ? 'AI 识别' : '设置 AI'}
        </button>
      </div>
    </>
  );
}
