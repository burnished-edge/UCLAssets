import React, { useEffect } from 'react';
import { HelpCircle, X } from 'lucide-react';

interface QuickGuideModalProps {
  onClose: () => void;
}

export const QuickGuideModal: React.FC<QuickGuideModalProps> = ({ onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 620 }}
        role="dialog"
        aria-labelledby="quick-guide-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <HelpCircle size={18} color="var(--accent-primary)" />
            <strong id="quick-guide-title">Quick Guide &amp; Glossary</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 12.5 }}>
          <section>
            <strong style={{ display: 'block', marginBottom: 6 }}>Core Concepts</strong>
            <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
              <li>
                <strong>Channel:</strong> A shared library collection pointing to folders on your
                computer or network drive (files are indexed in place and never moved).
              </li>
              <li>
                <strong>Palette:</strong> A curated board of assets pulled from any Channel (for
                example, a project kit or PDF handout). <em>Shared Palettes</em> sync to your team;{' '}
                <em>Personal Palettes</em> stay private on your PC.
              </li>
              <li>
                <strong>Key Cards:</strong> Visual category tiles at the top of a Channel so
                teammates can click through disciplines, categories, or folders like a menu.
              </li>
              <li>
                <strong>Stream Watcher:</strong> A folder-sync rule that scans for new, updated,
                or missing files. Missing files keep their tags and notes until repaired.
              </li>
              <li>
                <strong>Drag Tray:</strong> A floating Windows tray that lets you drag pinned files
                directly into Revit, AutoCAD, Rhino, or File Explorer.
              </li>
              <li>
                <strong>Auto-Tag Profile:</strong> A per-channel setting (under{' '}
                <em>Channel Tools → Auto-Tag</em>) that tailors automatic tagging to your library
                type (Details, Families, Hatches, or Documents) to avoid false tags.
              </li>
              <li>
                <strong>Extracted Search Text:</strong> Callout notes, Revit family parameters, and
                PDF Page 1 text pulled from files so deep search finds details even when filenames
                are just numbers. Viewable in the Inspector.
              </li>
              <li>
                <strong>Needs Classification:</strong> A quick filter pill showing assets that
                couldn&rsquo;t be matched to a known manufacturer, material, or system yet for fast
                review.
              </li>
              <li>
                <strong>Material Transition:</strong> An automatic <em>Condition</em> tag applied to
                details where two or more finish materials meet (e.g., tile meeting concrete or
                plaster meeting metal).
              </li>
            </ul>
          </section>

          <section>
            <strong style={{ display: 'block', marginBottom: 6 }}>Loading a Revit Family (.rfa)</strong>
            <p style={{ margin: 0, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
              Clicking <strong>Open</strong> on an <code className="mono">.rfa</code> launches it in
              the Revit Family Editor. To <strong>load it into your active Revit project</strong>,
              use <strong>Drag Tray</strong> to drop it directly onto Revit, or click{' '}
              <strong>Copy Path</strong> and paste it into Revit&rsquo;s{' '}
              <em>Insert → Load Family</em> dialog.
            </p>
          </section>

          <section>
            <strong style={{ display: 'block', marginBottom: 6 }}>Keyboard &amp; Mouse Shortcuts</strong>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '150px 1fr',
                gap: '5px 12px',
                color: 'var(--text-secondary)',
              }}
            >
              <span><kbd>/</kbd></span><span>Focus global search bar</span>
              <span><kbd>Double-Click</kbd></span><span>Enlarge asset preview in Lightbox</span>
              <span><kbd>Ctrl+Click</kbd></span><span>Toggle individual items in selection</span>
              <span><kbd>Shift+Click</kbd></span><span>Select a contiguous range of items</span>
              <span><kbd>Ctrl+V</kbd></span><span>Paste a screenshot thumbnail in Inspector</span>
              <span><kbd>Esc</kbd></span><span>Close preview / side panel / clear selection</span>
              <span><kbd>←</kbd> / <kbd>→</kbd>, <kbd>+</kbd> / <kbd>-</kbd>, <kbd>0</kbd></span><span>Navigate, zoom, or reset preview in Lightbox</span>
            </div>
          </section>

          <div className="info-callout" style={{ fontSize: 12 }}>
            Tip: You can turn hover descriptions on or off anytime under{' '}
            <strong>Settings → Hover Tooltips</strong>.
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Got It
          </button>
        </div>
      </div>
    </div>
  );
};
