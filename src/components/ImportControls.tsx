import { ExternalLink, FileText, Image, ImagePlus, Lock, QrCode, Sparkles } from 'lucide-react';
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
      <button type="button" className="btn-tonal" onClick={onFile} disabled={busy}>
        <FileText size={15} />选择文件
      </button>
      <button type="button" className="btn-tonal" onClick={onImage} disabled={busy}>
        <Image size={15} />相册截图
      </button>
      {onRawImage && (
        <button
          type="button"
          className="btn-tonal import-raw-img-btn"
          onClick={onRawImage}
          disabled={busy}
          title="通过系统文件管理直接导入未压缩原图（绕过手机相册压缩，支持超长截屏自动分块）"
        >
          <ImagePlus size={15} />导入原图
        </button>
      )}
    </div>
  );
}

interface CampusImportProps {
  poster?: boolean;
  busy: boolean;
  onPick: () => void;
  onOpen?: () => void;
  onWeb?: () => void;
}

export function CampusImport({ poster, busy, onPick, onOpen, onWeb }: CampusImportProps) {
  return (
    <section className="campus-import" aria-label="完美校园导课">
      <div className="campus-import-title">
        <QrCode size={18} aria-hidden="true" />
        <strong>{poster ? '完美校园分享图' : '完美校园分享链接'}</strong>
      </div>
      <p>
        {poster
          ? '已遮挡分享码。只能识别图中可见的课程，建议换用整周课表截图。'
          : onWeb
            ? '可以打开分享页查看，或直接导入整周课表截图。'
            : '分享码需要在完美校园中打开。请进入整周课表，截屏后导入。'}
      </p>
      <div className="campus-import-actions">
        <button type="button" className={poster ? 'btn-tonal' : 'btn-primary'} disabled={busy} onClick={onPick}>
          <Image size={15} />{poster ? '换整周截图' : '选课表截图'}
        </button>
        {onOpen && (
          <button type="button" className="btn-text" disabled={busy} onClick={onOpen}>
            打开完美校园<ExternalLink size={14} />
          </button>
        )}
        {onWeb && (
          <button type="button" className="btn-text" disabled={busy} onClick={onWeb}>
            打开分享页<ExternalLink size={14} />
          </button>
        )}
      </div>
    </section>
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
