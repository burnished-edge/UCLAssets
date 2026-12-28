import React, { useMemo } from 'react';
import { Eye, EyeOff, Grid, LayoutList } from 'lucide-react';
import { withTokenQuery } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { Channel, ContentItem, KeyCardStatBucket } from '../types/catalog';

export interface ActiveKeyCardTarget {
  key: string;
  prefix: string;
  depth: number;
  maxDepth: number;
}

interface KeyCardsSectionProps {
  channel: Channel;
  scopedItems: ContentItem[];
  keyCardStats?: KeyCardStatBucket[];
  activeKeyCard?: ActiveKeyCardTarget | null;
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
  activeKeyCard,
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
    treeDepthByKey:
      rawCfg?.treeDepthByKey && typeof rawCfg.treeDepthByKey === 'object'
        ? rawCfg.treeDepthByKey
        : {},
    valueOverrides:
      rawCfg?.valueOverrides && typeof rawCfg.valueOverrides === 'object'
        ? rawCfg.valueOverrides
        : {},
  };

  // Use provided hierarchical activeKeyCard if passed, otherwise fall back to next unused key
  const usedKeys = new Set(keyCardPath.map((k) => k.key));
  const fallbackKey = cfg.keys.find((k) => !usedKeys.has(k));
  const activeKey = activeKeyCard !== undefined ? activeKeyCard?.key : fallbackKey;
  const activePrefix = activeKeyCard?.prefix ?? '';
  const currentDepth = activeKeyCard?.depth ?? 1;
  const maxDepth = activeKeyCard?.maxDepth ?? (activeKey ? (cfg.treeDepthByKey[activeKey] ?? 1) : 1);

  const valueCards = useMemo(() => {
    if (!cfg.enabled || !activeKey) return [];
    if (Array.isArray(keyCardStats)) {
      return [...keyCardStats].sort((a, b) =>
        (a.label ?? a.value).localeCompare(b.label ?? b.value, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      );
    }
    const prefixLow = activePrefix.toLowerCase();
    const prefixSep = prefixLow ? `${prefixLow} > ` : '';
    const buckets = new Map<string, { label: string; count: number; hasChildren: boolean }>();
    for (const item of scopedItems) {
      const seen = new Set<string>();
      for (const rawV of item.tags?.[activeKey] ?? []) {
        const v = String(rawV ?? '').trim();
        if (!v) continue;
        let seg = v;
        let bucketVal = v;
        let hasChildren = false;
        if (!prefixLow) {
          const idx = v.indexOf(' > ');
          if (idx >= 0) {
            seg = v.slice(0, idx).trim();
            bucketVal = seg;
            hasChildren = true;
          }
        } else {
          if (!v.toLowerCase().startsWith(prefixSep)) continue;
          const rem = v.slice(activePrefix.length + 3).trim();
          if (!rem) continue;
          const idx = rem.indexOf(' > ');
          if (idx >= 0) {
            seg = rem.slice(0, idx).trim();
            bucketVal = `${activePrefix} > ${seg}`;
            hasChildren = true;
          } else {
            seg = rem;
            bucketVal = `${activePrefix} > ${rem}`;
            hasChildren = false;
          }
        }
        let b = buckets.get(bucketVal);
        if (!b) {
          b = { label: seg, count: 0, hasChildren };
          buckets.set(bucketVal, b);
        } else if (hasChildren) {
          b.hasChildren = true;
        }
        if (!seen.has(bucketVal)) {
          seen.add(bucketVal);
          b.count += 1;
        }
      }
    }
    return Array.from(buckets.entries())
      .map(([value, b]) => ({ value, label: b.label, count: b.count, hasChildren: b.hasChildren }))
      .sort((a, b) =>
        (a.label ?? a.value).localeCompare(b.label ?? b.value, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      );
  }, [cfg.enabled, activeKey, activePrefix, scopedItems, keyCardStats]);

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

  const headerLabel = activePrefix ? `${activeKey} · ${activePrefix.split(' > ').join(' › ')}` : activeKey;

  return (
    <section className="keycards-panel" aria-label="Key Cards">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="lens-label" style={{ margin: 0 }}>
            Key Cards · {headerLabel}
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
          const cardLabel = card.label ?? card.value;
          const ov = cfg.valueOverrides[activeKey]?.[card.value] ?? cfg.valueOverrides[activeKey]?.[cardLabel];
          const bg = ov?.bgColor || DEFAULT_KC_PALETTE[idx % DEFAULT_KC_PALETTE.length];
          const textAlign = ov?.textAlign || 'left';
          const canDrillDeeper = Boolean(card.hasChildren && currentDepth < maxDepth);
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
                <img src={withTokenQuery(`/api/thumbs/${ov.thumbId}.jpg`)} alt={cardLabel} />
              )}
              <div className="keycard-scrim" />
              <div className="keycard-body" style={{ color: ov?.textColor || '#ffffff' }}>
                <span style={{ fontSize: 10.5, opacity: 0.78, textTransform: 'uppercase' }}>
                  {activeKey}
                </span>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span>{cardLabel}</span>
                    {canDrillDeeper && <span style={{ opacity: 0.85, fontWeight: 700 }}>›</span>}
                  </div>
                  <div className="keycard-count">
                    {card.count} item(s){canDrillDeeper ? ' · Subcategories' : ''}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
