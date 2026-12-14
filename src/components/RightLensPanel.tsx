import React from 'react';
import { X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { ChannelToolsLens } from './ChannelToolsLens';
import { InspectorLens } from './InspectorLens';
import { PaletteExporterLens } from './PaletteExporterLens';
import { RelatedContentLens } from './RelatedContentLens';

export const RightLensPanel: React.FC = () => {
  const rightLens = useAppStore((s) => s.rightLens);
  const setRightLens = useAppStore((s) => s.setRightLens);
  const route = useAppStore((s) => s.route);

  if (!rightLens) return null;

  const activeChannelId = route.kind === 'channel' ? route.channelId : null;
  const isPaletteView = route.kind === 'palette';

  return (
    <aside className="lens-panel" aria-label="Contextual Lens Panel">
      <div className="lens-tabs">
        <button
          className={`lens-tab ${rightLens === 'inspector' ? 'active' : ''}`}
          onClick={() => setRightLens('inspector')}
        >
          Inspector
        </button>
        <button
          className={`lens-tab ${rightLens === 'related' ? 'active' : ''}`}
          onClick={() => setRightLens('related')}
        >
          Related
        </button>
        {activeChannelId && (
          <button
            className={`lens-tab ${rightLens === 'channel-tools' ? 'active' : ''}`}
            onClick={() => setRightLens('channel-tools')}
          >
            Channel Tools
          </button>
        )}
        {isPaletteView && (
          <button
            className={`lens-tab ${rightLens === 'palette-exporter' ? 'active' : ''}`}
            onClick={() => setRightLens('palette-exporter')}
          >
            PDF Export
          </button>
        )}

        <button
          className="icon-btn"
          style={{ marginLeft: 'auto', marginBottom: 4 }}
          onClick={() => setRightLens(null)}
          title="Close panel"
        >
          <X size={15} />
        </button>
      </div>

      <div className="lens-scroll">
        {rightLens === 'inspector' && <InspectorLens />}
        {rightLens === 'related' && <RelatedContentLens />}
        {rightLens === 'channel-tools' && activeChannelId && (
          <ChannelToolsLens channelId={activeChannelId} />
        )}
        {rightLens === 'palette-exporter' && <PaletteExporterLens />}
      </div>
    </aside>
  );
};
