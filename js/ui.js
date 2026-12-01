import {
  store, getActiveLayer, createLayer, duplicateLayer, deleteLayer,
  reorderLayers, moveLayer, renameLayer, mergeLayerDown,
  pushHistory, undo, redo, screenToDoc, docToScreen,
  cloneCanvas, on, emit
} from './state.js';
import { DEFAULT_ADJUSTMENTS, FILTER_PRESETS } from './filters.js';
import {
  renderViewport, renderComposite, getTransformHandleAt, sampleDocumentColor
} from './renderer.js';
import {
  beginBrushStroke, continueBrushStroke, endBrushStroke
} from './tools-brush.js';
import {
  paintMaskAt, applyMagicWand, executeLassoCutout,
  getSavedStickers, placeStickerFromDataUrl
} from './tools-cutout.js';
import {
  AVAILABLE_FONTS, addTextLayer, generateClassicMeme,
  generateModernCaptionHeader, buildTwoImageCollage, addShapeLayer,
  applyCanvasAspectRatio, canCropActiveLayer, initCropBox, applyCropBox, resizeDocument,
  initEmptyStudioWorkspace
} from './tools-meme.js';

const TOOLS = [
  { id: 'select',  label: 'Move',      icon: 'mouse-pointer-2',    hint: 'Move, Resize & Rotate (V)' },
  { id: 'fit',     label: 'Fit',       icon: 'maximize-2',         hint: 'Smart Borders & Aspect Ratios' },
  { id: 'crop',    label: 'Crop',      icon: 'crop',               hint: 'Crop, Straighten & Resize (C)' },
  { id: 'adjust',  label: 'Adjust',    icon: 'sliders-horizontal', hint: 'Light, Color & Unsharp Mask' },
  { id: 'filters', label: 'Filters',   icon: 'wand-2',             hint: 'One-Click Creative Presets' },
  { id: 'clone',   label: 'Clone',     icon: 'stamp',              hint: 'Alt+Click or Drag Reticle (S)' },
  { id: 'heal',    label: 'Heal',      icon: 'bandage',            hint: 'Spot Healing Brush' },
  { id: 'mosaic',  label: 'Mosaic',    icon: 'grid-3x3',           hint: 'Pixelate / Censor Brush' },
  { id: 'blur',    label: 'Blur',      icon: 'droplet',            hint: 'Selective & Tilt-Shift Blur' },
  { id: 'liquify', label: 'Liquify',   icon: 'waves',              hint: 'Meme Warp (Push/Bloat/Pucker)' },
  { id: 'cutout',  label: 'Cutout',    icon: 'scissors',           hint: 'Eraser, Wand & Lasso (E)' },
  { id: 'text',    label: 'Meme/Text', icon: 'type',               hint: 'Arabic & English Typography (T)' },
  { id: 'draw',    label: 'Draw',      icon: 'paintbrush',         hint: 'Pen, Airbrush, Neon (B)' },
  { id: 'shapes',  label: 'Shapes',    icon: 'shapes',             hint: 'Arrows, Bubbles & Starbursts' }
];

const TEXT_SWATCHES = ['#ffffff', '#000000', '#facc15', '#ec4899', '#7c3aed', '#ef4444', '#22c55e', '#38bdf8'];

let canvasEl, ctx, viewportEl;
let needsRender = true;
let pointerMode = null; // 'pan' | 'pinch' | 'transform' | 'brush' | 'crop' | 'cloneTarget' | 'tiltShift' | 'lasso' | 'mask'
let transformState = null;
let dragLayerIdx = null;
let exportFormat = 'image/png';
let exportQuality = 0.92;
let exportSizeTimer = null;

// Mobile Bottom Sheet State ('none' | 'tool' | 'layers')
let mobileSheet = 'none';

// Multi-Touch Gesture & Stroke Revert State
const activePointers = new Map();
let pinchState = null;
let preStrokeBackup = null;
let lastTapInfo = { time: 0, x: 0, y: 0, layerId: null };
let editingTextLayerId = null;

function isMobileView() {
  return window.innerWidth < 768;
}

export function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('opacity-0');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('opacity-0'), 2000);
}

export function initUI() {
  canvasEl = document.getElementById('mainCanvas');
  ctx = canvasEl.getContext('2d');
  viewportEl = document.getElementById('viewportContainer');

  buildToolDock();
  bindHeaderEvents();
  bindViewportEvents();
  bindLayerControls();
  bindTextModal();
  bindExportModal();
  bindExitGuard();
  bindKeyboardShortcuts();

  on('render', () => { needsRender = true; });
  on('stateChange', () => {
    if (store.activeTool === 'crop' && store.cropBox?.target === 'layer' && store.cropBox.layerId !== store.activeLayerId) {
      initCropBox('layer');
    }
    renderLayersPanel();
    renderContextualPanel();
    updateHeaderUI();
    needsRender = true;
  });
  on('historyChange', updateHeaderUI);
  on('fitViewport', fitDocumentToViewport);

  window.addEventListener('resize', () => {
    syncDockHeightVar();
    resizeViewportCanvas();
    syncMobileSheets();
  });

  syncDockHeightVar();
  resizeViewportCanvas();
  syncMobileSheets();
  fitDocumentToViewport();

  function loop() {
    if (needsRender) {
      renderViewport(ctx, canvasEl);
      needsRender = false;
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

function syncDockHeightVar() {
  const dock = document.getElementById('toolDock');
  if (dock && isMobileView()) {
    document.documentElement.style.setProperty('--dock-height', `${dock.offsetHeight}px`);
  }
}

function getViewSize() {
  return {
    vw: canvasEl._cssWidth || canvasEl.width,
    vh: canvasEl._cssHeight || canvasEl.height
  };
}

function resizeViewportCanvas() {
  const rect = viewportEl.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const cssW = Math.max(100, Math.floor(rect.width));
  const cssH = Math.max(100, Math.floor(rect.height));
  canvasEl._cssWidth = cssW;
  canvasEl._cssHeight = cssH;
  canvasEl._dpr = dpr;
  canvasEl.width = Math.round(cssW * dpr);
  canvasEl.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  needsRender = true;
}

function getMobileBottomObstruction() {
  if (!isMobileView() || mobileSheet === 'none') return 0;
  const el = mobileSheet === 'tool'
    ? document.getElementById('toolPropsSection')
    : document.getElementById('layersSection');
  return el ? el.offsetHeight : 0;
}

function syncMobileSheets() {
  const toolSec = document.getElementById('toolPropsSection');
  const layerSec = document.getElementById('layersSection');

  const toolOpen = mobileSheet === 'tool';
  const layerOpen = mobileSheet === 'layers';

  toolSec.classList.toggle('mobile-sheet-open', toolOpen);
  toolSec.classList.toggle('mobile-sheet-closed', !toolOpen);

  layerSec.classList.toggle('mobile-sheet-open', layerOpen);
  layerSec.classList.toggle('mobile-sheet-closed', !layerOpen);
}

export function fitDocumentToViewport() {
  const obs = getMobileBottomObstruction();
  const padX = isMobileView() ? 24 : 72;
  const padY = isMobileView() ? 36 : 72;
  const availW = Math.max(80, getViewSize().vw - padX);
  const availH = Math.max(80, getViewSize().vh - obs - padY);

  const zx = availW / store.doc.width;
  const zy = availH / store.doc.height;
  store.viewport.zoom = Math.max(0.05, Math.min(2.5, Math.min(zx, zy)));
  store.viewport.panX = 0;
  store.viewport.panY = -obs / 2;
  updateHeaderUI();
  needsRender = true;
}

function syncStartHub() {
  const hub = document.getElementById('startHubOverlay');
  if (!hub) return;
  const isEmpty = store.layers.length === 0;
  hub.classList.toggle('hidden', !isEmpty);
}

function updateHeaderUI() {
  syncStartHub();
  const zoomLbl = document.getElementById('zoomLabel');
  if (zoomLbl) zoomLbl.textContent = `${Math.round(store.viewport.zoom * 100)}%`;

  document.getElementById('docDimensionsBadge').textContent = `${store.doc.width} × ${store.doc.height}`;
  document.getElementById('btnUndo').disabled = store.history.index <= 0;
  document.getElementById('btnRedo').disabled = store.history.index >= store.history.stack.length - 1;

  const countBadge = document.getElementById('mobileLayerCount');
  if (countBadge) countBadge.textContent = String(store.layers.length);

  const toolDef = TOOLS.find((t) => t.id === store.activeTool);
  if (toolDef) {
    document.getElementById('activeToolHint').textContent = toolDef.hint;
  }

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === store.activeTool);
  });
}

export function deselectLayer(silent = false) {
  if (!store.activeLayerId) return false;
  store.activeLayerId = null;
  store.viewport.snapGuides = { x: null, y: null };
  emit('stateChange');
  emit('render');
  if (!silent) showToast('Deselected');
  return true;
}

function selectTool(toolId, autoOpenMobile = true) {
  store.activeTool = toolId;
  store.doc.fit.eyedropperActive = false;

  const needsRasterLayer = ['adjust', 'filters', 'clone', 'heal', 'mosaic', 'blur', 'liquify', 'cutout', 'draw'];
  if (!store.activeLayerId && needsRasterLayer.includes(toolId) && store.layers.length > 0) {
    const candidate = [...store.layers].reverse().find((l) => l.visible && (l.type === 'image' || l.type === 'paint'))
      || store.layers[store.layers.length - 1];
    store.activeLayerId = candidate.id;
  }

  if (toolId === 'crop' && !store.cropBox) {
    initCropBox();
  } else if (toolId !== 'crop') {
    store.cropBox = null;
  }

  if (toolId === 'text' && getActiveLayer()?.type !== 'text') {
    addTextLayer({ text: 'TAP TWICE TO EDIT' });
  }

  renderContextualPanel();
  updateHeaderUI();

  if (isMobileView() && autoOpenMobile) {
    mobileSheet = 'tool';
    syncMobileSheets();
    requestAnimationFrame(() => fitDocumentToViewport());
  }
  needsRender = true;
}

function buildToolDock() {
  const dock = document.getElementById('toolDock');
  dock.innerHTML = TOOLS.map((t) => `
    <button class="tool-btn ${t.id === store.activeTool ? 'active' : ''}" data-tool="${t.id}" title="${t.hint}">
      <i data-lucide="${t.icon}" class="w-4 h-4"></i>
      <span>${t.label}</span>
    </button>
  `).join('');

  dock.addEventListener('click', (e) => {
    const btn = e.target.closest('.tool-btn');
    if (!btn) return;
    selectTool(btn.dataset.tool, true);
  });
  lucide.createIcons();
}

