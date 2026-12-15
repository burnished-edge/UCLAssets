import React, { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore';

interface TooltipState {
  text: string;
  x: number;
  y: number;
  placement: 'top' | 'bottom';
}

function getTooltipTarget(start: EventTarget | null): HTMLElement | null {
  if (!(start instanceof Element)) return null;
  let el: Element | null = start;
  while (el) {
    if (el instanceof HTMLElement) {
      const nativeTitle = el.getAttribute('title');
      if (nativeTitle && nativeTitle.trim()) {
        el.setAttribute('data-tooltip', nativeTitle.trim());
        el.removeAttribute('title');
      }
      const tip = el.getAttribute('data-tooltip');
      if (tip && tip.trim()) {
        return el;
      }
    }
    el = el.parentElement;
  }
  return null;
}

export const GlobalTooltipLayer: React.FC = () => {
  const showTooltips = useAppStore((s) => s.showTooltips);
  const [tip, setTip] = useState<TooltipState | null>(null);
  const activeElRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const hide = () => {
      clearTimer();
      activeElRef.current = null;
      setTip(null);
    };

    // Strip any native titles when tooltips are disabled too, so off means completely off
    const onPointerOver = (e: PointerEvent) => {
      const target = getTooltipTarget(e.target);
      if (!target) {
        if (activeElRef.current) hide();
        return;
      }
      if (!showTooltips) {
        hide();
        return;
      }
      if (activeElRef.current === target) return;

      clearTimer();
      activeElRef.current = target;
      const text = target.getAttribute('data-tooltip') || '';
      if (!text) return;

      timerRef.current = window.setTimeout(() => {
        if (activeElRef.current !== target || !document.contains(target)) return;
        const rect = target.getBoundingClientRect();
        const preferTop = rect.top > 56;
        const rawX = rect.left + rect.width / 2;
        const clampedX = Math.min(window.innerWidth - 16, Math.max(16, rawX));
        const y = preferTop ? rect.top - 8 : rect.bottom + 8;
        setTip({
          text,
          x: clampedX,
          y,
          placement: preferTop ? 'top' : 'bottom',
        });
      }, 320);
    };

    const onPointerOut = (e: PointerEvent) => {
      const active = activeElRef.current;
      if (!active) return;
      const related = e.relatedTarget;
      if (related instanceof Node && active.contains(related)) return;
      hide();
    };

    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerout', onPointerOut, true);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('scroll', hide, true);
    window.addEventListener('keydown', hide, true);
    window.addEventListener('blur', hide);

    return () => {
      clearTimer();
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerout', onPointerOut, true);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('scroll', hide, true);
      window.removeEventListener('keydown', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, [showTooltips]);

  if (!showTooltips || !tip) return null;

  return (
    <div
      className={`ucl-tooltip ${tip.placement}`}
      role="tooltip"
      style={{ left: tip.x, top: tip.y }}
    >
      {tip.text}
    </div>
  );
};
