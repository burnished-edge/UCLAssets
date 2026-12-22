import React, { useEffect } from 'react';
import { withTokenQuery } from './api/client';
import { useAppStore } from './store/useAppStore';
import { BrokenPathsView } from './components/BrokenPathsView';
import { ChannelView } from './components/ChannelView';
import { GlobalTooltipLayer } from './components/GlobalTooltipLayer';
import { HomeChannelsView } from './components/HomeChannelsView';
import { LeftNavRail } from './components/LeftNavRail';
import { PaletteView } from './components/PaletteView';
import { PreviewLightboxModal } from './components/PreviewLightboxModal';
import { RightLensPanel } from './components/RightLensPanel';
import { SettingsView } from './components/SettingsView';
import { SetupCatalogModal } from './components/SetupCatalogModal';
import { StreamWatchersView } from './components/StreamWatchersView';
import { TopBar } from './components/TopBar';

export const App: React.FC = () => {
  const loading = useAppStore((s) => s.loading);
  const appStopped = useAppStore((s) => s.appStopped);
  const route = useAppStore((s) => s.route);
  const catalog = useAppStore((s) => s.catalog);
  const init = useAppStore((s) => s.init);
  const rightLens = useAppStore((s) => s.rightLens);
  const setRightLens = useAppStore((s) => s.setRightLens);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const lightboxItemId = useAppStore((s) => s.lightboxItemId);
  const openLightbox = useAppStore((s) => s.openLightbox);
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    try {
      const w = window.outerWidth;
      const h = window.outerHeight;
      const availW = window.screen.availWidth;
      const availH = window.screen.availHeight;
      if (w > 0 && w < availW - 40 && h > Math.round(w * 0.78)) {
        const targetH = Math.min(availH - 40, Math.round(w * 0.75));
        window.resizeTo(w, targetH);
      }
    } catch {
      // ignore if browser disallows programmatic resize
    }
  }, []);

  useEffect(() => {
    let notified = false;
    const notifyClosing = () => {
      if (notified || useAppStore.getState().appStopped) return;
      notified = true;
      const url = withTokenQuery('/api/app/closing');
      try {
        if (navigator.sendBeacon) {
          navigator.sendBeacon(url, '{}');
        } else {
          void fetch(url, { method: 'POST', body: '{}', keepalive: true });
        }
      } catch {
        // ignore unload error
      }
    };
    window.addEventListener('pagehide', notifyClosing);
    window.addEventListener('beforeunload', notifyClosing);
    return () => {
      window.removeEventListener('pagehide', notifyClosing);
      window.removeEventListener('beforeunload', notifyClosing);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (useAppStore.getState().lightboxItemId) return;
        if (rightLens) setRightLens(null);
        else clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rightLens, setRightLens, clearSelection]);

  if (appStopped) {
    return (
      <div className="app-shell" style={{ alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div className="panel-card" style={{ maxWidth: 480, textAlign: 'center' }}>
          <h2 style={{ margin: '0 0 8px' }}>UCLAssets Has Been Stopped</h2>
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
            The local UCLAssets service has exited cleanly. You can close this window and relaunch
            anytime using the <strong>UCLAssets</strong> shortcut,{' '}
            <code className="mono">UCLAssets.vbs</code>, or{' '}
            <code className="mono">UCLAssets.cmd</code>.
          </p>
        </div>
      </div>
    );
  }

  const lightboxItem = lightboxItemId ? catalog.items[lightboxItemId] : null;

  return (
    <div className="app-shell">
      <LeftNavRail />

      <div className="main-column">
        <TopBar />

        <div className="workspace-body">
          <main className="canvas-scroll">
            {loading ? (
              <div className="empty-state">Loading UCLAssets catalog...</div>
            ) : (
              <>
                {route.kind === 'home' && <HomeChannelsView />}
                {route.kind === 'channel' && <ChannelView channelId={route.channelId} />}
                {route.kind === 'palette' && (
                  <PaletteView paletteId={route.paletteId} scope={route.scope} />
                )}
                {route.kind === 'stream' && <StreamWatchersView />}
                {route.kind === 'broken-paths' && <BrokenPathsView />}
                {route.kind === 'settings' && <SettingsView />}
              </>
            )}
          </main>

          <RightLensPanel />
        </div>
      </div>

      {lightboxItem && (
        <PreviewLightboxModal item={lightboxItem} onClose={() => openLightbox(null)} />
      )}
      <SetupCatalogModal />
      <GlobalTooltipLayer />

      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`toast ${t.tone}`}
              onClick={() => dismissToast(t.id)}
              style={{ cursor: 'pointer' }}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default App;