// ============================================================================
// IMAGE IMPORT & HEADER CONTROLS
// ============================================================================
export function loadImageFile(file, asNewLayer = false) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const c = document.createElement('canvas');
      c.width = iw;
      c.height = ih;
      const cCtx = c.getContext('2d');
      cCtx.imageSmoothingEnabled = true;
      cCtx.imageSmoothingQuality = 'high';
      cCtx.drawImage(img, 0, 0, iw, ih);

      if (!asNewLayer) {
        store.doc.width = img.width;
        store.doc.height = img.height;
        store.doc.fit.mode = 'transparent';
        store.doc.fit.padding = 0;
        store.doc.fit.borderRadius = 0;
        store.originalSnapshot = cloneCanvas(c);

        const baseLayer = createLayer({
          name: file.name.replace(/\.[^.]+$/, '') || 'Background',
          type: 'image',
          width: img.width,
          height: img.height,
          x: img.width / 2,
          y: img.height / 2,
          sourceCanvas: c
        });
        store.layers = [baseLayer];
        store.activeLayerId = baseLayer.id;
        store.history.stack = [];
        store.history.index = -1;
        pushHistory('Open Image');
        fitDocumentToViewport();
      } else {
        const scale = Math.min(1, (store.doc.width * 0.75) / img.width, (store.doc.height * 0.75) / img.height);
        const layer = createLayer({
          name: file.name.replace(/\.[^.]+$/, '') || 'Image Layer',
          type: 'image',
          width: Math.round(img.width * scale),
          height: Math.round(img.height * scale),
          x: store.doc.width / 2,
          y: store.doc.height / 2,
          sourceCanvas: c
        });
        store.layers.push(layer);
        store.activeLayerId = layer.id;
        pushHistory('Add Image Layer');
      }

      emit('stateChange');
      emit('render');
      showToast(asNewLayer ? 'Added image layer' : `Opened ${img.width}×${img.height}`);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function bindHeaderEvents() {
  const openMenu = document.getElementById('btnOpenMenu');
  const openDrop = document.getElementById('openDropdown');
  openMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    openDrop.classList.toggle('hidden');
  });
  document.addEventListener('click', () => openDrop.classList.add('hidden'));

  const inputOpen = document.getElementById('fileInputOpen');
  const inputLayer = document.getElementById('fileInputLayer');
  const inputCollage = document.getElementById('fileInputCollage');

  document.getElementById('btnOpenNew').addEventListener('click', () => inputOpen.click());
  document.getElementById('btnAddImageLayer').addEventListener('click', () => inputLayer.click());

  inputOpen.addEventListener('change', (e) => {
    if (e.target.files[0]) loadImageFile(e.target.files[0], false);
    e.target.value = '';
  });
  inputLayer.addEventListener('change', (e) => {
    if (e.target.files[0]) loadImageFile(e.target.files[0], true);
    e.target.value = '';
  });
  inputCollage.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => buildTwoImageCollage(img, inputCollage.dataset.layout || 'side-by-side');
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  const createBlankProject = (bgColor = '#ffffff', layerName = 'Paint Layer') => {
    store.doc.width = 1080;
    store.doc.height = 1080;
    store.doc.fit.mode = 'solid';
    store.doc.fit.solidColor = bgColor;
    store.doc.fit.padding = 0;
    store.doc.fit.borderRadius = 0;
    const layer = createLayer({ name: layerName, type: 'paint', width: 1080, height: 1080 });
    store.layers = [layer];
    store.activeLayerId = layer.id;
    pushHistory('New Project');
    fitDocumentToViewport();
    emit('stateChange');
  };

  document.getElementById('btnNewBlank').addEventListener('click', () => createBlankProject('#ffffff', 'Paint Layer'));

  document.getElementById('hubOpenImage')?.addEventListener('click', () => inputOpen.click());
  document.getElementById('hubNewProject')?.addEventListener('click', () => {
    createBlankProject('#181b20', 'Project Layer');
    showToast('تم إنشاء بروجيكت جديد');
  });
  document.getElementById('hubNewMeme')?.addEventListener('click', () => {
    createBlankProject('#0f1115', 'Meme Base');
    selectTool('text', true);
    addTextLayer({ text: 'اكتب نص الميم هنا' });
  });
  document.getElementById('hubPasteImage')?.addEventListener('click', () => {
    document.getElementById('btnPasteClipboard')?.click();
  });

  document.getElementById('btnPasteClipboard').addEventListener('click', async () => {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          loadImageFile(new File([blob], 'pasted.png', { type: imgType }), store.layers.length > 0);
          return;
        }
      }
      showToast('No image in clipboard');
    } catch {
      showToast('Press Ctrl+V to paste image');
    }
  });

  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) loadImageFile(file, store.layers.length > 0);
        break;
      }
    }
  });

  const dropOverlay = document.getElementById('dropOverlay');
  viewportEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropOverlay.classList.remove('hidden');
  });
  viewportEl.addEventListener('dragleave', () => dropOverlay.classList.add('hidden'));
  viewportEl.addEventListener('drop', (e) => {
    e.preventDefault();
    dropOverlay.classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (file) loadImageFile(file, e.shiftKey);
  });

  document.getElementById('btnUndo').addEventListener('click', () => { if (undo()) showToast('Undo'); });
  document.getElementById('btnRedo').addEventListener('click', () => { if (redo()) showToast('Redo'); });

  // Hold-to-Compare (Guaranteed non-sticking on Android touchscreens)
  const btnCompare = document.getElementById('btnCompare');
  const compareBadge = document.getElementById('compareBadge');
  const startCompare = (e) => {
    e.preventDefault();
    store.viewport.isComparing = true;
    compareBadge.classList.remove('hidden');
    needsRender = true;
  };
  const endCompare = () => {
    if (!store.viewport.isComparing) return;
    store.viewport.isComparing = false;
    compareBadge.classList.add('hidden');
    needsRender = true;
  };
  btnCompare.addEventListener('pointerdown', startCompare);
  btnCompare.addEventListener('pointerup', endCompare);
  btnCompare.addEventListener('pointercancel', endCompare);
  btnCompare.addEventListener('pointerleave', endCompare);
  btnCompare.addEventListener('touchend', endCompare);
  btnCompare.addEventListener('touchcancel', endCompare);
  window.addEventListener('pointerup', endCompare);
  window.addEventListener('blur', endCompare);

  // Zoom & Fit Controls
  document.getElementById('btnZoomIn')?.addEventListener('click', () => setZoom(store.viewport.zoom * 1.25));
  document.getElementById('btnZoomOut')?.addEventListener('click', () => setZoom(store.viewport.zoom / 1.25));
  document.getElementById('btnZoomFit')?.addEventListener('click', fitDocumentToViewport);
  document.getElementById('btnZoom100')?.addEventListener('click', () => setZoom(1));
  document.getElementById('btnMobileFit')?.addEventListener('click', fitDocumentToViewport);
  document.getElementById('btnQuickCopy')?.addEventListener('click', copyCompositeToClipboard);

  // Mobile Bottom Sheet Toggles
  document.getElementById('btnCloseToolSheet').addEventListener('click', () => {
    mobileSheet = 'none';
    syncMobileSheets();
    requestAnimationFrame(() => fitDocumentToViewport());
  });

  document.getElementById('btnMobileLayers').addEventListener('click', () => {
    mobileSheet = mobileSheet === 'layers' ? 'none' : 'layers';
    syncMobileSheets();
    requestAnimationFrame(() => fitDocumentToViewport());
  });

  document.getElementById('btnCloseLayersSheet').addEventListener('click', () => {
    mobileSheet = 'none';
    syncMobileSheets();
    requestAnimationFrame(() => fitDocumentToViewport());
  });
}

function setZoom(newZoom, anchorScreen = null) {
  const clamped = Math.max(0.05, Math.min(8, newZoom));
  if (anchorScreen) {
    const before = screenToDoc(anchorScreen.x, anchorScreen.y, getViewSize().vw, getViewSize().vh);
    store.viewport.zoom = clamped;
    const after = docToScreen(before.x, before.y, getViewSize().vw, getViewSize().vh);
    store.viewport.panX += anchorScreen.x - after.x;
    store.viewport.panY += anchorScreen.y - after.y;
  } else {
    store.viewport.zoom = clamped;
  }
  updateHeaderUI();
  needsRender = true;
}

// ============================================================================
// MULTI-TOUCH GESTURE ENGINE & INTERACTIVE CANVAS POINTERS
// ============================================================================
function revertInProgressSingleFingerOp() {
  if (!preStrokeBackup) return;
  const b = preStrokeBackup;
  if (b.kind === 'brush' && b.layer) {
    endBrushStroke();
    b.layer.sourceCanvas = b.sourceCanvas;
    b.layer.dirty = true;
  } else if (b.kind === 'mask' && b.layer) {
    b.layer.maskCanvas = b.maskCanvas;
  } else if (b.kind === 'transform' && b.layer) {
    b.layer.x = b.orig.x;
    b.layer.y = b.orig.y;
    b.layer.width = b.orig.width;
    b.layer.height = b.orig.height;
    b.layer.rotation = b.orig.rotation;
    if (b.layer.type === 'text' && b.layer.textProps) {
      b.layer.textProps.fontSize = b.orig.fontSize;
    }
    store.viewport.snapGuides = { x: null, y: null };
  } else if (b.kind === 'crop' && store.cropBox) {
    store.cropBox = { ...b.orig };
  } else if (b.kind === 'lasso') {
    store.cutout.lassoPoints = [];
  }
  preStrokeBackup = null;
}

function getTwoPointerMetrics() {
  const pts = Array.from(activePointers.values());
  const p1 = pts[0], p2 = pts[1];
  return {
    dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
    midX: (p1.x + p2.x) / 2,
    midY: (p1.y + p2.y) / 2
  };
}

function clampCropBox(c, handle, orig, dx, dy) {
  const MIN = 32;
  const maxW = store.doc.width;
  const maxH = store.doc.height;

  if (handle === 'move') {
    c.x = Math.max(0, Math.min(maxW - c.w, orig.x + dx));
    c.y = Math.max(0, Math.min(maxH - c.h, orig.y + dy));
    return;
  }

  let left = orig.x;
  let top = orig.y;
  let right = orig.x + orig.w;
  let bottom = orig.y + orig.h;

  if (handle.includes('l')) left = Math.max(0, Math.min(right - MIN, orig.x + dx));
  if (handle.includes('r')) right = Math.min(maxW, Math.max(left + MIN, orig.x + orig.w + dx));
  if (handle.includes('t')) top = Math.max(0, Math.min(bottom - MIN, orig.y + dy));
  if (handle.includes('b')) bottom = Math.min(maxH, Math.max(top + MIN, orig.y + orig.h + dy));

  let w = Math.max(MIN, right - left);
  let h = Math.max(MIN, bottom - top);

  if (c.aspect) {
    h = w / c.aspect;
    if (handle.includes('t')) top = bottom - h;
    if (top < 0) { top = 0; h = bottom; w = h * c.aspect; }
    if (top + h > maxH) { h = maxH - top; w = h * c.aspect; }
    if (handle.includes('l')) left = right - w;
    if (left < 0) { left = 0; w = right; h = w / c.aspect; }
    if (left + w > maxW) { w = maxW - left; h = w / c.aspect; }
    w = Math.max(MIN, w);
    h = Math.max(MIN, h);
  }

  c.x = Math.max(0, Math.min(maxW - MIN, left));
  c.y = Math.max(0, Math.min(maxH - MIN, top));
  c.w = Math.max(MIN, Math.min(maxW - c.x, w));
  c.h = Math.max(MIN, Math.min(maxH - c.y, h));
}

