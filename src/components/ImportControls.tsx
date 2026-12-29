import { FileText, Image, ImagePlus, Sparkles } from 'lucide-react';
import { hasAiApiKey } from '../services/aiConfigStore';
import type { AiConfig } from '../types';

interface SourcesProps {
  busy: boolean;
  onFile: () => void;
  onImage: () => void;
  onRawImage?: () => void;
}

export function ImportSources({ busy, onFile, onImage, onRawImage }: SourcesProps) {
  return (
    <div className={`import-sources${onRawImage ? ' has-raw-image' : ''}`}>
      <button type="button" className="btn-tonal" onClick={onFile} disabled={busy} title="PDF / Excel / Word / ICS / 网页">
        <FileText size={15} />文件
      </button>
      <button type="button" className="btn-tonal" onClick={onImage} disabled={busy} title="从相册选图">
        <Image size={15} />截图
      </button>
      {onRawImage && (
        <button
          type="button"
          className="btn-tonal import-raw-img-btn"
          onClick={onRawImage}
          disabled={busy}
          title="从文件管理导入未压缩原图"
        >
          <ImagePlus size={15} />原图
        </button>
      )}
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
  );
}
