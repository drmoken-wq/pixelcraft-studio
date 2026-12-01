import { initUI } from './js/ui.js';
import { initEmptyStudioWorkspace } from './js/tools-meme.js';
import { emit } from './js/state.js';

document.addEventListener('DOMContentLoaded', () => {
  initEmptyStudioWorkspace();
  initUI();
  emit('stateChange');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }
});
