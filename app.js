import { initUI } from './js/ui.js';
import { createStarterStudioCanvas } from './js/tools-meme.js';
import { emit } from './js/state.js';

document.addEventListener('DOMContentLoaded', () => {
  // Initialize starter studio project so all tools are immediately testable
  createStarterStudioCanvas();

  // Boot UI, Viewport Renderer, Layers & Tool Panels
  initUI();
  emit('stateChange');

  // Register Service Worker for offline PWA support
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Service worker registration skipped on non-HTTPS local file origins
    });
  }
});
