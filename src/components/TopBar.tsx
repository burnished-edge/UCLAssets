import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  GripVertical,
  HelpCircle,
  Moon,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { QuickGuideModal } from './QuickGuideModal';

export const TopBar: React.FC = () => {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [showGuide, setShowGuide] = useState(false);

  const searchQuery = useAppStore((s) => s.searchQuery);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const searchScopeChannelId = useAppStore((s) => s.searchScopeChannelId);
  const setSearchScopeChannelId = useAppStore((s) => s.setSearchScopeChannelId);
  const route = useAppStore((s) => s.route);
  const setRoute = useAppStore((s) => s.setRoute);
  const catalog = useAppStore((s) => s.catalog);
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const keyCardPath = useAppStore((s) => s.keyCardPath);
  const popKeyCardTo = useAppStore((s) => s.popKeyCardTo);
  const tagFilters = useAppStore((s) => s.tagFilters);
  const toggleTagFilter = useAppStore((s) => s.toggleTagFilter);
  const clearFilters = useAppStore((s) => s.clearFilters);
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const status = useAppStore((s) => s.status);
  const setShowSetupModal = useAppStore((s) => s.setShowSetupModal);
  const dragTrayCount = useAppStore((s) => s.dragTrayCount);
  const selectedItemIds = useAppStore((s) => s.selectedItemIds);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const scopedChannel = searchScopeChannelId ? catalog.channels[searchScopeChannelId] : null;
  const activeGroup = activeGroupId ? catalog.channelGroups[activeGroupId] : null;

  const activeChannel = route.kind === 'channel' ? catalog.channels[route.channelId] : null;
  const activeFilterPills: Array<{ key: string; value: string }> = [];
  for (const [k, vals] of Object.entries(tagFilters)) {
    for (const v of vals) activeFilterPills.push({ key: k, value: v });
  }

  return (
    <header>
      <div className="topbar">
        <div className="topbar-left">
          <div className="search-wrap">
            <Search size={15} color="var(--text-muted)" />
            {scopedChannel && (
              <span className="scope-chip">
                in: {scopedChannel.title}
                <button
                  type="button"
                  onClick={() => setSearchScopeChannelId(null)}
                  title="Search across all channels"
                >
                  <X size={12} />
                </button>
              </span>
            )}
            {!scopedChannel && activeGroup && route.kind === 'home' && (
              <span className="scope-chip">group: {activeGroup.name}</span>
            )}
            <input
              ref={searchInputRef}
              id="global-search-input"
              className="search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                scopedChannel
                  ? `Search ${scopedChannel.title} (name, path, tag, Revit version)...`
                  : 'Cross-channel search across all indexed libraries... (press /)'
              }
            />
            {searchQuery && (
              <button
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={() => setSearchQuery('')}
                title="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="topbar-right">
          <button
            className="btn btn-sm"
            onClick={() => void sendToDragTray(selectedItemIds, true)}
            title="Open Windows Drag-to-Revit/CAD Tray"
          >
            <GripVertical size={14} />
            Drag Tray{dragTrayCount > 0 ? ` (${dragTrayCount})` : ''}
          </button>

          <button
            className="icon-btn"
            onClick={() => setShowGuide(true)}
            title="Open Quick Guide, glossary & keyboard shortcuts"
            aria-label="Quick Guide"
          >
            <HelpCircle size={16} />
          </button>

          <button
            className="icon-btn"
            onClick={() => void setTheme(theme === 'dark' ? 'light' : 'dark')}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <button
            className={`status-pill ${
              !status?.connected ? 'disconnected' : status.readOnly ? 'readonly' : ''
            }`}
            onClick={() => setShowSetupModal(true)}
            title={status?.catalogPath || 'Configure shared catalog folder'}
          >
            <span className="status-dot" />
            <span>
              {!status?.connected
                ? 'Not Connected'
                : status.readOnly
                  ? 'Read-Only'
                  : 'Shared Sync'}
            </span>
          </button>
        </div>
      </div>

      {showGuide && <QuickGuideModal onClose={() => setShowGuide(false)} />}

      {activeChannel && (keyCardPath.length > 0 || activeFilterPills.length > 0) && (
        <div className="subbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setRoute({ kind: 'home' })}
            >
              Channels
            </button>
            <ChevronRight size={13} color="var(--text-muted)" />
            <button className="btn btn-ghost btn-sm" onClick={() => popKeyCardTo(-1)}>
              {activeChannel.title}
            </button>
            {keyCardPath.map((step, idx) => {
              const prev = idx > 0 ? keyCardPath[idx - 1] : null;
              const isSameKey = Boolean(prev && prev.key === step.key);
              const parts = step.value.split(' > ');
              const displayVal = isSameKey ? parts[parts.length - 1] : parts[parts.length - 1];
              return (
                <React.Fragment key={`${step.key}:${step.value}`}>
                  <ChevronRight size={13} color="var(--text-muted)" />
                  <button className="btn btn-sm" onClick={() => popKeyCardTo(idx)} title={`${step.key}: ${step.value}`}>
                    {!isSameKey && <>{step.key}:{' '}</>}
                    <strong>{displayVal}</strong>
                  </button>
                </React.Fragment>
              );
            })}

            {activeFilterPills
              .filter(
                (p) => !keyCardPath.some((kp) => kp.key === p.key && kp.value === p.value)
              )
              .map((pill) => (
                <span key={`${pill.key}=${pill.value}`} className="tag-chip">
                  <span className="tag-chip-key">{pill.key}:</span>
                  <span>{pill.value}</span>
                  <button
                    type="button"
                    onClick={() => toggleTagFilter(pill.key, pill.value)}
                    title="Remove filter"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
          </div>

          <button className="btn btn-ghost btn-sm" onClick={clearFilters}>
            Clear all filters
          </button>
        </div>
      )}
    </header>
  );
};
