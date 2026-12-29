import { useMemo, useState } from 'react';
import {
  Check,
  CloudDownload,
  Eye,
  EyeOff,
  RefreshCw,
  ScanText,
  Shield,
} from 'lucide-react';
import type { AiConfig } from '../types';
import {
  AI_PROVIDER_PRESETS,
  fetchAvailableAiModels,
  formatAiRequestError,
  testAiConnection,
} from '../services/aiService';
import {
  DEFAULT_GLM_OCR_ENDPOINT,
  resolveGlmOcrCredentials,
} from '../services/aiConfigStore';
import { formatCloudAccountDisplay } from '../utils/supabaseConfig';

interface AiConfigPanelProps {
  draftConfig: AiConfig;
  setDraftConfig: React.Dispatch<React.SetStateAction<AiConfig>>;
  remoteModels: string[];
  setRemoteModels: React.Dispatch<React.SetStateAction<string[]>>;
  cloudUserEmail?: string | null;
  onUpdateAiConfig: (next: AiConfig) => Promise<{ synced: boolean; error?: string }>;
}

export function AiConfigPanel({
  draftConfig,
  setDraftConfig,
  remoteModels,
  setRemoteModels,
  cloudUserEmail,
  onUpdateAiConfig,
}: AiConfigPanelProps) {
  const [showKey, setShowKey] = useState(false);
  const [showOcrKey, setShowOcrKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testingOcr, setTestingOcr] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [manualModel, setManualModel] = useState(false);
  const [configFeedback, setConfigFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const currentPreset = useMemo(
    () => AI_PROVIDER_PRESETS.find((p) => p.id === draftConfig.providerId) || AI_PROVIDER_PRESETS[0],
    [draftConfig.providerId],
  );

  const selectableModels = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of currentPreset.models) {
      map.set(m.id, m.label);
    }
    for (const id of remoteModels) {
      if (!map.has(id)) map.set(id, id);
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [currentPreset, remoteModels]);

  const customModel =
    manualModel || !selectableModels.some((model) => model.id === draftConfig.model);
  const displayAccount = formatCloudAccountDisplay(cloudUserEmail);
  const syncKeysEnabled = draftConfig.syncKeysToCloud !== false;

  const applyPreset = (presetId: string) => {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setRemoteModels([]);
    setManualModel(false);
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
        text: `找到 ${list.length} 个可用模型。`,
      });
    } catch (err) {
      setConfigFeedback({
        type: 'error',
        text: formatAiRequestError(err),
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
          text: syncKeysEnabled
            ? `已同步至 ${displayAccount}。`
            : `偏好已同步至 ${displayAccount}（密钥仅存本机）。`,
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
        text: 'AI 设置已保存到本机。',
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
          ? `（已同步至 ${displayAccount}）`
          : `（本机已保存，云端同步失败：${saveRes.error || '网络异常'}）`
        : '（仅本机保存）';
      setConfigFeedback({ type: 'success', text: `连接测试通过！模型回复：${res}${syncHint}` });
    } catch (err) {
      setConfigFeedback({
        type: 'error',
        text: formatAiRequestError(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestOcr = async () => {
    const saveRes = await onUpdateAiConfig(draftConfig);
    setTestingOcr(true);
    setConfigFeedback(null);
    try {
      const { testGlmOcrConnection } = await import('../services/glmOcrService');
      const res = await testGlmOcrConnection(draftConfig);
      const syncHint = cloudUserEmail
        ? saveRes.synced
          ? `（已同步至 ${displayAccount}）`
          : '（本机已保存，云端同步失败）'
        : '';
      setConfigFeedback({
        type: 'success',
        text: `GLM-OCR 连接测试通过！识别样本：${res}${syncHint}`,
      });
    } catch (err) {
      setConfigFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'GLM-OCR 测试失败，请核对智谱 API Key',
      });
    } finally {
      setTestingOcr(false);
    }
  };

  return (
    <div className="detail-body ai-config">
      {configFeedback && (
        <div role="status" className={`info-banner ${configFeedback.type}`}>
          {configFeedback.text}
        </div>
      )}

      <div className="detail-field">
        <label className="detail-label" htmlFor="ai-provider">
          服务商
        </label>
        <select
          id="ai-provider"
          className="field-control"
          value={currentPreset.id}
          onChange={(e) => applyPreset(e.target.value)}
        >
          {AI_PROVIDER_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <div className="detail-field">
        <label className="detail-label" htmlFor="ai-url">
          接口地址
        </label>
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
        <div className="detail-label" style={{ justifyContent: 'space-between' }}>
          <label htmlFor="ai-key">API Key</label>
          {cloudUserEmail && (
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 400 }}>
              {syncKeysEnabled ? `同步 · ${displayAccount}` : '仅存本机'}
            </span>
          )}
        </div>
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
          <label htmlFor={selectableModels.length ? 'ai-model-select' : 'ai-model'}>模型</label>
          <button
            type="button"
            className="btn-text"
            style={{ height: 24, padding: '0 8px', fontSize: 11.5, color: 'var(--primary)' }}
            onClick={handleFetchModels}
            disabled={fetchingModels}
          >
            <CloudDownload size={13} />
            {fetchingModels ? '获取中…' : '获取模型'}
          </button>
        </div>

        {selectableModels.length > 0 && (
          <select
            id="ai-model-select"
            className="field-control"
            value={customModel ? '' : draftConfig.model}
            onChange={(e) => {
              const model = e.target.value;
              setManualModel(!model);
              if (model) setDraftConfig({ ...draftConfig, model });
            }}
          >
            {selectableModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
            <option value="">自定义模型</option>
          </select>
        )}
        {customModel && (
          <input
            id="ai-model"
            type="text"
            className="field-control"
            aria-label="模型 ID"
            placeholder="输入模型 ID"
            value={draftConfig.model}
            onChange={(e) => {
              setManualModel(true);
              setDraftConfig({ ...draftConfig, model: e.target.value });
            }}
          />
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn-primary" onClick={handleSaveConfig}>
          <Check size={14} />
          保存
        </button>
        <button type="button" className="btn-tonal" onClick={handleTest} disabled={testing}>
          <RefreshCw size={14} className={testing ? 'spin' : ''} />
          {testing ? '测试中…' : '测试连接'}
        </button>
      </div>

      <div className="nav-divider" style={{ margin: '4px 0' }} />

      <div className="ai-ocr-section">
        <button
          type="button"
          className="preference-row"
          role="switch"
          aria-checked={Boolean(draftConfig.ocrEnabled)}
          onClick={() => {
            const next: AiConfig = {
              ...draftConfig,
              ocrEnabled: !draftConfig.ocrEnabled,
              ocrEndpoint: draftConfig.ocrEndpoint || DEFAULT_GLM_OCR_ENDPOINT,
            };
            setDraftConfig(next);
            void onUpdateAiConfig(next);
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <ScanText size={16} color="var(--primary)" />
            GLM-OCR 解析
          </span>
          <span className="setting-switch" />
        </button>

        {draftConfig.ocrEnabled && (
          <div className="ai-ocr-fields">
            <div className="detail-field">
              <label className="detail-label" htmlFor="ai-ocr-key">
                智谱 API Key
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id="ai-ocr-key"
                  type={showOcrKey ? 'text' : 'password'}
                  className="field-control"
                  placeholder={
                    draftConfig.providerId === 'zhipu' || /bigmodel\.cn/i.test(draftConfig.baseUrl)
                      ? '留空复用上方智谱密钥'
                      : '填写智谱 API Key'
                  }
                  value={draftConfig.ocrApiKey || ''}
                  onChange={(e) => setDraftConfig({ ...draftConfig, ocrApiKey: e.target.value })}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowOcrKey((s) => !s)}
                  aria-label={showOcrKey ? '隐藏 OCR 密钥' : '显示 OCR 密钥'}
                >
                  {showOcrKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div className="detail-field">
              <label className="detail-label" htmlFor="ai-ocr-url">
                OCR 接口地址
              </label>
              <input
                id="ai-ocr-url"
                type="url"
                className="field-control"
                placeholder={DEFAULT_GLM_OCR_ENDPOINT}
                value={draftConfig.ocrEndpoint || DEFAULT_GLM_OCR_ENDPOINT}
                onChange={(e) => setDraftConfig({ ...draftConfig, ocrEndpoint: e.target.value })}
              />
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="btn-tonal"
                onClick={handleTestOcr}
                disabled={testingOcr || !resolveGlmOcrCredentials(draftConfig).apiKey}
              >
                <ScanText size={14} />
                {testingOcr ? '测试中…' : '测试 OCR'}
              </button>
            </div>
          </div>
        )}
      </div>

      {cloudUserEmail && (
        <>
          <div className="nav-divider" style={{ margin: '4px 0' }} />
          <button
            type="button"
            className="preference-row"
            role="switch"
            aria-checked={syncKeysEnabled}
            onClick={() => {
              const next: AiConfig = {
                ...draftConfig,
                syncKeysToCloud: !syncKeysEnabled,
              };
              setDraftConfig(next);
              void onUpdateAiConfig(next);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Shield size={16} color="var(--primary)" />
              云端同步 API 密钥
            </span>
            <span className="setting-switch" />
          </button>
        </>
      )}
    </div>
  );
}