function bindViewportEvents() {
  let lastPan = null;

  canvasEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();

    // Ctrl/Cmd + Wheel -> Zoom anchored at cursor
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setZoom(store.viewport.zoom * factor, { x: e.clientX - rect.left, y: e.clientY - rect.top });
      return;
    }

    // Shift + Wheel -> Horizontal Scroll (Left / Right)
    if (e.shiftKey && e.deltaX === 0) {
      store.viewport.panX -= e.deltaY;
    } else {
      // Normal Wheel / Two-Finger Trackpad Scroll -> Vertical & Horizontal Pan
      store.viewport.panX -= e.deltaX;
      store.viewport.panY -= e.deltaY;
    }
    needsRender = true;
  }, { passive: false });

  canvasEl.addEventListener('pointerdown', (e) => {
    canvasEl.setPointerCapture(e.pointerId);
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const isTouch = e.pointerType === 'touch';

    activePointers.set(e.pointerId, { x: sx, y: sy, pointerType: e.pointerType });

    // Multi-Touch Takeover (>= 2 fingers): Revert accidental single-finger stroke & start pinch/pan
    if (activePointers.size >= 2) {
      revertInProgressSingleFingerOp();
      pointerMode = 'pinch';
      transformState = null;
      pinchState = getTwoPointerMetrics();
      needsRender = true;
      return;
    }

    const docPt = screenToDoc(sx, sy, getViewSize().vw, getViewSize().vh);

    // Spacebar or Middle-Click Pan
    if (e.button === 1 || store.viewport.spacePressed) {
      pointerMode = 'pan';
      lastPan = { x: e.clientX, y: e.clientY };
      return;
    }

    // Fit Eyedropper
    if (store.activeTool === 'fit' && store.doc.fit.eyedropperActive) {
      const hex = sampleDocumentColor(docPt.x, docPt.y);
      store.doc.fit.solidColor = hex;
      store.doc.fit.eyedropperActive = false;
      pushHistory('Sample Border Color');
      emit('stateChange');
      showToast(`Picked ${hex}`);
      return;
    }

    // Crop Box Handles (Touch-friendly 24px radius)
    if (store.activeTool === 'crop' && store.cropBox) {
      const c = store.cropBox;
      const hitR = isTouch ? 24 : 16;
      const tl = docToScreen(c.x, c.y, getViewSize().vw, getViewSize().vh);
      const br = docToScreen(c.x + c.w, c.y + c.h, getViewSize().vw, getViewSize().vh);
      const corners = [
        { name: 'tl', x: tl.x, y: tl.y },
        { name: 'tr', x: br.x, y: tl.y },
        { name: 'bl', x: tl.x, y: br.y },
        { name: 'br', x: br.x, y: br.y }
      ];
      for (const h of corners) {
        if (Math.hypot(sx - h.x, sy - h.y) <= hitR) {
          pointerMode = 'crop';
          preStrokeBackup = { kind: 'crop', orig: { ...c } };
          transformState = { handle: h.name, startDoc: docPt, orig: { ...c } };
          return;
        }
      }
      if (docPt.x >= c.x && docPt.x <= c.x + c.w && docPt.y >= c.y && docPt.y <= c.y + c.h) {
        pointerMode = 'crop';
        preStrokeBackup = { kind: 'crop', orig: { ...c } };
        transformState = { handle: 'move', startDoc: docPt, orig: { ...c } };
      }
      return;
    }

    // Clone Stamp Crosshair Target vs Brush
    if (store.activeTool === 'clone') {
      const srcScreen = docToScreen(store.clone.sourceDoc.x, store.clone.sourceDoc.y, getViewSize().vw, getViewSize().vh);
      const hitR = isTouch ? 28 : 20;
      if (!e.altKey && Math.hypot(sx - srcScreen.x, sy - srcScreen.y) <= hitR) {
        pointerMode = 'cloneTarget';
        return;
      }
      const layer = getActiveLayer();
      const backupCanvas = layer?.sourceCanvas ? cloneCanvas(layer.sourceCanvas) : null;
      if (beginBrushStroke(docPt, e.altKey)) {
        pointerMode = 'brush';
        preStrokeBackup = { kind: 'brush', layer, sourceCanvas: backupCanvas };
      } else {
        showToast('Clone Source Set');
      }
      needsRender = true;
      return;
    }

    // Tilt-Shift Focal Ring Handles
    if (store.activeTool === 'blur' && store.selectiveBlur.mode === 'tiltshift' && store.doc.tiltShift.enabled) {
      const ts = store.doc.tiltShift;
      const hitR = isTouch ? 26 : 18;
      const center = docToScreen(ts.x, ts.y, getViewSize().vw, getViewSize().vh);
      const rEdge = { x: center.x + ts.radius * store.viewport.zoom, y: center.y };
      if (Math.hypot(sx - rEdge.x, sy - rEdge.y) <= hitR) {
        pointerMode = 'tiltShift';
        transformState = { part: 'radius' };
        return;
      }
      if (Math.hypot(sx - center.x, sy - center.y) <= hitR + 4) {
        pointerMode = 'tiltShift';
        transformState = { part: 'center' };
        return;
      }
    }

    // Cutout Tool
    if (store.activeTool === 'cutout') {
      const mode = store.cutout.mode;
      const layer = getActiveLayer();
      if (mode === 'erase' || mode === 'restore') {
        preStrokeBackup = layer?.maskCanvas ? { kind: 'mask', layer, maskCanvas: cloneCanvas(layer.maskCanvas) } : null;
        pointerMode = 'mask';
        paintMaskAt(docPt);
        needsRender = true;
      } else if (mode === 'wand') {
        applyMagicWand(docPt);
      } else if (mode === 'lasso') {
        pointerMode = 'lasso';
        preStrokeBackup = { kind: 'lasso' };
        store.cutout.lassoPoints = [docPt];
        needsRender = true;
      }
      return;
    }

    // Pixel Brushes (Draw, Heal, Mosaic, Liquify, Selective Blur)
    if (['draw', 'heal', 'mosaic', 'liquify'].includes(store.activeTool) ||
        (store.activeTool === 'blur' && store.selectiveBlur.mode === 'brush')) {
      const layer = getActiveLayer();
      const backupCanvas = layer?.sourceCanvas ? cloneCanvas(layer.sourceCanvas) : null;
      if (beginBrushStroke(docPt, e.altKey)) {
        pointerMode = 'brush';
        preStrokeBackup = { kind: 'brush', layer, sourceCanvas: backupCanvas };
        needsRender = true;
      }
      return;
    }

    // Select / Move / Resize / Rotate + Double-Tap Text Edit
    if (['select', 'text', 'shapes'].includes(store.activeTool)) {
      let active = getActiveLayer();
      let handle = active ? getTransformHandleAt(sx, sy, active, getViewSize().vw, getViewSize().vh, isTouch) : null;

      if (!handle) {
        for (let i = store.layers.length - 1; i >= 0; i--) {
          const l = store.layers[i];
          if (!l.visible) continue;
          const h = getTransformHandleAt(sx, sy, l, getViewSize().vw, getViewSize().vh, isTouch);
          if (h) {
            store.activeLayerId = l.id;
            active = l;
            handle = h;
            emit('stateChange');
            break;
          }
        }
      }

      // Clicking empty space outside all layers deselects the current layer
      if (!handle) {
        if (store.activeLayerId) {
          deselectLayer(true);
        }
        return;
      }

      // Check Double-Tap / Double-Click on Text Layer
      if (active && active.type === 'text' && handle === 'move') {
        const now = Date.now();
        if (lastTapInfo.layerId === active.id && (now - lastTapInfo.time) < 340 &&
            Math.hypot(sx - lastTapInfo.x, sy - lastTapInfo.y) < 32) {
          lastTapInfo = { time: 0, x: 0, y: 0, layerId: null };
          openTextEditModal(active);
          return;
        }
        lastTapInfo = { time: now, x: sx, y: sy, layerId: active.id };
      }

      if (active && !active.locked && handle) {
        const orig = {
          x: active.x,
          y: active.y,
          width: active.width,
          height: active.height,
          rotation: active.rotation,
          fontSize: active.textProps?.fontSize || 40
        };
        pointerMode = 'transform';
        preStrokeBackup = { kind: 'transform', layer: active, orig: { ...orig } };
        transformState = { handle, startDoc: docPt, orig };
      }
    }
  });

  canvasEl.addEventListener('pointermove', (e) => {
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: sx, y: sy, pointerType: e.pointerType });
    }

    // Simultaneous 2-Finger Pinch-Zoom + 2-Finger Pan
    if (pointerMode === 'pinch' && activePointers.size >= 2 && pinchState) {
      const curr = getTwoPointerMetrics();
      store.viewport.panX += curr.midX - pinchState.midX;
      store.viewport.panY += curr.midY - pinchState.midY;
      setZoom(store.viewport.zoom * (curr.dist / pinchState.dist), { x: curr.midX, y: curr.midY });
      pinchState = curr;
      return;
    }

    if (pointerMode === 'pinch') return;

    const docPt = screenToDoc(sx, sy, getViewSize().vw, getViewSize().vh);
    store.viewport.cursorDoc = docPt;

    if (pointerMode === 'pan' && lastPan) {
      store.viewport.panX += e.clientX - lastPan.x;
      store.viewport.panY += e.clientY - lastPan.y;
      lastPan = { x: e.clientX, y: e.clientY };
      needsRender = true;
      return;
    }

    if (pointerMode === 'cloneTarget') {
      store.clone.sourceDoc = { x: docPt.x, y: docPt.y };
      store.clone.strokeDelta = null;
      needsRender = true;
      return;
    }

    if (pointerMode === 'tiltShift' && transformState) {
      const ts = store.doc.tiltShift;
      if (transformState.part === 'center') {
        ts.x = docPt.x;
        ts.y = docPt.y;
      } else {
        ts.radius = Math.max(30, Math.hypot(docPt.x - ts.x, docPt.y - ts.y));
      }
      needsRender = true;
      return;
    }

    if (pointerMode === 'mask') {
      paintMaskAt(docPt);
      needsRender = true;
      return;
    }

    if (pointerMode === 'lasso') {
      store.cutout.lassoPoints.push(docPt);
      needsRender = true;
      return;
    }

    if (pointerMode === 'brush') {
      continueBrushStroke(docPt);
      needsRender = true;
      return;
    }

    if (pointerMode === 'crop' && store.cropBox && transformState) {
      const { handle, startDoc, orig } = transformState;
      clampCropBox(store.cropBox, handle, orig, docPt.x - startDoc.x, docPt.y - startDoc.y);
      needsRender = true;
      return;
    }

    if (pointerMode === 'transform' && transformState) {
      const layer = getActiveLayer();
      if (!layer) return;
      const { handle, startDoc, orig } = transformState;
      const dx = docPt.x - startDoc.x;
      const dy = docPt.y - startDoc.y;

      if (handle === 'move') {
        let nx = orig.x + dx;
        let ny = orig.y + dy;
        const snapThresh = 8 / store.viewport.zoom;
        const cx = store.doc.width / 2;
        const cy = store.doc.height / 2;

        if (Math.abs(nx - cx) < snapThresh) { nx = cx; store.viewport.snapGuides.x = cx; }
        else store.viewport.snapGuides.x = null;

        if (Math.abs(ny - cy) < snapThresh) { ny = cy; store.viewport.snapGuides.y = cy; }
        else store.viewport.snapGuides.y = null;

        layer.x = nx;
        layer.y = ny;
      } else if (handle === 'rot') {
        layer.rotation = Math.atan2(docPt.y - layer.y, docPt.x - layer.x) + Math.PI / 2;
      } else {
        const distStart = Math.max(10, Math.hypot(startDoc.x - orig.x, startDoc.y - orig.y));
        const distNow = Math.max(10, Math.hypot(docPt.x - orig.x, docPt.y - orig.y));
        const scale = distNow / distStart;

        if (layer.type === 'text' && layer.textProps) {
          layer.textProps.fontSize = Math.max(12, Math.round(orig.fontSize * scale));
        } else if (['tl', 'tr', 'bl', 'br'].includes(handle)) {
          layer.width = Math.max(16, orig.width * scale);
          layer.height = Math.max(16, orig.height * scale);
        } else if (['ml', 'mr'].includes(handle)) {
          layer.width = Math.max(16, orig.width + (handle === 'mr' ? dx : -dx));
        } else if (['tm', 'bm'].includes(handle)) {
          layer.height = Math.max(16, orig.height + (handle === 'bm' ? dy : -dy));
        }
      }
      needsRender = true;
      return;
    }

    needsRender = true;
  });

  const handlePointerRelease = (e) => {
    activePointers.delete(e.pointerId);

    if (pointerMode === 'pinch') {
      if (activePointers.size < 2) pinchState = null;
      if (activePointers.size === 0) pointerMode = null;
      needsRender = true;
      return;
    }

    if (pointerMode === 'transform') {
      store.viewport.snapGuides = { x: null, y: null };
      pushHistory('Transform Layer');
    } else if (pointerMode === 'brush') {
      endBrushStroke();
      pushHistory(`Brush (${store.activeTool})`);
    } else if (pointerMode === 'mask') {
      pushHistory('Mask Edit');
    } else if (pointerMode === 'tiltShift') {
      pushHistory('Tilt-Shift Blur');
    }

    pointerMode = null;
    transformState = null;
    preStrokeBackup = null;
    needsRender = true;
  };

  canvasEl.addEventListener('pointerup', handlePointerRelease);
  canvasEl.addEventListener('pointercancel', handlePointerRelease);
}

