export const GITHUB_RELEASES_API =
  'https://api.github.com/repos/tiquinhogantinho19-tech/google-tasks-sync/releases/latest';
export const GITHUB_RELEASES_PAGE =
  'https://github.com/tiquinhogantinho19-tech/google-tasks-sync/releases';

export interface AppUpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
}

/**
 * Compares two semver strings (ignoring optional leading 'v').
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (raw: string) =>
    raw
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Math.max(0, Number.parseInt(n, 10) || 0));
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function checkLatestAppRelease(
  currentVersion: string,
  timeoutMs = 10_000,
): Promise<AppUpdateCheckResult> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(GITHUB_RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`检查失败（HTTP ${resp.status}）`);
    }
    const json = (await resp.json()) as { tag_name?: string; html_url?: string };
    const latestVersion = (json.tag_name || '').trim().replace(/^v/i, '');
    if (!latestVersion) {
      throw new Error('未获取到最新版本号');
    }
    const releaseUrl =
      typeof json.html_url === 'string' && /^https:\/\/github\.com\//i.test(json.html_url)
        ? json.html_url
        : GITHUB_RELEASES_PAGE;
    return {
      hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
      currentVersion: currentVersion.replace(/^v/i, ''),
      latestVersion,
      releaseUrl,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('检查超时，请稍后再试');
    }
    throw err instanceof Error ? err : new Error('无法连接 GitHub');
  } finally {
    globalThis.clearTimeout(timer);
  }
}
