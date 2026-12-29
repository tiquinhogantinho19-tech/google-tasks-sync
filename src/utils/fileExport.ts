interface AndroidExportBridge {
  exportFile?: (fileName: string, content: string, mimeType: string, isBase64: boolean) => boolean;
  exportBackupFile?: (fileName: string, jsonContent: string) => boolean;
}

interface ExportResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

export interface SaveFileOptions {
  fileName: string;
  content: string;
  mimeType: string;
  isBase64?: boolean;
  onNativeResult?: (res: ExportResult) => void;
}

/**
 * Cross-platform file export:
 * - On Android Capacitor WebView: routes through native SAF ACTION_CREATE_DOCUMENT (zero extra permissions).
 * - On Web / Electron: triggers standard Blob or Data URL download cleanly.
 */
export function saveExportFile({
  fileName,
  content,
  mimeType,
  isBase64 = false,
  onNativeResult,
}: SaveFileOptions): 'native' | 'web' {
  const bridge = (window as unknown as { TasksAndroidBridge?: AndroidExportBridge }).TasksAndroidBridge;

  if (bridge?.exportFile || (!isBase64 && mimeType.includes('json') && bridge?.exportBackupFile)) {
    const win = window as unknown as { __onNativeBackupResult?: (res: ExportResult) => void };
    win.__onNativeBackupResult = (res) => {
      delete win.__onNativeBackupResult;
      onNativeResult?.(res);
    };
    try {
      const started = bridge.exportFile
        ? bridge.exportFile(fileName, content, mimeType, isBase64)
        : bridge.exportBackupFile!(fileName, content);
      if (started) {
        return 'native';
      }
      delete win.__onNativeBackupResult;
    } catch {
      delete win.__onNativeBackupResult;
    }
  }

  if (isBase64) {
    const href = content.startsWith('data:') ? content : `data:${mimeType};base64,${content}`;
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.click();
    return 'web';
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
  return 'web';
}