// ============================================================================
// ON-CANVAS DOUBLE-TAP / DOUBLE-CLICK TEXT EDIT MODAL
// ============================================================================
function openTextEditModal(layer) {
  if (!layer || layer.type !== 'text' || !layer.textProps) return;
  editingTextLayerId = layer.id;
  const tp = layer.textProps;

  const modal = document.getElementById('textEditModal');
  const input = document.getElementById('modalTextInput');
  const colorIn = document.getElementById('modalTextColor');
  const fontPills = document.getElementById('modalFontPills');
  const swatches = document.getElementById('modalColorSwatches');

  input.value = tp.text;
  colorIn.value = tp.color;

  fontPills.innerHTML = AVAILABLE_FONTS.map((f) => `
    <button data-font="${f.value}" class="modal-font-pill px-3 py-1.5 rounded-full text-[11px] font-semibold border ${tp.fontFamily === f.value ? 'border-studio-pink bg-studio-pink/25 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" style="font-family:'${f.value}',sans-serif">${f.value}</button>
  `).join('');

  swatches.innerHTML = TEXT_SWATCHES.map((sw) => `
    <button data-color="${sw}" class="modal-color-sw w-7 h-7 rounded-full border-2 ${tp.color.toLowerCase() === sw ? 'border-studio-pink scale-110' : 'border-white/25'}" style="background:${sw}"></button>
  `).join('');

  fontPills.querySelectorAll('.modal-font-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      tp.fontFamily = btn.dataset.font;
      openTextEditModal(layer);
      needsRender = true;
    });
  });

  swatches.querySelectorAll('.modal-color-sw').forEach((btn) => {
    btn.addEventListener('click', () => {
      tp.color = btn.dataset.color;
      colorIn.value = tp.color;
      openTextEditModal(layer);
      needsRender = true;
    });
  });

  modal.classList.remove('hidden');
  setTimeout(() => { input.focus(); input.select(); }, 30);
}

