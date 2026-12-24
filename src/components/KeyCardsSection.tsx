import React, { useMemo } from 'react';
import { Eye, EyeOff, Grid, LayoutList } from 'lucide-react';
import { withTokenQuery } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { Channel, ContentItem, KeyCardStatBucket } from '../types/catalog';

interface KeyCardsSectionProps {
  channel: Channel;
  scopedItems: ContentItem[];
  keyCardStats?: KeyCardStatBucket[];
}

const DEFAULT_KC_PALETTE = [
  '#1F4D78',
  '#285E61',
  '#4A5568',
  '#744210',
  '#2B6CB0',
  '#2F855A',
];

export const KeyCardsSection: React.FC<KeyCardsSectionProps> = ({
  channel,
  scopedItems,
  keyCardStats,
}) => {
  const keyCardPath = useAppStore((s) => s.keyCardPath);
  const pushKeyCardFilter = useAppStore((s) => s.pushKeyCardFilter);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const status = useAppStore((s) => s.status);

  const rawCfg = channel.keyCardConfig as Partial<Channel['keyCardConfig']> | undefined;
  const cfg = {
    enabled: Boolean(rawCfg?.enabled),
    layout: (rawCfg?.layout === 'banner' ? 'banner' : 'grid') as 'grid' | 'banner',
    keys: Array.isArray(rawCfg?.keys) ? rawCfg.keys : [],
    valueOverrides:
      rawCfg?.valueOverrides && typeof rawCfg.valueOverrides === 'object'
        ? rawCfg.valueOverrides
        : {},
  };

  // Pick next configured Key that hasn't been drilled into yet
  const usedKeys = new Set(keyCardPath.map((k) => k.key));
  const activeKey = cfg.keys.find((k) => !usedKeys.has(k));

  const valueCards = useMemo(() => {
    if (!cfg.enabled || !activeKey) return [];
    if (Array.isArray(keyCardStats)) {
      return [...keyCardStats].sort((a, b) =>
        a.value.localeCompare(b.value, undefined, { numeric: true })
      );
    }
    const counts = new Map<string, number>();
    for (const item of scopedItems) {
      const vals = item.tags?.[activeKey] ?? [];
      for (const v of vals) {
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true }));
  }, [cfg.enabled, activeKey, scopedItems, keyCardStats]);

  if (cfg.keys.length === 0) return null;

  const toggleEnabled = async () => {
    if (status?.readOnly) return;
    await dispatchOp('CHANNEL_UPSERT', {
      channel: {
        ...channel,
        keyCardConfig: { ...cfg, enabled: !cfg.enabled },
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const toggleLayout = async () => {
    if (status?.readOnly) return;
    await dispatchOp('CHANNEL_UPSERT', {
      channel: {
        ...channel,
        keyCardConfig: { ...cfg, layout: cfg.layout === 'grid' ? 'banner' : 'grid' },
        updatedAt: new Date().toISOString(),
      },
    });
  };

  if (!cfg.enabled) {
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
        <button className="btn btn-sm" onClick={() => void toggleEnabled()}>
          <Eye size={13} /> Show Key Cards ({cfg.keys.join(' → ')})
        </button>
      </div>
    );
  }

  if (!activeKey || valueCards.length === 0) {
    return null;
  }

  return (
    <section className="keycards-panel" aria-label="Key Cards">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="lens-label" style={{ margin: 0 }}>
            Key Cards · {activeKey}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            ({valueCards.length} value{valueCards.length === 1 ? '' : 's'})
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {!status?.readOnly && (
            <>
              <button
                className="btn btn-sm"
                onClick={() => void toggleLayout()}
                title="Switch Grid / Banner Key Cards layout"
              >
                {cfg.layout === 'grid' ? <LayoutList size={13} /> : <Grid size={13} />}
                {cfg.layout === 'grid' ? 'Banner' : 'Grid'}
              </button>
              <button
                className="btn btn-sm"
                onClick={() => void toggleEnabled()}
                title="Hide Key Cards"
              >
                <EyeOff size={13} /> Hide
              </button>
            </>
          )}
        </div>
      </div>

      <div className={cfg.layout === 'banner' ? 'keycards-banner' : 'keycards-grid'}>
        {valueCards.map((card, idx) => {
          const ov = cfg.valueOverrides[activeKey]?.[card.value];
          const bg = ov?.bgColor || DEFAULT_KC_PALETTE[idx % DEFAULT_KC_PALETTE.length];
          const textAlign = ov?.textAlign || 'left';
          return (
            <div
              key={card.value}
              className="keycard"
              style={{
                background: ov?.thumbId ? undefined : `linear-gradient(135deg, ${bg} 0%, #141920 100%)`,
                textAlign,
              }}
              onClick={() => pushKeyCardFilter(activeKey, card.value)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') pushKeyCardFilter(activeKey, card.value);
              }}
            >
              {ov?.thumbId && (
                <img src={withTokenQuery(`/api/thumbs/${ov.thumbId}.jpg`)} alt={card.value} />
              )}
              <div className="keycard-scrim" />
              <div className="keycard-body" style={{ color: ov?.textColor || '#ffffff' }}>
                <span style={{ fontSize: 10.5, opacity: 0.78, textTransform: 'uppercase' }}>
                  {activeKey}
                </span>
                <div>
                  <div>{card.value}</div>
                  <div className="keycard-count">{card.count} item(s)</div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
