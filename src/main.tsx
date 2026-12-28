import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/global.css';
import './styles/workspace.css';
import './styles/tasks.css';
import './styles/planner.css';
import { App } from './App';

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[AppErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            background: 'var(--bg-shell, #F8FAFD)',
            color: 'var(--text-primary, #1F1F1F)',
            textAlign: 'center',
            gap: 12,
          }}
        >
          <div style={{ fontSize: 18, fontWeight: 600 }}>页面加载遇到异常</div>
          <div
            style={{
              maxWidth: 420,
              fontSize: 12.5,
              color: 'var(--text-secondary, #5F6368)',
              wordBreak: 'break-word',
              background: 'var(--bg-surface, #fff)',
              border: '1px solid var(--border-subtle, #e1e5ea)',
              borderRadius: 12,
              padding: '10px 14px',
            }}
          >
            {this.state.error.message || String(this.state.error)}
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Register lightweight PWA Service Worker in web production builds (skip inside Electron / Capacitor native shells)
const isNativeShell =
  window.location.protocol === 'app:' ||
  window.location.protocol === 'file:' ||
  Boolean(
    (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
      ?.isNativePlatform?.(),
  );

if ('serviceWorker' in navigator) {
  if (isNativeShell) {
    // Clean up any legacy Service Worker left over from older APKs so upgrades never load stale cached assets
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        for (const r of regs) r.unregister().catch(() => {});
      })
      .catch(() => {});
  } else if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
        // Ignore SW registration failure on unsupported/non-HTTPS environments
      });
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