function bindTextModal() {
  const modal = document.getElementById('textEditModal');
  const input = document.getElementById('modalTextInput');
  const colorIn = document.getElementById('modalTextColor');

  input.addEventListener('input', () => {
    const layer = store.layers.find((l) => l.id === editingTextLayerId);
    if (!layer?.textProps) return;
    layer.textProps.text = input.value;
    layer.name = input.value.slice(0, 22) || 'Text Layer';
    needsRender = true;
  });

  colorIn.addEventListener('input', () => {
    const layer = store.layers.find((l) => l.id === editingTextLayerId);
    if (!layer?.textProps) return;
    layer.textProps.color = colorIn.value;
    needsRender = true;
  });

  const closeModal = () => {
    if (modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    editingTextLayerId = null;
    pushHistory('Edit Text');
    emit('stateChange');
  };

  document.getElementById('btnTextModalDone').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
}

// ============================================================================
// LAYERS PANEL (36x36px MOBILE TAP TARGETS, MOVE UP/DOWN, RENAME, MERGE DOWN)
// ============================================================================
function bindLayerControls() {
  document.getElementById('btnAddTextQuick').addEventListener('click', () => {
    addTextLayer({ text: 'NEW MEME TEXT' });
    if (isMobileView()) mobileSheet = 'none';
    syncMobileSheets();
  });

  document.getElementById('btnAddPaintQuick').addEventListener('click', () => {
    const layer = createLayer({ name: 'Paint Layer', type: 'paint' });
    store.layers.push(layer);
    store.activeLayerId = layer.id;
    pushHistory('Add Paint Layer');
    emit('stateChange');
  });

  document.getElementById('btnLayerDuplicate').addEventListener('click', () => {
    if (store.activeLayerId) duplicateLayer(store.activeLayerId);
  });

  document.getElementById('btnLayerMergeDown').addEventListener('click', () => {
    if (!store.activeLayerId || !mergeLayerDown(store.activeLayerId)) {
      showToast('Select a layer above another to merge down');
    } else {
      showToast('Merged layer down');
    }
  });

  document.getElementById('btnLayerDelete').addEventListener('click', () => {
    if (!store.activeLayerId) return;
    if (store.layers.length === 1) {
      initEmptyStudioWorkspace();
      emit('stateChange');
      showToast('تم تفريغ الكانفاس');
      return;
    }
    deleteLayer(store.activeLayerId);
  });

  document.getElementById('layerBlendSelect').addEventListener('change', (e) => {
    const l = getActiveLayer();
    if (!l) return;
    l.blendMode = e.target.value;
    pushHistory('Blend Mode');
    needsRender = true;
  });

  const opRange = document.getElementById('layerOpacityRange');
  const opVal = document.getElementById('layerOpacityVal');
  opRange.addEventListener('input', (e) => {
    const l = getActiveLayer();
    if (!l) return;
    l.opacity = Number(e.target.value) / 100;
    opVal.textContent = `${e.target.value}%`;
    needsRender = true;
  });
  opRange.addEventListener('change', () => pushHistory('Layer Opacity'));

  document.getElementById('btnLayerFlipH').addEventListener('click', () => {
    const l = getActiveLayer();
    if (!l || l.locked) return;
    l.flipX *= -1;
    pushHistory('Flip Horizontal');
    needsRender = true;
  });

  document.getElementById('btnLayerFlipV').addEventListener('click', () => {
    const l = getActiveLayer();
    if (!l || l.locked) return;
    l.flipY *= -1;
    pushHistory('Flip Vertical');
    needsRender = true;
  });

  document.getElementById('btnLayerRotate90').addEventListener('click', () => {
    const l = getActiveLayer();
    if (!l || l.locked) return;
    l.rotation += Math.PI / 2;
    pushHistory('Rotate 90°');
    needsRender = true;
  });
}

function renderLayersPanel() {
  const active = getActiveLayer();
  if (active) {
    document.getElementById('layerBlendSelect').value = active.blendMode;
    const pct = Math.round(active.opacity * 100);
    document.getElementById('layerOpacityRange').value = pct;
    document.getElementById('layerOpacityVal').textContent = `${pct}%`;
  }

  const listEl = document.getElementById('layersList');
  const total = store.layers.length;
  const reversed = [...store.layers].map((l, idx) => ({ l, idx })).reverse();

  listEl.innerHTML = reversed.map(({ l, idx }) => {
    const isSel = l.id === store.activeLayerId;
    const iconName = l.type === 'text' ? 'type' : l.type === 'shape' ? 'shapes' : l.type === 'paint' ? 'paintbrush' : 'image';
    return `
      <div class="layer-item flex items-center gap-1.5 p-1.5 rounded-xl border ${isSel ? 'border-studio-accent bg-studio-accent/15' : 'border-studio-border bg-studio-panel hover:bg-studio-hover'} cursor-pointer transition"
           draggable="true" data-idx="${idx}" data-id="${l.id}">
        <div class="w-9 h-9 rounded-lg checker-bg border border-studio-border flex items-center justify-center overflow-hidden shrink-0" data-thumb="${l.id}">
          <i data-lucide="${iconName}" class="w-4 h-4 text-gray-400"></i>
        </div>
        <div class="flex-1 min-w-0">
          <button class="layer-rename text-left w-full text-[11px] font-medium truncate block ${l.visible ? 'text-gray-100' : 'text-gray-500 line-through'}" data-id="${l.id}" title="Tap to Rename">${l.name}</button>
          <p class="text-[9px] text-gray-400 uppercase">${l.type} • ${Math.round(l.opacity * 100)}%</p>
        </div>
        <div class="flex items-center gap-0.5 shrink-0">
          <button class="layer-up w-9 h-9 md:w-6 md:h-6 rounded-lg hover:bg-gray-700 disabled:opacity-25 text-gray-300 flex items-center justify-center" data-id="${l.id}" ${idx === total - 1 ? 'disabled' : ''} title="Move Up">
            <i data-lucide="chevron-up" class="w-4 h-4 md:w-3.5 md:h-3.5"></i>
          </button>
          <button class="layer-down w-9 h-9 md:w-6 md:h-6 rounded-lg hover:bg-gray-700 disabled:opacity-25 text-gray-300 flex items-center justify-center" data-id="${l.id}" ${idx === 0 ? 'disabled' : ''} title="Move Down">
            <i data-lucide="chevron-down" class="w-4 h-4 md:w-3.5 md:h-3.5"></i>
          </button>
          <button class="layer-lock w-9 h-9 md:w-6 md:h-6 rounded-lg hover:bg-gray-700 ${l.locked ? 'text-amber-400' : 'text-gray-500'} flex items-center justify-center" data-id="${l.id}" title="Lock">
            <i data-lucide="${l.locked ? 'lock' : 'unlock'}" class="w-3.5 h-3.5 md:w-3 md:h-3"></i>
          </button>
          <button class="layer-vis w-9 h-9 md:w-6 md:h-6 rounded-lg hover:bg-gray-700 ${l.visible ? 'text-gray-200' : 'text-gray-600'} flex items-center justify-center" data-id="${l.id}" title="Visibility">
            <i data-lucide="${l.visible ? 'eye' : 'eye-off'}" class="w-4 h-4 md:w-3.5 md:h-3.5"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');

  reversed.forEach(({ l }) => {
    if (l.sourceCanvas) {
      const holder = listEl.querySelector(`[data-thumb="${l.id}"]`);
      if (holder) {
        const thumb = document.createElement('canvas');
        thumb.width = 36;
        thumb.height = 36;
        thumb.getContext('2d').drawImage(l.sourceCanvas, 0, 0, 36, 36);
        holder.innerHTML = '';
        holder.appendChild(thumb);
      }
    }
  });

  listEl.querySelectorAll('.layer-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      if (store.activeLayerId === el.dataset.id) {
        deselectLayer(true);
      } else {
        store.activeLayerId = el.dataset.id;
        emit('stateChange');
      }
    });
    el.addEventListener('dragstart', () => { dragLayerIdx = Number(el.dataset.idx); el.classList.add('dragging'); });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drag-over'); });
    el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drag-over');
      const targetIdx = Number(el.dataset.idx);
      if (dragLayerIdx !== null && dragLayerIdx !== targetIdx) reorderLayers(dragLayerIdx, targetIdx);
      dragLayerIdx = null;
    });
  });

  listEl.querySelectorAll('.layer-rename').forEach((btn) => {
    btn.addEventListener('click', () => {
      const l = store.layers.find((x) => x.id === btn.dataset.id);
      if (!l) return;
      if (store.activeLayerId !== l.id) {
        store.activeLayerId = l.id;
        emit('stateChange');
        return;
      }
      const next = window.prompt('Rename layer:', l.name);
      if (next !== null) renameLayer(l.id, next);
    });
  });

  listEl.querySelectorAll('.layer-up').forEach((btn) => {
    btn.addEventListener('click', () => moveLayer(btn.dataset.id, 1));
  });
  listEl.querySelectorAll('.layer-down').forEach((btn) => {
    btn.addEventListener('click', () => moveLayer(btn.dataset.id, -1));
  });
  listEl.querySelectorAll('.layer-vis').forEach((btn) => {
    btn.addEventListener('click', () => {
      const l = store.layers.find((x) => x.id === btn.dataset.id);
      if (l) { l.visible = !l.visible; emit('stateChange'); }
    });
  });
  listEl.querySelectorAll('.layer-lock').forEach((btn) => {
    btn.addEventListener('click', () => {
      const l = store.layers.find((x) => x.id === btn.dataset.id);
      if (l) { l.locked = !l.locked; emit('stateChange'); }
    });
  });

  lucide.createIcons();
}

// ============================================================================
// CONTEXTUAL TOOL PROPERTIES PANEL (HORIZONTAL PILL STRIPS + TOUCH SLIDERS)
// ============================================================================
function sliderRow(id, label, min, max, val, unit = '', step = 1) {
  return `
    <div>
      <div class="flex justify-between text-[11px] mb-0.5">
        <span class="text-gray-300">${label}</span>
        <span id="${id}_val" class="font-mono text-purple-300">${val}${unit}</span>
      </div>
      <input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${val}" class="studio-range w-full" />
    </div>
  `;
}

function bindRange(id, unit, onInput, onCommit = null) {
  const el = document.getElementById(id);
  const valEl = document.getElementById(`${id}_val`);
  if (!el) return;
  el.addEventListener('input', () => {
    const v = Number(el.value);
    if (valEl) valEl.textContent = `${v}${unit}`;
    onInput(v);
    needsRender = true;
  });
  if (onCommit) el.addEventListener('change', onCommit);
}

function renderContextualPanel() {
  const container = document.getElementById('toolPropsContent');
  const titleEl = document.getElementById('toolPropsTitle').querySelector('span');
  const tool = store.activeTool;
  const active = getActiveLayer();

  const toolDef = TOOLS.find((t) => t.id === tool);
  titleEl.textContent = toolDef ? `${toolDef.label}` : 'Properties';

  if (tool === 'select') {
    container.innerHTML = `
      <div class="pill-strip">
        <button id="btnDeselectLayer" ${!active ? 'disabled' : ''} class="px-3 py-2 rounded-full bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-semibold text-pink-300 disabled:opacity-35">Deselect (Esc)</button>
        <button id="btnCenterLayer" ${!active ? 'disabled' : ''} class="px-3 py-2 rounded-full bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium disabled:opacity-35">Center Layer</button>
        <button id="btnFitLayerCanvas" ${!active ? 'disabled' : ''} class="px-3 py-2 rounded-full bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium disabled:opacity-35">Fit to Bounds</button>
      </div>
      <p class="text-gray-400 text-[11px]">${active ? 'Tap outside canvas, tap active layer again, or press Esc to deselect.' : 'No layer selected. Tap any layer on canvas or in Layers to select.'}</p>
    `;
    document.getElementById('btnDeselectLayer')?.addEventListener('click', () => deselectLayer(false));
    document.getElementById('btnCenterLayer')?.addEventListener('click', () => {
      if (!active) return;
      active.x = store.doc.width / 2;
      active.y = store.doc.height / 2;
      pushHistory('Center Layer');
      needsRender = true;
    });
    document.getElementById('btnFitLayerCanvas')?.addEventListener('click', () => {
      if (!active) return;
      const s = Math.min(store.doc.width / active.width, store.doc.height / active.height);
      active.width *= s; active.height *= s;
      active.x = store.doc.width / 2; active.y = store.doc.height / 2;
      pushHistory('Fit Layer');
      needsRender = true;
    });
  }

  else if (tool === 'fit') {
    const fit = store.doc.fit;
    const ratios = [
      { label: '1:1 Square', w: 1080, h: 1080 },
      { label: '4:5 Portrait', w: 1080, h: 1350 },
      { label: '9:16 Story', w: 1080, h: 1920 },
      { label: '16:9 YouTube', w: 1920, h: 1080 },
      { label: '4:3 Classic', w: 1440, h: 1080 }
    ];
    container.innerHTML = `
      <div class="pill-strip">
        ${ratios.map((r) => `
          <button class="fit-ratio-btn px-3 py-1.5 rounded-full bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium" data-w="${r.w}" data-h="${r.h}">${r.label}</button>
        `).join('')}
      </div>

      <div class="pill-strip">
        ${['blur', 'solid', 'gradient', 'transparent'].map((m) => `
          <button class="fit-mode-btn px-3 py-1.5 rounded-full text-[11px] font-semibold capitalize border ${fit.mode === m ? 'border-studio-accent bg-studio-accent text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" data-mode="${m}">${m}</button>
        `).join('')}
      </div>

      ${fit.mode === 'blur' ? `
        ${sliderRow('fitBlurRange', 'Background Blur', 0, 60, fit.blurRadius, 'px')}
        ${sliderRow('fitZoomRange', 'Background Zoom', 1.0, 2.0, fit.blurZoom, 'x', 0.05)}
      ` : ''}

      ${fit.mode === 'solid' ? `
        <div class="flex items-center gap-2 flex-wrap">
          <input id="fitSolidColor" type="color" value="${fit.solidColor}" class="studio-color" />
          <button id="btnFitEyedropper" class="px-2.5 py-1.5 rounded-full border ${fit.eyedropperActive ? 'border-studio-pink bg-studio-pink/20 text-white' : 'border-studio-border bg-studio-bg text-gray-300'} text-[11px] flex items-center gap-1">
            <i data-lucide="pipette" class="w-3.5 h-3.5"></i> Pick
          </button>
          ${['#ffffff', '#0f1115', '#7c3aed', '#ec4899', '#f59e0b', '#10b981'].map((sw) => `
            <button class="fit-swatch w-7 h-7 rounded-full border border-white/25" style="background:${sw}" data-color="${sw}"></button>
          `).join('')}
        </div>
      ` : ''}

      ${fit.mode === 'gradient' ? `
        <div class="flex items-center gap-2">
          <select id="fitGradType" class="bg-studio-bg border border-studio-border rounded-lg px-2 py-1.5 text-[11px] flex-1">
            <option value="linear" ${fit.gradType === 'linear' ? 'selected' : ''}>Linear</option>
            <option value="radial" ${fit.gradType === 'radial' ? 'selected' : ''}>Radial</option>
          </select>
          <input id="fitGradC1" type="color" value="${fit.gradColor1}" class="studio-color" />
          <input id="fitGradC2" type="color" value="${fit.gradColor2}" class="studio-color" />
        </div>
        ${fit.gradType === 'linear' ? sliderRow('fitGradAngle', 'Angle', 0, 360, fit.gradAngle, '°') : ''}
      ` : ''}

      ${sliderRow('fitPadRange', 'Inner Padding', 0, 180, fit.padding, 'px')}
      ${sliderRow('fitRadRange', 'Rounded Corners', 0, 160, fit.borderRadius, 'px')}
    `;

    container.querySelectorAll('.fit-ratio-btn').forEach((b) => {
      b.addEventListener('click', () => applyCanvasAspectRatio(Number(b.dataset.w), Number(b.dataset.h)));
    });
    container.querySelectorAll('.fit-mode-btn').forEach((b) => {
      b.addEventListener('click', () => {
        fit.mode = b.dataset.mode;
        pushHistory('Change Fit Background');
        renderContextualPanel();
        needsRender = true;
      });
    });

    bindRange('fitBlurRange', 'px', (v) => { fit.blurRadius = v; }, () => pushHistory('Fit Blur'));
    bindRange('fitZoomRange', 'x', (v) => { fit.blurZoom = v; }, () => pushHistory('Fit Zoom'));
    bindRange('fitPadRange', 'px', (v) => { fit.padding = v; }, () => pushHistory('Fit Padding'));
    bindRange('fitRadRange', 'px', (v) => { fit.borderRadius = v; }, () => pushHistory('Fit Corners'));
    bindRange('fitGradAngle', '°', (v) => { fit.gradAngle = v; }, () => pushHistory('Gradient Angle'));

    document.getElementById('fitSolidColor')?.addEventListener('input', (e) => { fit.solidColor = e.target.value; needsRender = true; });
    document.getElementById('btnFitEyedropper')?.addEventListener('click', () => {
      fit.eyedropperActive = !fit.eyedropperActive;
      renderContextualPanel();
      if (fit.eyedropperActive) showToast('Tap any pixel to sample color');
    });
    container.querySelectorAll('.fit-swatch').forEach((s) => {
      s.addEventListener('click', () => { fit.solidColor = s.dataset.color; pushHistory('Swatch Color'); renderContextualPanel(); needsRender = true; });
    });
    document.getElementById('fitGradType')?.addEventListener('change', (e) => { fit.gradType = e.target.value; renderContextualPanel(); needsRender = true; });
    document.getElementById('fitGradC1')?.addEventListener('input', (e) => { fit.gradColor1 = e.target.value; needsRender = true; });
    document.getElementById('fitGradC2')?.addEventListener('input', (e) => { fit.gradColor2 = e.target.value; needsRender = true; });
  }

  else if (tool === 'crop') {
    if (!store.cropBox) initCropBox();
    const cropTarget = store.cropBox?.target || 'canvas';
    const layerEligible = canCropActiveLayer();
    const rotDeg = active ? Math.round((active.rotation * 180) / Math.PI) : 0;
    container.innerHTML = `
      <div class="grid grid-cols-2 gap-1.5 bg-studio-bg p-1 rounded-xl border border-studio-border">
        <button id="btnCropTargetLayer" ${!layerEligible ? 'disabled' : ''} class="py-1.5 rounded-lg text-[11px] font-semibold transition disabled:opacity-35 ${cropTarget === 'layer' ? 'bg-studio-pink text-white shadow' : 'text-gray-300 hover:bg-studio-hover'}">
          Active Layer (Overlay)
        </button>
        <button id="btnCropTargetCanvas" class="py-1.5 rounded-lg text-[11px] font-semibold transition ${cropTarget === 'canvas' ? 'bg-studio-accent text-white shadow' : 'text-gray-300 hover:bg-studio-hover'}">
          Full Canvas
        </button>
      </div>

      <div class="pill-strip">
        ${[
          { l: 'Free', a: null }, { l: '1:1', a: 1 }, { l: '4:5', a: 0.8 },
          { l: '9:16', a: 9 / 16 }, { l: '16:9', a: 16 / 9 }, { l: 'Original', a: store.doc.width / store.doc.height }
        ].map((p) => `
          <button class="crop-aspect-btn px-3 py-1.5 rounded-full bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium" data-aspect="${p.a ?? ''}">${p.l}</button>
        `).join('')}
      </div>

      <div class="flex gap-2">
        <button id="btnApplyCrop" class="flex-1 py-2 rounded-xl bg-studio-accent text-white font-semibold">${cropTarget === 'layer' ? 'Crop Overlay Layer' : 'Crop Full Canvas'}</button>
        <button id="btnCancelCrop" class="px-3 py-2 rounded-xl bg-studio-bg border border-studio-border">Cancel</button>
      </div>

      ${sliderRow('straightenRange', 'Straighten', -45, 45, Math.max(-45, Math.min(45, rotDeg)), '°')}

      <div class="flex gap-1.5">
        <button id="btnCropRotL" class="flex-1 py-1.5 rounded-lg bg-studio-bg border border-studio-border text-[11px]">-90°</button>
        <button id="btnCropRotR" class="flex-1 py-1.5 rounded-lg bg-studio-bg border border-studio-border text-[11px]">+90°</button>
      </div>

      <div class="border-t border-studio-border pt-2.5 space-y-2">
        <div class="flex items-center gap-2">
          <input id="resizeWInput" type="number" value="${store.doc.width}" class="w-full bg-studio-bg border border-studio-border rounded-lg px-2 py-1.5 text-xs font-mono" />
          <span class="text-gray-500">×</span>
          <input id="resizeHInput" type="number" value="${store.doc.height}" class="w-full bg-studio-bg border border-studio-border rounded-lg px-2 py-1.5 text-xs font-mono" />
          <button id="btnExecResize" class="px-3 py-1.5 rounded-lg bg-studio-hover font-semibold shrink-0">Resize</button>
        </div>
        <label class="flex items-center gap-1.5 text-[11px] text-gray-400">
          <input id="resizeLockCheck" type="checkbox" checked class="accent-purple-600" /> Lock Aspect Ratio
        </label>
      </div>
    `;

    document.getElementById('btnCropTargetLayer')?.addEventListener('click', () => {
      initCropBox('layer');
      renderContextualPanel();
      needsRender = true;
    });
    document.getElementById('btnCropTargetCanvas')?.addEventListener('click', () => {
      initCropBox('canvas');
      renderContextualPanel();
      needsRender = true;
    });

    container.querySelectorAll('.crop-aspect-btn').forEach((b) => {
      b.addEventListener('click', () => {
        if (!store.cropBox) initCropBox();
        const a = b.dataset.aspect ? Number(b.dataset.aspect) : null;
        store.cropBox.aspect = a;
        if (a) {
          let w = store.cropBox.w;
          let h = w / a;
          if (h > store.doc.height) { h = store.doc.height * 0.85; w = h * a; }
          if (w > store.doc.width) { w = store.doc.width * 0.85; h = w / a; }
          store.cropBox.w = Math.max(32, w);
          store.cropBox.h = Math.max(32, h);
          store.cropBox.x = (store.doc.width - store.cropBox.w) / 2;
          store.cropBox.y = (store.doc.height - store.cropBox.h) / 2;
        }
        needsRender = true;
      });
    });

    document.getElementById('btnApplyCrop')?.addEventListener('click', applyCropBox);
    document.getElementById('btnCancelCrop')?.addEventListener('click', () => selectTool('select', false));
    bindRange('straightenRange', '°', (deg) => { if (active) active.rotation = (deg * Math.PI) / 180; }, () => pushHistory('Straighten'));
    document.getElementById('btnCropRotL')?.addEventListener('click', () => { if (active) { active.rotation -= Math.PI / 2; pushHistory('Rotate -90°'); needsRender = true; } });
    document.getElementById('btnCropRotR')?.addEventListener('click', () => { if (active) { active.rotation += Math.PI / 2; pushHistory('Rotate +90°'); needsRender = true; } });

    const wIn = document.getElementById('resizeWInput');
    const hIn = document.getElementById('resizeHInput');
    const lockChk = document.getElementById('resizeLockCheck');
    const ratio = store.doc.width / store.doc.height;
    wIn?.addEventListener('input', () => { if (lockChk.checked) hIn.value = Math.round(Number(wIn.value) / ratio); });
    hIn?.addEventListener('input', () => { if (lockChk.checked) wIn.value = Math.round(Number(hIn.value) * ratio); });
    document.getElementById('btnExecResize')?.addEventListener('click', () => {
      resizeDocument(Math.max(32, Number(wIn.value)), Math.max(32, Number(hIn.value)));
      showToast('Resized document');
    });
  }

  else if (tool === 'adjust') {
    if (!active || (active.type !== 'image' && active.type !== 'paint')) {
      container.innerHTML = `<p class="text-gray-400">Select an image layer to adjust.</p>`;
      return;
    }
    const adj = active.adjustments;
    const sliders = [
      ['brightness', 'Brightness', -100, 100, ''],
      ['contrast', 'Contrast', -100, 100, ''],
      ['saturation', 'Saturation', -100, 100, ''],
      ['exposure', 'Exposure', -100, 100, ''],
      ['highlights', 'Highlights', -100, 100, ''],
      ['shadows', 'Shadows', -100, 100, ''],
      ['temperature', 'Temperature', -100, 100, ''],
      ['tint', 'Tint', -100, 100, ''],
      ['hue', 'Hue Rotate', -180, 180, '°'],
      ['sharpen', 'Sharpness', 0, 100, '%'],
      ['blur', 'Gaussian Blur', 0, 40, 'px'],
      ['vignette', 'Vignette', 0, 100, '%'],
      ['grain', 'Film Grain', 0, 100, '%']
    ];
    container.innerHTML = sliders.map(([k, l, mn, mx, u]) => sliderRow(`adj_${k}`, l, mn, mx, adj[k], u)).join('');
    sliders.forEach(([k, , , , u]) => {
      bindRange(`adj_${k}`, u, (v) => { active.adjustments[k] = v; active.dirty = true; }, () => pushHistory(`Adjust ${k}`));
    });
  }

  else if (tool === 'filters') {
    if (!active || (active.type !== 'image' && active.type !== 'paint')) {
      container.innerHTML = `<p class="text-gray-400">Select an image layer to apply filters.</p>`;
      return;
    }
    container.innerHTML = `
      <div class="pill-strip md:grid md:grid-cols-2 md:gap-2">
        ${Object.keys(FILTER_PRESETS).map((name) => `
          <button class="preset-btn px-3.5 py-2.5 rounded-xl border text-left transition ${active.preset === name ? 'border-studio-pink bg-studio-pink/25 text-white' : 'border-studio-border bg-studio-bg hover:bg-studio-hover text-gray-200'}" data-preset="${name}">
            <p class="font-semibold text-[11px] whitespace-nowrap">${name}</p>
          </button>
        `).join('')}
      </div>
    `;
    container.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.preset;
        active.preset = name;
        active.adjustments = { ...DEFAULT_ADJUSTMENTS, ...FILTER_PRESETS[name] };
        active.dirty = true;
        pushHistory(`Filter: ${name}`);
        renderContextualPanel();
        needsRender = true;
      });
    });
  }

  else if (tool === 'clone') {
    const c = store.clone;
    container.innerHTML = `
      <p class="text-[11px] text-gray-400">Drag the pink reticle on canvas (or Alt+Click) to set source.</p>
      ${sliderRow('cloneSize', 'Brush Size', 6, 200, c.size, 'px')}
      ${sliderRow('cloneHard', 'Hardness', 0, 100, Math.round(c.hardness * 100), '%')}
      ${sliderRow('cloneOp', 'Opacity', 10, 100, Math.round(c.opacity * 100), '%')}
      <label class="flex items-center justify-between p-2 rounded-lg bg-studio-bg border border-studio-border">
        <span>Aligned Source</span>
        <input id="cloneAligned" type="checkbox" ${c.aligned ? 'checked' : ''} class="accent-purple-600" />
      </label>
    `;
    bindRange('cloneSize', 'px', (v) => { c.size = v; });
    bindRange('cloneHard', '%', (v) => { c.hardness = v / 100; });
    bindRange('cloneOp', '%', (v) => { c.opacity = v / 100; });
    document.getElementById('cloneAligned')?.addEventListener('change', (e) => { c.aligned = e.target.checked; c.strokeDelta = null; });
  }

  else if (tool === 'heal') {
    const h = store.heal;
    container.innerHTML = `
      ${sliderRow('healSize', 'Brush Size', 8, 180, h.size, 'px')}
      ${sliderRow('healStr', 'Strength', 10, 100, Math.round(h.strength * 100), '%')}
    `;
    bindRange('healSize', 'px', (v) => { h.size = v; });
    bindRange('healStr', '%', (v) => { h.strength = v / 100; });
  }

  else if (tool === 'mosaic') {
    const m = store.mosaic;
    container.innerHTML = `
      ${sliderRow('mosSize', 'Brush Size', 10, 200, m.size, 'px')}
      ${sliderRow('mosBlock', 'Block Size', 4, 48, m.blockSize, 'px')}
    `;
    bindRange('mosSize', 'px', (v) => { m.size = v; });
    bindRange('mosBlock', 'px', (v) => { m.blockSize = v; });
  }

  else if (tool === 'blur') {
    const sb = store.selectiveBlur;
    const ts = store.doc.tiltShift;
    container.innerHTML = `
      <div class="pill-strip">
        <button id="btnBlurModeBrush" class="px-3 py-1.5 rounded-full text-[11px] font-semibold border ${sb.mode === 'brush' ? 'border-studio-accent bg-studio-accent text-white' : 'border-studio-border bg-studio-bg text-gray-300'}">Blur Brush</button>
        <button id="btnBlurModeTilt" class="px-3 py-1.5 rounded-full text-[11px] font-semibold border ${sb.mode === 'tiltshift' ? 'border-studio-accent bg-studio-accent text-white' : 'border-studio-border bg-studio-bg text-gray-300'}">Tilt-Shift Ring</button>
        ${sb.mode === 'brush' ? `
          <button id="btnBlurTypeGauss" class="px-3 py-1.5 rounded-full text-[11px] border ${sb.blurType === 'gaussian' ? 'border-studio-pink bg-studio-pink/20 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}">Gaussian</button>
          <button id="btnBlurTypeMotion" class="px-3 py-1.5 rounded-full text-[11px] border ${sb.blurType === 'motion' ? 'border-studio-pink bg-studio-pink/20 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}">Motion</button>
        ` : ''}
      </div>

      ${sb.mode === 'brush' ? `
        ${sliderRow('sbSize', 'Brush Size', 10, 220, sb.size, 'px')}
        ${sliderRow('sbInt', 'Intensity', 2, 40, sb.intensity, 'px')}
        <label class="flex items-center justify-between p-2 rounded-lg bg-studio-bg border border-studio-border">
          <span>Eraser Mode</span>
          <input id="sbEraser" type="checkbox" ${sb.eraser ? 'checked' : ''} class="accent-pink-500" />
        </label>
      ` : `
        ${sliderRow('tsRad', 'Focal Radius', 40, 600, Math.round(ts.radius), 'px')}
        ${sliderRow('tsFeath', 'Feathering', 20, 400, Math.round(ts.feather), 'px')}
        ${sliderRow('tsBlur', 'Blur', 0, 40, ts.blur, 'px')}
        <button id="btnDisableTilt" class="w-full py-1.5 rounded-lg bg-studio-bg border border-studio-border text-rose-400">Turn Off Tilt-Shift</button>
      `}
    `;

    document.getElementById('btnBlurModeBrush')?.addEventListener('click', () => { sb.mode = 'brush'; renderContextualPanel(); needsRender = true; });
    document.getElementById('btnBlurModeTilt')?.addEventListener('click', () => {
      sb.mode = 'tiltshift'; ts.enabled = true; ts.x = store.doc.width / 2; ts.y = store.doc.height / 2;
      renderContextualPanel(); needsRender = true;
    });
    document.getElementById('btnBlurTypeGauss')?.addEventListener('click', () => { sb.blurType = 'gaussian'; renderContextualPanel(); });
    document.getElementById('btnBlurTypeMotion')?.addEventListener('click', () => { sb.blurType = 'motion'; renderContextualPanel(); });
    document.getElementById('sbEraser')?.addEventListener('change', (e) => { sb.eraser = e.target.checked; });
    bindRange('sbSize', 'px', (v) => { sb.size = v; });
    bindRange('sbInt', 'px', (v) => { sb.intensity = v; });
    bindRange('tsRad', 'px', (v) => { ts.radius = v; });
    bindRange('tsFeath', 'px', (v) => { ts.feather = v; });
    bindRange('tsBlur', 'px', (v) => { ts.blur = v; });
    document.getElementById('btnDisableTilt')?.addEventListener('click', () => { ts.enabled = false; sb.mode = 'brush'; renderContextualPanel(); needsRender = true; });
  }

  else if (tool === 'liquify') {
    const lq = store.liquify;
    container.innerHTML = `
      <div class="pill-strip">
        ${[{ id: 'push', l: 'Push' }, { id: 'bloat', l: 'Bloat / Expand' }, { id: 'pucker', l: 'Pucker / Shrink' }].map((m) => `
          <button class="lq-mode-btn px-3.5 py-1.5 rounded-full text-[11px] font-semibold border ${lq.mode === m.id ? 'border-studio-accent bg-studio-accent text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" data-mode="${m.id}">${m.l}</button>
        `).join('')}
      </div>
      ${sliderRow('lqSize', 'Brush Size', 20, 260, lq.size, 'px')}
      ${sliderRow('lqStr', 'Strength', 10, 100, Math.round(lq.strength * 100), '%')}
    `;
    container.querySelectorAll('.lq-mode-btn').forEach((b) => {
      b.addEventListener('click', () => { lq.mode = b.dataset.mode; renderContextualPanel(); });
    });
    bindRange('lqSize', 'px', (v) => { lq.size = v; });
    bindRange('lqStr', '%', (v) => { lq.strength = v / 100; });
  }

  else if (tool === 'cutout') {
    const co = store.cutout;
    const stickers = getSavedStickers();
    container.innerHTML = `
      <div class="pill-strip">
        ${[
          { id: 'erase', l: 'Eraser' }, { id: 'restore', l: 'Restore' },
          { id: 'wand', l: 'Magic Wand' }, { id: 'lasso', l: 'Lasso' }
        ].map((m) => `
          <button class="co-mode-btn px-3 py-1.5 rounded-full border text-[11px] font-medium ${co.mode === m.id ? 'border-studio-pink bg-studio-pink/25 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" data-mode="${m.id}">${m.l}</button>
        `).join('')}
      </div>

      ${(co.mode === 'erase' || co.mode === 'restore') ? `
        ${sliderRow('coSize', 'Brush Size', 6, 200, co.size, 'px')}
        ${sliderRow('coHard', 'Hardness', 0, 100, Math.round(co.hardness * 100), '%')}
      ` : ''}

      ${co.mode === 'wand' ? `
        ${sliderRow('coTol', 'Tolerance', 5, 140, co.tolerance, '')}
        ${sliderRow('coFeath', 'Edge Feather', 0, 15, co.feather, 'px')}
      ` : ''}

      ${co.mode === 'lasso' ? `
        <div class="flex gap-2">
          <button id="btnLassoLayer" class="flex-1 py-2 rounded-xl bg-studio-accent text-white font-semibold">Cut to Layer</button>
          <button id="btnLassoSticker" class="flex-1 py-2 rounded-xl bg-studio-pink text-white font-semibold">Save Sticker</button>
        </div>
      ` : ''}

      ${stickers.length > 0 ? `
        <div class="pill-strip pt-1">
          ${stickers.map((s) => `
            <button class="sticker-place-btn w-12 h-12 rounded-xl checker-bg border border-studio-border hover:border-studio-pink p-1 overflow-hidden" data-url="${s.dataUrl}">
              <img src="${s.dataUrl}" class="w-full h-full object-contain" />
            </button>
          `).join('')}
        </div>
      ` : ''}
    `;

    container.querySelectorAll('.co-mode-btn').forEach((b) => {
      b.addEventListener('click', () => { co.mode = b.dataset.mode; renderContextualPanel(); needsRender = true; });
    });
    bindRange('coSize', 'px', (v) => { co.size = v; });
    bindRange('coHard', '%', (v) => { co.hardness = v / 100; });
    bindRange('coTol', '', (v) => { co.tolerance = v; });
    bindRange('coFeath', 'px', (v) => { co.feather = v; });
    document.getElementById('btnLassoLayer')?.addEventListener('click', () => { if (!executeLassoCutout(false)) showToast('Draw a lasso loop first'); });
    document.getElementById('btnLassoSticker')?.addEventListener('click', () => { if (executeLassoCutout(true)) showToast('Saved sticker!'); else showToast('Draw a lasso loop first'); });
    container.querySelectorAll('.sticker-place-btn').forEach((b) => {
      b.addEventListener('click', () => placeStickerFromDataUrl(b.dataset.url));
    });
  }

  else if (tool === 'text') {
    const tp = active?.type === 'text' ? active.textProps : null;
    container.innerHTML = `
      <div class="pill-strip">
        <button id="btnNewTextLayer" class="px-3 py-1.5 rounded-full bg-studio-accent text-white font-semibold text-[11px]">+ Text</button>
        <button id="btnGenClassicMeme" class="px-3 py-1.5 rounded-full bg-studio-bg border border-studio-border text-[11px]">Classic Meme</button>
        <button id="btnGenCaptionLight" class="px-3 py-1.5 rounded-full bg-studio-bg border border-studio-border text-[11px]">White Caption</button>
        <button id="btnGenCaptionDark" class="px-3 py-1.5 rounded-full bg-studio-bg border border-studio-border text-[11px]">Dark Caption</button>
        <button id="btnCollageSide" class="px-3 py-1.5 rounded-full bg-studio-bg border border-studio-border text-[11px]">Side Collage</button>
        <button id="btnCollageStack" class="px-3 py-1.5 rounded-full bg-studio-bg border border-studio-border text-[11px]">Stack Collage</button>
      </div>

      ${tp ? `
        <div class="space-y-2.5 pt-1">
          <textarea id="txtContent" rows="2" dir="auto" placeholder="Type Arabic or English..." class="w-full bg-studio-bg border border-studio-border rounded-lg p-2 text-xs text-white focus:outline-none focus:border-studio-accent">${tp.text}</textarea>

          <div class="pill-strip">
            ${AVAILABLE_FONTS.map((f) => `
              <button class="txt-font-pill px-3 py-1.5 rounded-full border text-[11px] font-semibold ${tp.fontFamily === f.value ? 'border-studio-pink bg-studio-pink/25 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" data-font="${f.value}" style="font-family:'${f.value}',sans-serif">${f.value}</button>
            `).join('')}
          </div>

          <div class="flex items-center gap-1.5">
            <button id="btnTxtBold" class="w-9 h-8 rounded-lg border ${tp.bold ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'} font-bold">B</button>
            <button id="btnTxtItalic" class="w-9 h-8 rounded-lg border ${tp.italic ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'} italic">I</button>
            <button data-align="left" class="txt-align-btn flex-1 h-8 rounded-lg border ${tp.align === 'left' ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'}">L</button>
            <button data-align="center" class="txt-align-btn flex-1 h-8 rounded-lg border ${tp.align === 'center' ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'}">C</button>
            <button data-align="right" class="txt-align-btn flex-1 h-8 rounded-lg border ${tp.align === 'right' ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'}">R</button>
            <input id="txtColor" type="color" value="${tp.color}" title="Text Fill" class="studio-color" />
            <input id="txtStrokeColor" type="color" value="${tp.strokeColor}" title="Outline Color" class="studio-color" />
          </div>

          ${sliderRow('txtSize', 'Size', 14, 220, tp.fontSize, 'px')}
          ${sliderRow('txtStrokeW', 'Outline', 0, 24, tp.strokeWidth, 'px')}
          ${sliderRow('txtShadow', 'Shadow', 0, 30, tp.shadowBlur, 'px')}
          ${sliderRow('txtSpacing', 'Spacing', -4, 30, tp.letterSpacing, 'px')}
          ${sliderRow('txtLineH', 'Line Height', 0.8, 2.2, tp.lineHeight, 'x', 0.05)}

          <div class="flex items-center justify-between p-2 rounded-lg bg-studio-bg border border-studio-border">
            <label class="flex items-center gap-2 cursor-pointer">
              <input id="txtPillCheck" type="checkbox" ${tp.pillBg ? 'checked' : ''} class="accent-pink-500" />
              <span>Highlight Pill Box</span>
            </label>
            ${tp.pillBg ? `<input id="txtPillColor" type="color" value="${tp.pillColor}" class="studio-color" />` : ''}
          </div>
          ${tp.pillBg ? sliderRow('txtPillRad', 'Pill Radius', 0, 48, tp.pillRadius, 'px') : ''}
        </div>
      ` : ''}
    `;

    document.getElementById('btnNewTextLayer')?.addEventListener('click', () => addTextLayer({ text: 'EDIT ME' }));
    document.getElementById('btnGenClassicMeme')?.addEventListener('click', () => generateClassicMeme());
    document.getElementById('btnGenCaptionLight')?.addEventListener('click', () => generateModernCaptionHeader('Client-side 60fps meme studio 🚀', false));
    document.getElementById('btnGenCaptionDark')?.addEventListener('click', () => generateModernCaptionHeader('Dark mode activated ✨', true));

    const inputCollage = document.getElementById('fileInputCollage');
    document.getElementById('btnCollageSide')?.addEventListener('click', () => { inputCollage.dataset.layout = 'side-by-side'; inputCollage.click(); });
    document.getElementById('btnCollageStack')?.addEventListener('click', () => { inputCollage.dataset.layout = 'top-bottom'; inputCollage.click(); });

    if (tp) {
      const txtEl = document.getElementById('txtContent');
      txtEl.addEventListener('input', () => {
        tp.text = txtEl.value;
        active.name = txtEl.value.slice(0, 22) || 'Text Layer';
        needsRender = true;
      });
      txtEl.addEventListener('change', () => { renderLayersPanel(); pushHistory('Edit Text'); });

      container.querySelectorAll('.txt-font-pill').forEach((b) => {
        b.addEventListener('click', () => { tp.fontFamily = b.dataset.font; pushHistory('Font'); renderContextualPanel(); needsRender = true; });
      });
      document.getElementById('btnTxtBold').addEventListener('click', () => { tp.bold = !tp.bold; renderContextualPanel(); needsRender = true; });
      document.getElementById('btnTxtItalic').addEventListener('click', () => { tp.italic = !tp.italic; renderContextualPanel(); needsRender = true; });
      container.querySelectorAll('.txt-align-btn').forEach((b) => {
        b.addEventListener('click', () => { tp.align = b.dataset.align; renderContextualPanel(); needsRender = true; });
      });

      bindRange('txtSize', 'px', (v) => { tp.fontSize = v; }, () => pushHistory('Font Size'));
      bindRange('txtSpacing', 'px', (v) => { tp.letterSpacing = v; }, () => pushHistory('Letter Spacing'));
      bindRange('txtLineH', 'x', (v) => { tp.lineHeight = v; }, () => pushHistory('Line Height'));
      bindRange('txtStrokeW', 'px', (v) => { tp.strokeWidth = v; }, () => pushHistory('Text Outline'));
      bindRange('txtShadow', 'px', (v) => { tp.shadowBlur = v; }, () => pushHistory('Text Shadow'));
      bindRange('txtPillRad', 'px', (v) => { tp.pillRadius = v; }, () => pushHistory('Pill Radius'));

      document.getElementById('txtColor').addEventListener('input', (e) => { tp.color = e.target.value; needsRender = true; });
      document.getElementById('txtStrokeColor').addEventListener('input', (e) => { tp.strokeColor = e.target.value; needsRender = true; });
      document.getElementById('txtPillCheck').addEventListener('change', (e) => { tp.pillBg = e.target.checked; renderContextualPanel(); needsRender = true; });
      document.getElementById('txtPillColor')?.addEventListener('input', (e) => { tp.pillColor = e.target.value; needsRender = true; });
    }
  }

  else if (tool === 'draw') {
    const b = store.brush;
    container.innerHTML = `
      <div class="pill-strip">
        ${[
          { id: 'pen', l: 'Pen' }, { id: 'airbrush', l: 'Airbrush' },
          { id: 'highlighter', l: 'Highlighter' }, { id: 'neon', l: 'Neon Glow' }
        ].map((st) => `
          <button class="draw-style-btn px-3 py-1.5 rounded-full border text-[11px] font-medium ${b.drawStyle === st.id ? 'border-studio-pink bg-studio-pink/25 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" data-style="${st.id}">${st.l}</button>
        `).join('')}
      </div>
      ${sliderRow('drawSize', 'Size', 2, 140, b.size, 'px')}
      ${sliderRow('drawOp', 'Opacity', 10, 100, Math.round(b.opacity * 100), '%')}
      <div class="flex items-center gap-2 flex-wrap">
        <input id="drawColor" type="color" value="${b.color}" class="studio-color" />
        ${TEXT_SWATCHES.map((sw) => `
          <button class="draw-swatch w-7 h-7 rounded-full border border-white/25" style="background:${sw}" data-color="${sw}"></button>
        `).join('')}
      </div>
    `;
    container.querySelectorAll('.draw-style-btn').forEach((btn) => {
      btn.addEventListener('click', () => { b.drawStyle = btn.dataset.style; renderContextualPanel(); });
    });
    bindRange('drawSize', 'px', (v) => { b.size = v; });
    bindRange('drawOp', '%', (v) => { b.opacity = v / 100; });
    document.getElementById('drawColor')?.addEventListener('input', (e) => { b.color = e.target.value; });
    container.querySelectorAll('.draw-swatch').forEach((s) => {
      s.addEventListener('click', () => { b.color = s.dataset.color; renderContextualPanel(); });
    });
  }

  else if (tool === 'shapes') {
    const sp = active?.type === 'shape' ? active.shapeProps : null;
    container.innerHTML = `
      <div class="pill-strip">
        ${[
          { id: 'arrow', l: 'Arrow' }, { id: 'circle', l: 'Circle' },
          { id: 'rect', l: 'Rect' }, { id: 'speech', l: 'Speech' }, { id: 'starburst', l: 'Starburst' }
        ].map((sh) => `
          <button class="add-shape-btn px-3 py-1.5 rounded-full bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium" data-shape="${sh.id}">+ ${sh.l}</button>
        `).join('')}
      </div>

      ${sp ? `
        <div class="flex items-center justify-between gap-2 pt-1">
          <label class="flex items-center gap-1.5">
            <input id="shpFillChk" type="checkbox" ${sp.fillEnabled ? 'checked' : ''} class="accent-purple-600" />
            <span>Fill</span>
          </label>
          <input id="shpFillCol" type="color" value="${sp.fillColor}" class="studio-color" />
          <span class="text-gray-400">Stroke</span>
          <input id="shpStrokeCol" type="color" value="${sp.strokeColor}" class="studio-color" />
        </div>
        ${sliderRow('shpStrokeW', 'Stroke Width', 0, 32, sp.strokeWidth, 'px')}
      ` : ''}
    `;

    container.querySelectorAll('.add-shape-btn').forEach((b) => {
      b.addEventListener('click', () => addShapeLayer(b.dataset.shape));
    });
    if (sp) {
      document.getElementById('shpFillChk').addEventListener('change', (e) => { sp.fillEnabled = e.target.checked; needsRender = true; });
      document.getElementById('shpFillCol').addEventListener('input', (e) => { sp.fillColor = e.target.value; needsRender = true; });
      document.getElementById('shpStrokeCol').addEventListener('input', (e) => { sp.strokeColor = e.target.value; needsRender = true; });
      bindRange('shpStrokeW', 'px', (v) => { sp.strokeWidth = v; }, () => pushHistory('Shape Stroke'));
    }
  }

  document.getElementById('btnResetTool').onclick = () => {
    if (tool === 'adjust' && active) {
      active.adjustments = { ...DEFAULT_ADJUSTMENTS };
      active.preset = 'None';
      active.dirty = true;
      pushHistory('Reset Adjustments');
      renderContextualPanel();
      needsRender = true;
    } else if (tool === 'fit') {
      store.doc.fit.mode = 'transparent';
      store.doc.fit.padding = 0;
      store.doc.fit.borderRadius = 0;
      pushHistory('Reset Fit');
      renderContextualPanel();
      needsRender = true;
    }
  };

  lucide.createIcons();
}

// ============================================================================
// HIGH-RESOLUTION EXPORT MODAL & CLIPBOARD COPY
// ============================================================================
function renderFullResExportCanvas() {
  const out = document.createElement('canvas');
  out.width = store.doc.width;
  out.height = store.doc.height;
  renderComposite(out.getContext('2d'), out.width, out.height);
  return out;
}

function updateExportEstimate() {
  clearTimeout(exportSizeTimer);
  document.getElementById('exportSizeText').textContent = 'Calculating...';
  exportSizeTimer = setTimeout(() => {
    const out = renderFullResExportCanvas();
    out.toBlob((blob) => {
      if (!blob) return;
      const kb = blob.size / 1024;
      document.getElementById('exportSizeText').textContent =
        kb > 1024 ? `${(kb / 1024).toFixed(2)} MB` : `${Math.round(kb)} KB`;
    }, exportFormat, exportQuality);
  }, 120);
}

async function copyCompositeToClipboard() {
  try {
    const out = renderFullResExportCanvas();
    const blob = await new Promise((res) => out.toBlob(res, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showToast('Copied PNG to clipboard!');
  } catch {
    showToast('Clipboard blocked — use Download');
  }
}

function bindExportModal() {
  const modal = document.getElementById('exportModal');
  const qBox = document.getElementById('exportQualityBox');
  const qRange = document.getElementById('exportQualityRange');
  const qVal = document.getElementById('exportQualityVal');

  document.getElementById('btnOpenExport').addEventListener('click', () => {
    document.getElementById('exportResText').textContent = `${store.doc.width} × ${store.doc.height} px`;
    modal.classList.remove('hidden');
    updateExportEstimate();
  });

  document.getElementById('btnCloseExport').addEventListener('click', () => modal.classList.add('hidden'));

  document.querySelectorAll('.export-fmt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      exportFormat = btn.dataset.fmt;
      document.querySelectorAll('.export-fmt-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('border-studio-accent', active);
        b.classList.toggle('bg-studio-accent/20', active);
        b.classList.toggle('text-white', active);
        b.classList.toggle('border-studio-border', !active);
        b.classList.toggle('bg-studio-bg', !active);
      });
      const isLossy = exportFormat !== 'image/png';
      qBox.classList.toggle('opacity-40', !isLossy);
      qBox.classList.toggle('pointer-events-none', !isLossy);
      updateExportEstimate();
    });
  });

  qRange.addEventListener('input', () => {
    exportQuality = Number(qRange.value) / 100;
    qVal.textContent = `${qRange.value}%`;
    updateExportEstimate();
  });

  document.getElementById('btnModalCopy').addEventListener('click', copyCompositeToClipboard);

  document.getElementById('btnModalDownload').addEventListener('click', () => {
    const out = renderFullResExportCanvas();
    const ext = exportFormat === 'image/jpeg' ? 'jpg' : exportFormat === 'image/webp' ? 'webp' : 'png';
    const name = (document.getElementById('exportFileName').value.trim() || 'pixelcraft-edit') + '.' + ext;

    out.toBlob((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      modal.classList.add('hidden');
      showToast(`Exported ${name}`);
    }, exportFormat, exportQuality);
  });
}

// ============================================================================
// KEYBOARD SHORTCUTS
// ============================================================================
function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
  if (tag === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    return !['range', 'checkbox', 'radio', 'button', 'color', 'file'].includes(t);
  }
  return false;
}

function bindKeyboardShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (isTypingTarget(document.activeElement) || isTypingTarget(e.target)) return;

    const code = e.code;
    const mod = e.ctrlKey || e.metaKey;

    if (code === 'Space') {
      e.preventDefault();
      store.viewport.spacePressed = true;
      canvasEl.style.cursor = 'grab';
      return;
    }

    // Undo / Redo (Works on both English & Arabic keyboard layouts via e.code)
    if (mod && code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) {
        if (redo()) showToast('Redo');
      } else {
        if (undo()) showToast('Undo');
      }
      return;
    }
    if (mod && code === 'KeyY') {
      e.preventDefault();
      if (redo()) showToast('Redo');
      return;
    }
    if (mod && code === 'KeyD') {
      e.preventDefault();
      if (store.activeLayerId) {
        duplicateLayer(store.activeLayerId);
        showToast('Duplicated Layer');
      }
      return;
    }
    if (mod && e.shiftKey && code === 'KeyA') {
      e.preventDefault();
      deselectLayer(false);
      return;
    }
    if (mod && (code === 'Digit0' || code === 'Numpad0')) {
      e.preventDefault();
      fitDocumentToViewport();
      return;
    }

    if (mod || e.altKey) return;

    if (code === 'KeyV') selectTool('select', false);
    else if (code === 'KeyB') selectTool('draw', false);
    else if (code === 'KeyS') selectTool('clone', false);
    else if (code === 'KeyE') selectTool('cutout', false);
    else if (code === 'KeyT') selectTool('text', false);
    else if (code === 'KeyC') selectTool('crop', false);
    else if (code === 'Escape') {
      if (store.activeTool === 'crop') selectTool('select', false);
      else deselectLayer(false);
    } else if (code === 'BracketLeft' || code === 'BracketRight') {
      const delta = code === 'BracketRight' ? 8 : -8;
      store.brush.size = Math.max(4, Math.min(240, store.brush.size + delta));
      store.clone.size = Math.max(4, Math.min(240, store.clone.size + delta));
      store.cutout.size = Math.max(4, Math.min(240, store.cutout.size + delta));
      store.liquify.size = Math.max(12, Math.min(280, store.liquify.size + delta));
      renderContextualPanel();
      needsRender = true;
    } else if (code === 'Delete' || code === 'Backspace') {
      if (store.activeLayerId) deleteLayer(store.activeLayerId);
    }
  }, true);

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      store.viewport.spacePressed = false;
      canvasEl.style.cursor = 'default';
    }
  }, true);
}

// ============================================================================
// ANDROID BACK BUTTON / SWIPE-BACK & TAB CLOSE EXIT GUARD
// ============================================================================
function hasActiveWork() {
  return store.layers.length > 0 || store.history.index > 0;
}

function bindExitGuard() {
  const modal = document.getElementById('exitConfirmModal');
  if (!modal) return;

  let allowExit = false;

  const armHistoryTrap = () => {
    try {
      if (!window.history.state || !window.history.state.pixelcraftGuard) {
        window.history.pushState({ pixelcraftGuard: true }, '', window.location.href);
      }
    } catch {}
  };

  armHistoryTrap();
  window.addEventListener('pointerdown', () => {
    if (!allowExit) armHistoryTrap();
  }, { passive: true });

  const openExitModal = () => {
    modal.classList.remove('hidden');
    if (window.lucide) window.lucide.createIcons();
  };

  const closeExitModal = () => {
    modal.classList.add('hidden');
    armHistoryTrap();
  };

  window.addEventListener('popstate', () => {
    if (allowExit) return;

    // 1. Close open modals/sheets first instead of exiting
    const textModal = document.getElementById('textEditModal');
    const exportModal = document.getElementById('exportModal');
    if (textModal && !textModal.classList.contains('hidden')) {
      document.getElementById('btnTextModalDone')?.click();
      armHistoryTrap();
      return;
    }
    if (exportModal && !exportModal.classList.contains('hidden')) {
      exportModal.classList.add('hidden');
      armHistoryTrap();
      return;
    }
    if (isMobileView() && mobileSheet !== 'none') {
      mobileSheet = 'none';
      syncMobileSheets();
      requestAnimationFrame(() => fitDocumentToViewport());
      armHistoryTrap();
      return;
    }

    // 2. If user has an active project/image, show confirmation dialog
    if (hasActiveWork()) {
      openExitModal();
    } else {
      allowExit = true;
      window.history.back();
    }
  });

  document.getElementById('btnStayInProject')?.addEventListener('click', closeExitModal);
  document.getElementById('btnCloseExitModal')?.addEventListener('click', closeExitModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeExitModal();
  });

  document.getElementById('btnConfirmExit')?.addEventListener('click', () => {
    allowExit = true;
    modal.classList.add('hidden');
    window.history.go(-2);
    setTimeout(() => {
      try { window.close(); } catch {}
    }, 150);
  });

  // Desktop / Browser Tab Close Warning
  window.addEventListener('beforeunload', (e) => {
    if (!allowExit && hasActiveWork()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
