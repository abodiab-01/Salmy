import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initTheme } from './lib/theme.ts';
import { initLanguage } from './lib/i18n.ts';

initTheme();
initLanguage();

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const editable = target.closest('input, textarea, [contenteditable="true"]');
  if (!editable) return false;
  if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
    return !editable.readOnly && !editable.disabled;
  }
  return true;
}

document.addEventListener('contextmenu', (e) => {
  if (!isEditableTarget(e.target)) {
    e.preventDefault();
  }
});

document.addEventListener('selectstart', (e) => {
  if (!isEditableTarget(e.target)) {
    e.preventDefault();
  }
});

// Prevent pinch zoom (iOS Safari gesture events)
const preventGesture = (e: Event) => {
  e.preventDefault();
};
document.addEventListener('gesturestart', preventGesture, { passive: false });
document.addEventListener('gesturechange', preventGesture, { passive: false });
document.addEventListener('gestureend', preventGesture, { passive: false });

// Prevent multi-touch pinch zoom on touch devices
document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches.length > 1) {
      e.preventDefault();
    }
  },
  { passive: false }
);

// Prevent double-tap zoom on non-interactive, non-editable areas
let lastTouchEndAt = 0;
document.addEventListener(
  'touchend',
  (e) => {
    const target = e.target;
    if (
      target instanceof HTMLElement &&
      target.closest('button, a, input, textarea, select, label, [role="button"], [role="switch"]')
    ) {
      return;
    }
    const now = Date.now();
    if (now - lastTouchEndAt <= 300) {
      e.preventDefault();
    }
    lastTouchEndAt = now;
  },
  { passive: false }
);

// Prevent trackpad pinch / Ctrl+wheel zoom on desktop
document.addEventListener(
  'wheel',
  (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
    }
  },
  { passive: false }
);

// Prevent keyboard zoom shortcuts (Ctrl/Cmd + +, -, =, 0)
document.addEventListener('keydown', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  if (
    e.key === '+' ||
    e.key === '-' ||
    e.key === '=' ||
    e.key === '0' ||
    e.code === 'Equal' ||
    e.code === 'Minus' ||
    e.code === 'Digit0' ||
    e.code === 'NumpadAdd' ||
    e.code === 'NumpadSubtract' ||
    e.code === 'Numpad0'
  ) {
    e.preventDefault();
  }
});

createRoot(document.getElementById('root')!).render(<App />);
