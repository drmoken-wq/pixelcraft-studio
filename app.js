import { initUI } from './js/ui.js';
import { createStarterStudioCanvas } from './js/tools-meme.js';
import { emit } from './js/state.js';

document.addEventListener('DOMContentLoaded', () => {
  // Initialize starter studio project so all tools are immediately testable
  createStarterStudioCanvas();

  // Boot UI, Viewport Renderer, Layers & Tool Panels
  initUI();
  emit('stateChange');

  // Register Service Worker & check for fresh updates on launch
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }
});
