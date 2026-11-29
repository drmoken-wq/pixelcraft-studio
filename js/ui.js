import {
  store, getActiveLayer, createLayer, duplicateLayer, deleteLayer,
  reorderLayers, pushHistory, undo, redo, screenToDoc, docToScreen,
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
  applyCanvasAspectRatio, initCropBox, applyCropBox, resizeDocument
} from './tools-meme.js';

const TOOLS = [
  { id: 'select',  label: 'Move',    icon: 'mouse-pointer-2', hint: 'Move, Resize & Rotate (V)' },
  { id: 'fit',     label: 'Fit',     icon: 'maximize-2',      hint: 'Smart Borders & Aspect Ratios' },
  { id: 'crop',    label: 'Crop',    icon: 'crop',            hint: 'Crop, Straighten & Resize (C)' },
  { id: 'adjust',  label: 'Adjust',  icon: 'sliders-horizontal', hint: 'Light, Color & Unsharp Mask' },
  { id: 'filters', label: 'Filters', icon: 'wand-2',          hint: 'One-Click Creative Presets' },
  { id: 'clone',   label: 'Clone',   icon: 'stamp',           hint: 'Alt+Click or Drag Target to Set Source (S)' },
  { id: 'heal',    label: 'Heal',    icon: 'bandage',         hint: 'Spot Healing / Blemish Removal' },
  { id: 'mosaic',  label: 'Mosaic',  icon: 'grid-3x3',        hint: 'Pixelate / Censor Brush' },
  { id: 'blur',    label: 'Blur',    icon: 'droplet',         hint: 'Selective Brush & Tilt-Shift Blur' },
  { id: 'liquify', label: 'Liquify', icon: 'waves',           hint: 'Meme Face Warp (Push / Bloat / Pucker)' },
  { id: 'cutout',  label: 'Cutout',  icon: 'scissors',        hint: 'Eraser, Magic Wand & Lasso Stickers (E)' },
  { id: 'text',    label: 'Meme/Text', icon: 'type',          hint: 'Arabic & English Typography Studio (T)' },
  { id: 'draw',    label: 'Draw',    icon: 'paintbrush',      hint: 'Pen, Airbrush, Highlighter & Neon (B)' },
  { id: 'shapes',  label: 'Shapes',  icon: 'shapes',          hint: 'Callout Arrows, Bubbles & Starbursts' }
];

let canvasEl, ctx, viewportEl;
let needsRender = true;
let pointerMode = null; // 'pan' | 'transform' | 'brush' | 'crop' | 'cloneTarget' | 'tiltShift' | 'lasso' | 'mask'
let transformState = null;
let dragLayerIdx = null;
let exportFormat = 'image/png';
let exportQuality = 0.92;
let exportSizeTimer = null;

export function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('opacity-0');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('opacity-0'), 2200);
}

export function initUI() {
  canvasEl = document.getElementById('mainCanvas');
  ctx = canvasEl.getContext('2d');
  viewportEl = document.getElementById('viewportContainer');

  buildToolDock();
  bindHeaderEvents();
  bindViewportEvents();
  bindLayerControls();
  bindExportModal();
  bindKeyboardShortcuts();

  on('render', () => { needsRender = true; });
  on('stateChange', () => {
    renderLayersPanel();
    renderContextualPanel();
    updateHeaderUI();
    needsRender = true;
  });
  on('historyChange', updateHeaderUI);
  on('fitViewport', fitDocumentToViewport);

  window.addEventListener('resize', resizeViewportCanvas);
  resizeViewportCanvas();
  fitDocumentToViewport();

  // Start 60fps Render Loop
  function loop() {
    if (needsRender) {
      renderViewport(ctx, canvasEl);
      needsRender = false;
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

function resizeViewportCanvas() {
  const rect = viewportEl.getBoundingClientRect();
  canvasEl.width = Math.max(100, Math.floor(rect.width));
  canvasEl.height = Math.max(100, Math.floor(rect.height));
  needsRender = true;
}

export function fitDocumentToViewport() {
  const pad = 72;
  const zx = (canvasEl.width - pad) / store.doc.width;
  const zy = (canvasEl.height - pad) / store.doc.height;
  store.viewport.zoom = Math.max(0.05, Math.min(2.5, Math.min(zx, zy)));
  store.viewport.panX = 0;
  store.viewport.panY = 0;
  updateHeaderUI();
  needsRender = true;
}

function updateHeaderUI() {
  document.getElementById('zoomLabel').textContent = `${Math.round(store.viewport.zoom * 100)}%`;
  document.getElementById('docDimensionsBadge').textContent = `${store.doc.width} × ${store.doc.height}`;
  document.getElementById('btnUndo').disabled = store.history.index <= 0;
  document.getElementById('btnRedo').disabled = store.history.index >= store.history.stack.length - 1;

  const toolDef = TOOLS.find((t) => t.id === store.activeTool);
  if (toolDef) {
    document.getElementById('activeToolHint').textContent = toolDef.hint;
  }

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === store.activeTool);
  });
}

function selectTool(toolId) {
  store.activeTool = toolId;
  store.doc.fit.eyedropperActive = false;
  if (toolId === 'crop' && !store.cropBox) {
    initCropBox();
  } else if (toolId !== 'crop') {
    store.cropBox = null;
  }

  if (toolId === 'text' && getActiveLayer()?.type !== 'text') {
    addTextLayer({ text: 'DOUBLE CLICK OR EDIT TEXT' });
  }

  renderContextualPanel();
  updateHeaderUI();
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
    selectTool(btn.dataset.tool);
  });
  lucide.createIcons();
}

// ============================================================================
// IMAGE IMPORT (OPEN, DRAG & DROP, CTRL+V PASTE)
// ============================================================================
export function loadImageFile(file, asNewLayer = false) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);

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

  document.getElementById('btnNewBlank').addEventListener('click', () => {
    store.doc.width = 1080;
    store.doc.height = 1080;
    store.doc.fit.mode = 'solid';
    store.doc.fit.solidColor = '#ffffff';
    const layer = createLayer({ name: 'Paint Layer', type: 'paint', width: 1080, height: 1080 });
    store.layers = [layer];
    store.activeLayerId = layer.id;
    pushHistory('New Blank Canvas');
    fitDocumentToViewport();
    emit('stateChange');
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
      showToast('No image found in clipboard');
    } catch {
      showToast('Press Ctrl+V directly on the canvas to paste');
    }
  });

  // Global Paste Listener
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

  // Drag & Drop onto Viewport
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

  // Undo / Redo
  document.getElementById('btnUndo').addEventListener('click', () => { if (undo()) showToast('Undo'); });
  document.getElementById('btnRedo').addEventListener('click', () => { if (redo()) showToast('Redo'); });

  // Hold-to-Compare Before/After
  const btnCompare = document.getElementById('btnCompare');
  const compareBadge = document.getElementById('compareBadge');
  const startCompare = () => {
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
  window.addEventListener('pointerup', endCompare);
  btnCompare.addEventListener('pointerleave', endCompare);

  // Zoom Controls
  document.getElementById('btnZoomIn').addEventListener('click', () => setZoom(store.viewport.zoom * 1.25));
  document.getElementById('btnZoomOut').addEventListener('click', () => setZoom(store.viewport.zoom / 1.25));
  document.getElementById('btnZoomFit').addEventListener('click', fitDocumentToViewport);
  document.getElementById('btnZoom100').addEventListener('click', () => setZoom(1));

  // Quick Copy to Clipboard
  document.getElementById('btnQuickCopy').addEventListener('click', copyCompositeToClipboard);

  // Mobile Drawer Controls
  const rightPanel = document.getElementById('rightPanel');
  document.getElementById('btnToggleRightPanel').addEventListener('click', () => {
    rightPanel.classList.toggle('translate-x-full');
  });
  document.getElementById('btnCloseDrawer').addEventListener('click', () => {
    rightPanel.classList.add('translate-x-full');
  });

  const tabProps = document.getElementById('mobileTabProps');
  const tabLayers = document.getElementById('mobileTabLayers');
  const secProps = document.getElementById('toolPropsSection');
  const secLayers = document.getElementById('layersSection');

  tabProps.addEventListener('click', () => {
    tabProps.classList.add('border-studio-accent', 'text-white');
    tabLayers.classList.remove('border-studio-accent', 'text-white');
    secProps.classList.remove('hidden');
  });
  tabLayers.addEventListener('click', () => {
    tabLayers.classList.add('border-studio-accent', 'text-white');
    tabProps.classList.remove('border-studio-accent', 'text-white');
    secProps.classList.add('hidden');
    secLayers.classList.remove('h-[44%]');
    secLayers.classList.add('flex-1');
  });
}

function setZoom(newZoom, anchorScreen = null) {
  const clamped = Math.max(0.05, Math.min(8, newZoom));
  if (anchorScreen) {
    const before = screenToDoc(anchorScreen.x, anchorScreen.y, canvasEl.width, canvasEl.height);
    store.viewport.zoom = clamped;
    const after = docToScreen(before.x, before.y, canvasEl.width, canvasEl.height);
    store.viewport.panX += anchorScreen.x - after.x;
    store.viewport.panY += anchorScreen.y - after.y;
  } else {
    store.viewport.zoom = clamped;
  }
  updateHeaderUI();
  needsRender = true;
}

// ============================================================================
// VIEWPORT POINTER, PAN/ZOOM & INTERACTIVE TOOL DISPATCH
// ============================================================================
function bindViewportEvents() {
  let lastPan = null;
  let pinchDist = null;

  canvasEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom(store.viewport.zoom * factor, { x: e.clientX - rect.left, y: e.clientY - rect.top });
  }, { passive: false });

  canvasEl.addEventListener('pointerdown', (e) => {
    canvasEl.setPointerCapture(e.pointerId);
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const docPt = screenToDoc(sx, sy, canvasEl.width, canvasEl.height);

    // Middle-click or Spacebar Pan
    if (e.button === 1 || store.viewport.spacePressed) {
      pointerMode = 'pan';
      lastPan = { x: e.clientX, y: e.clientY };
      return;
    }

    // Eyedropper in Fit Tool
    if (store.activeTool === 'fit' && store.doc.fit.eyedropperActive) {
      const hex = sampleDocumentColor(docPt.x, docPt.y);
      store.doc.fit.solidColor = hex;
      store.doc.fit.eyedropperActive = false;
      pushHistory('Sample Border Color');
      emit('stateChange');
      showToast(`Picked ${hex}`);
      return;
    }

    // Crop Box Interaction
    if (store.activeTool === 'crop' && store.cropBox) {
      const c = store.cropBox;
      const tl = docToScreen(c.x, c.y, canvasEl.width, canvasEl.height);
      const br = docToScreen(c.x + c.w, c.y + c.h, canvasEl.width, canvasEl.height);
      const corners = [
        { name: 'tl', x: tl.x, y: tl.y },
        { name: 'tr', x: br.x, y: tl.y },
        { name: 'bl', x: tl.x, y: br.y },
        { name: 'br', x: br.x, y: br.y }
      ];
      for (const h of corners) {
        if (Math.hypot(sx - h.x, sy - h.y) < 16) {
          pointerMode = 'crop';
          transformState = { handle: h.name, startDoc: docPt, orig: { ...c } };
          return;
        }
      }
      if (docPt.x >= c.x && docPt.x <= c.x + c.w && docPt.y >= c.y && docPt.y <= c.y + c.h) {
        pointerMode = 'crop';
        transformState = { handle: 'move', startDoc: docPt, orig: { ...c } };
      }
      return;
    }

    // Clone Stamp Draggable Crosshair Handle (Touch/Mouse Friendly)
    if (store.activeTool === 'clone') {
      const srcScreen = docToScreen(store.clone.sourceDoc.x, store.clone.sourceDoc.y, canvasEl.width, canvasEl.height);
      if (!e.altKey && Math.hypot(sx - srcScreen.x, sy - srcScreen.y) <= 20) {
        pointerMode = 'cloneTarget';
        return;
      }
      if (beginBrushStroke(docPt, e.altKey)) {
        pointerMode = 'brush';
      } else {
        showToast('Clone Source Point Set');
      }
      needsRender = true;
      return;
    }

    // Tilt-Shift Focal Ring Handles
    if (store.activeTool === 'blur' && store.selectiveBlur.mode === 'tiltshift' && store.doc.tiltShift.enabled) {
      const ts = store.doc.tiltShift;
      const center = docToScreen(ts.x, ts.y, canvasEl.width, canvasEl.height);
      const rEdge = { x: center.x + ts.radius * store.viewport.zoom, y: center.y };
      if (Math.hypot(sx - rEdge.x, sy - rEdge.y) <= 18) {
        pointerMode = 'tiltShift';
        transformState = { part: 'radius' };
        return;
      }
      if (Math.hypot(sx - center.x, sy - center.y) <= 22) {
        pointerMode = 'tiltShift';
        transformState = { part: 'center' };
        return;
      }
    }

    // Cutout Tool Modes
    if (store.activeTool === 'cutout') {
      const mode = store.cutout.mode;
      if (mode === 'erase' || mode === 'restore') {
        pointerMode = 'mask';
        paintMaskAt(docPt);
        needsRender = true;
      } else if (mode === 'wand') {
        applyMagicWand(docPt);
      } else if (mode === 'lasso') {
        pointerMode = 'lasso';
        store.cutout.lassoPoints = [docPt];
        needsRender = true;
      }
      return;
    }

    // Pixel Brush Tools
    if (['draw', 'heal', 'mosaic', 'liquify'].includes(store.activeTool) ||
        (store.activeTool === 'blur' && store.selectiveBlur.mode === 'brush')) {
      if (beginBrushStroke(docPt, e.altKey)) {
        pointerMode = 'brush';
        needsRender = true;
      }
      return;
    }

    // Move / Resize / Rotate Layer
    if (['select', 'text', 'shapes'].includes(store.activeTool)) {
      let active = getActiveLayer();
      let handle = active ? getTransformHandleAt(sx, sy, active, canvasEl.width, canvasEl.height) : null;

      if (!handle) {
        // Hit-test layers top-to-bottom
        for (let i = store.layers.length - 1; i >= 0; i--) {
          const l = store.layers[i];
          if (!l.visible) continue;
          const h = getTransformHandleAt(sx, sy, l, canvasEl.width, canvasEl.height);
          if (h) {
            store.activeLayerId = l.id;
            active = l;
            handle = h;
            emit('stateChange');
            break;
          }
        }
      }

      if (active && !active.locked && handle) {
        pointerMode = 'transform';
        transformState = {
          handle,
          startDoc: docPt,
          orig: {
            x: active.x,
            y: active.y,
            width: active.width,
            height: active.height,
            rotation: active.rotation,
            fontSize: active.textProps?.fontSize || 40
          }
        };
      }
    }
  });

  canvasEl.addEventListener('pointermove', (e) => {
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const docPt = screenToDoc(sx, sy, canvasEl.width, canvasEl.height);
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

    if (pointerMode === 'tiltShift') {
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
      const dx = docPt.x - startDoc.x;
      const dy = docPt.y - startDoc.y;
      const c = store.cropBox;

      if (handle === 'move') {
        c.x = Math.max(0, Math.min(store.doc.width - c.w, orig.x + dx));
        c.y = Math.max(0, Math.min(store.doc.height - c.h, orig.y + dy));
      } else {
        if (handle.includes('r')) c.w = Math.max(30, orig.w + dx);
        if (handle.includes('b')) c.h = Math.max(30, orig.h + dy);
        if (handle.includes('l')) { c.x = orig.x + dx; c.w = Math.max(30, orig.w - dx); }
        if (handle.includes('t')) { c.y = orig.y + dy; c.h = Math.max(30, orig.h - dy); }
        if (c.aspect) c.h = c.w / c.aspect;
      }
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

        // Magnetic Center Snap Guides
        const snapThreshold = 8 / store.viewport.zoom;
        const centerX = store.doc.width / 2;
        const centerY = store.doc.height / 2;

        if (Math.abs(nx - centerX) < snapThreshold) {
          nx = centerX;
          store.viewport.snapGuides.x = centerX;
        } else {
          store.viewport.snapGuides.x = null;
        }

        if (Math.abs(ny - centerY) < snapThreshold) {
          ny = centerY;
          store.viewport.snapGuides.y = centerY;
        } else {
          store.viewport.snapGuides.y = null;
        }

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

  canvasEl.addEventListener('pointerup', () => {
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
    needsRender = true;
  });

  // Two-finger Pinch Zoom & Pan on Touch Devices
  canvasEl.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const t1 = e.touches[0], t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      if (pinchDist) {
        const rect = canvasEl.getBoundingClientRect();
        const midX = (t1.clientX + t2.clientX) / 2 - rect.left;
        const midY = (t1.clientY + t2.clientY) / 2 - rect.top;
        setZoom(store.viewport.zoom * (dist / pinchDist), { x: midX, y: midY });
      }
      pinchDist = dist;
    }
  }, { passive: false });
  canvasEl.addEventListener('touchend', () => { pinchDist = null; });
}

// ============================================================================
// LAYERS PANEL (DRAG-TO-REORDER, EYE, LOCK, BLEND, OPACITY, FLIP, ROTATE)
// ============================================================================
function bindLayerControls() {
  document.getElementById('btnAddTextQuick').addEventListener('click', () => {
    selectTool('text');
    addTextLayer({ text: 'NEW MEME TEXT' });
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

  document.getElementById('btnLayerDelete').addEventListener('click', () => {
    if (store.activeLayerId && !deleteLayer(store.activeLayerId)) {
      showToast('Cannot delete the last remaining layer');
    }
  });

  const blendSel = document.getElementById('layerBlendSelect');
  blendSel.addEventListener('change', (e) => {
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
  // Render top-to-bottom visually
  const reversed = [...store.layers].map((l, idx) => ({ l, idx })).reverse();

  listEl.innerHTML = reversed.map(({ l, idx }) => {
    const isSel = l.id === store.activeLayerId;
    const iconName = l.type === 'text' ? 'type' : l.type === 'shape' ? 'shapes' : l.type === 'paint' ? 'paintbrush' : 'image';
    return `
      <div class="layer-item flex items-center gap-2 p-1.5 rounded-lg border ${isSel ? 'border-studio-accent bg-studio-accent/15' : 'border-studio-border bg-studio-panel hover:bg-studio-hover'} cursor-pointer transition"
           draggable="true" data-idx="${idx}" data-id="${l.id}">
        <div class="w-8 h-8 rounded checker-bg border border-studio-border flex items-center justify-center overflow-hidden shrink-0" data-thumb="${l.id}">
          <i data-lucide="${iconName}" class="w-3.5 h-3.5 text-gray-400"></i>
        </div>
        <div class="flex-1 min-w-0">
          <p class="text-[11px] font-medium truncate ${l.visible ? 'text-gray-100' : 'text-gray-500 line-through'}">${l.name}</p>
          <p class="text-[9px] text-gray-400 uppercase">${l.type} • ${Math.round(l.opacity * 100)}%</p>
        </div>
        <button class="layer-lock p-1 rounded hover:bg-gray-700 ${l.locked ? 'text-amber-400' : 'text-gray-500'}" data-id="${l.id}" title="Lock Layer">
          <i data-lucide="${l.locked ? 'lock' : 'unlock'}" class="w-3 h-3"></i>
        </button>
        <button class="layer-vis p-1 rounded hover:bg-gray-700 ${l.visible ? 'text-gray-200' : 'text-gray-600'}" data-id="${l.id}" title="Toggle Visibility">
          <i data-lucide="${l.visible ? 'eye' : 'eye-off'}" class="w-3.5 h-3.5"></i>
        </button>
      </div>
    `;
  }).join('');

  // Render live canvas thumbnails for image/paint layers
  reversed.forEach(({ l }) => {
    if (l.sourceCanvas) {
      const holder = listEl.querySelector(`[data-thumb="${l.id}"]`);
      if (holder) {
        const thumb = document.createElement('canvas');
        thumb.width = 32;
        thumb.height = 32;
        thumb.getContext('2d').drawImage(l.sourceCanvas, 0, 0, 32, 32);
        holder.innerHTML = '';
        holder.appendChild(thumb);
      }
    }
  });

  // Bind Layer Item Events
  listEl.querySelectorAll('.layer-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('.layer-vis') || e.target.closest('.layer-lock')) return;
      store.activeLayerId = el.dataset.id;
      emit('stateChange');
    });

    el.addEventListener('dragstart', () => {
      dragLayerIdx = Number(el.dataset.idx);
      el.classList.add('dragging');
    });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.classList.add('drag-over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drag-over');
      const targetIdx = Number(el.dataset.idx);
      if (dragLayerIdx !== null && dragLayerIdx !== targetIdx) {
        reorderLayers(dragLayerIdx, targetIdx);
      }
      dragLayerIdx = null;
    });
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
// CONTEXTUAL TOOL PROPERTIES PANEL (DYNAMIC FOR ALL 14 MODULES)
// ============================================================================
function sliderRow(id, label, min, max, val, unit = '', step = 1) {
  return `
    <div>
      <div class="flex justify-between text-[11px] mb-1">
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
  titleEl.textContent = toolDef ? `${toolDef.label} Options` : 'Properties';

  if (tool === 'select') {
    container.innerHTML = `
      <p class="text-gray-400 text-[11px] leading-relaxed">Drag layers on the canvas to position with magnetic center snap-guides. Use corner handles to scale or the top handle to rotate.</p>
      <div class="grid grid-cols-2 gap-2 pt-1">
        <button id="btnCenterLayer" class="py-2 px-2.5 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium">Center on Canvas</button>
        <button id="btnFitLayerCanvas" class="py-2 px-2.5 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium">Fit Layer to Bounds</button>
      </div>
    `;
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

  // 1. CANVAS FIT & SMART BORDERS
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
      <div>
        <span class="block text-gray-300 font-medium mb-1.5">Aspect Ratio Presets</span>
        <div class="grid grid-cols-2 gap-1.5">
          ${ratios.map((r) => `
            <button class="fit-ratio-btn py-1.5 px-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] text-left flex justify-between" data-w="${r.w}" data-h="${r.h}">
              <span>${r.label}</span>
              <span class="text-gray-500 font-mono text-[9px]">${r.w}×${r.h}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div>
        <span class="block text-gray-300 font-medium mb-1.5">Background Fill Mode</span>
        <div class="grid grid-cols-4 gap-1 bg-studio-bg p-1 rounded-lg border border-studio-border">
          ${['blur', 'solid', 'gradient', 'transparent'].map((m) => `
            <button class="fit-mode-btn py-1.5 rounded-md text-[10px] font-semibold capitalize ${fit.mode === m ? 'bg-studio-accent text-white' : 'text-gray-400 hover:text-white'}" data-mode="${m}">${m}</button>
          `).join('')}
        </div>
      </div>

      ${fit.mode === 'blur' ? `
        ${sliderRow('fitBlurRange', 'Background Gaussian Blur', 0, 60, fit.blurRadius, 'px')}
        ${sliderRow('fitZoomRange', 'Background Zoom', 1.0, 2.0, fit.blurZoom, 'x', 0.05)}
      ` : ''}

      ${fit.mode === 'solid' ? `
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <input id="fitSolidColor" type="color" value="${fit.solidColor}" class="studio-color" />
            <span class="font-mono text-[11px]">${fit.solidColor}</span>
          </div>
          <button id="btnFitEyedropper" class="px-2.5 py-1.5 rounded-lg border ${fit.eyedropperActive ? 'border-studio-pink bg-studio-pink/20 text-white' : 'border-studio-border bg-studio-bg text-gray-300'} text-[11px] flex items-center gap-1">
            <i data-lucide="pipette" class="w-3.5 h-3.5"></i> Eyedropper
          </button>
        </div>
        <div class="flex gap-1.5 pt-1">
          ${['#ffffff', '#0f1115', '#7c3aed', '#ec4899', '#f59e0b', '#10b981'].map((sw) => `
            <button class="fit-swatch w-6 h-6 rounded-md border border-white/20" style="background:${sw}" data-color="${sw}"></button>
          `).join('')}
        </div>
      ` : ''}

      ${fit.mode === 'gradient' ? `
        <div class="flex items-center gap-2">
          <select id="fitGradType" class="bg-studio-bg border border-studio-border rounded-lg px-2 py-1.5 text-[11px] flex-1">
            <option value="linear" ${fit.gradType === 'linear' ? 'selected' : ''}>Linear Gradient</option>
            <option value="radial" ${fit.gradType === 'radial' ? 'selected' : ''}>Radial Gradient</option>
          </select>
          <input id="fitGradC1" type="color" value="${fit.gradColor1}" class="studio-color" />
          <input id="fitGradC2" type="color" value="${fit.gradColor2}" class="studio-color" />
        </div>
        ${fit.gradType === 'linear' ? sliderRow('fitGradAngle', 'Gradient Angle', 0, 360, fit.gradAngle, '°') : ''}
      ` : ''}

      ${sliderRow('fitPadRange', 'Inner Padding / Margin', 0, 180, fit.padding, 'px')}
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

    document.getElementById('fitSolidColor')?.addEventListener('input', (e) => {
      fit.solidColor = e.target.value; needsRender = true;
    });
    document.getElementById('btnFitEyedropper')?.addEventListener('click', () => {
      fit.eyedropperActive = !fit.eyedropperActive;
      renderContextualPanel();
      if (fit.eyedropperActive) showToast('Click any pixel on canvas to sample color');
    });
    container.querySelectorAll('.fit-swatch').forEach((s) => {
      s.addEventListener('click', () => {
        fit.solidColor = s.dataset.color;
        pushHistory('Swatch Color');
        renderContextualPanel();
        needsRender = true;
      });
    });
    document.getElementById('fitGradType')?.addEventListener('change', (e) => {
      fit.gradType = e.target.value; renderContextualPanel(); needsRender = true;
    });
    document.getElementById('fitGradC1')?.addEventListener('input', (e) => { fit.gradColor1 = e.target.value; needsRender = true; });
    document.getElementById('fitGradC2')?.addEventListener('input', (e) => { fit.gradColor2 = e.target.value; needsRender = true; });
  }

  // 2. TRANSFORM, CROP & RESIZE
  else if (tool === 'crop') {
    const rotDeg = active ? Math.round((active.rotation * 180) / Math.PI) : 0;
    container.innerHTML = `
      <div>
        <span class="block text-gray-300 font-medium mb-1.5">Crop Aspect Ratio</span>
        <div class="grid grid-cols-3 gap-1.5">
          ${[
            { l: 'Free', a: null },
            { l: '1:1', a: 1 },
            { l: '4:5', a: 0.8 },
            { l: '9:16', a: 9 / 16 },
            { l: '16:9', a: 16 / 9 },
            { l: 'Original', a: store.doc.width / store.doc.height }
          ].map((p) => `
            <button class="crop-aspect-btn py-1.5 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px]" data-aspect="${p.a ?? ''}">${p.l}</button>
          `).join('')}
        </div>
      </div>

      <div class="flex gap-2">
        <button id="btnApplyCrop" class="flex-1 py-2 rounded-lg bg-studio-accent hover:bg-studio-accentHover text-white font-semibold">Apply Crop</button>
        <button id="btnCancelCrop" class="px-3 py-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border">Cancel</button>
      </div>

      <div class="border-t border-studio-border pt-3 space-y-2.5">
        ${sliderRow('straightenRange', 'Straighten Angle', -45, 45, Math.max(-45, Math.min(45, rotDeg)), '°')}
        <div class="grid grid-cols-2 gap-1.5">
          <button id="btnCropRotL" class="py-1.5 rounded bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px]">Rotate -90°</button>
          <button id="btnCropRotR" class="py-1.5 rounded bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px]">Rotate +90°</button>
        </div>
      </div>

      <div class="border-t border-studio-border pt-3 space-y-2">
        <span class="block text-gray-300 font-medium">Canvas Resize (px)</span>
        <div class="flex items-center gap-2">
          <input id="resizeWInput" type="number" value="${store.doc.width}" class="w-full bg-studio-bg border border-studio-border rounded-lg px-2 py-1.5 text-xs font-mono" />
          <span class="text-gray-500">×</span>
          <input id="resizeHInput" type="number" value="${store.doc.height}" class="w-full bg-studio-bg border border-studio-border rounded-lg px-2 py-1.5 text-xs font-mono" />
        </div>
        <label class="flex items-center gap-1.5 text-[11px] text-gray-400">
          <input id="resizeLockCheck" type="checkbox" checked class="accent-purple-600" /> Lock Aspect Ratio
        </label>
        <button id="btnExecResize" class="w-full py-1.5 rounded-lg bg-studio-hover hover:bg-gray-700 font-medium">Apply Resize</button>
      </div>
    `;

    container.querySelectorAll('.crop-aspect-btn').forEach((b) => {
      b.addEventListener('click', () => {
        if (!store.cropBox) initCropBox();
        const a = b.dataset.aspect ? Number(b.dataset.aspect) : null;
        store.cropBox.aspect = a;
        if (a) {
          store.cropBox.h = Math.min(store.doc.height - store.cropBox.y, store.cropBox.w / a);
          store.cropBox.w = store.cropBox.h * a;
        }
        needsRender = true;
      });
    });

    document.getElementById('btnApplyCrop')?.addEventListener('click', applyCropBox);
    document.getElementById('btnCancelCrop')?.addEventListener('click', () => selectTool('select'));

    bindRange('straightenRange', '°', (deg) => {
      if (active) active.rotation = (deg * Math.PI) / 180;
    }, () => pushHistory('Straighten'));

    document.getElementById('btnCropRotL')?.addEventListener('click', () => {
      if (active) { active.rotation -= Math.PI / 2; pushHistory('Rotate -90°'); needsRender = true; }
    });
    document.getElementById('btnCropRotR')?.addEventListener('click', () => {
      if (active) { active.rotation += Math.PI / 2; pushHistory('Rotate +90°'); needsRender = true; }
    });

    const wIn = document.getElementById('resizeWInput');
    const hIn = document.getElementById('resizeHInput');
    const lockChk = document.getElementById('resizeLockCheck');
    const ratio = store.doc.width / store.doc.height;
    wIn?.addEventListener('input', () => {
      if (lockChk.checked) hIn.value = Math.round(Number(wIn.value) / ratio);
    });
    hIn?.addEventListener('input', () => {
      if (lockChk.checked) wIn.value = Math.round(Number(hIn.value) * ratio);
    });
    document.getElementById('btnExecResize')?.addEventListener('click', () => {
      resizeDocument(Math.max(32, Number(wIn.value)), Math.max(32, Number(hIn.value)));
      showToast('Resized document');
    });
  }

  // 3. NON-DESTRUCTIVE ADJUSTMENTS & SHARPENING
  else if (tool === 'adjust') {
    if (!active || (active.type !== 'image' && active.type !== 'paint')) {
      container.innerHTML = `<p class="text-gray-400">Select an image layer to apply pixel adjustments.</p>`;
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
      ['temperature', 'Temperature (Warm/Cool)', -100, 100, ''],
      ['tint', 'Tint', -100, 100, ''],
      ['hue', 'Hue Rotate', -180, 180, '°'],
      ['sharpen', 'Sharpness (Unsharp Mask)', 0, 100, '%'],
      ['blur', 'Gaussian Blur', 0, 40, 'px'],
      ['vignette', 'Vignette', 0, 100, '%'],
      ['grain', 'Film Grain', 0, 100, '%']
    ];

    container.innerHTML = sliders.map(([key, lbl, min, max, unit]) =>
      sliderRow(`adj_${key}`, lbl, min, max, adj[key], unit)
    ).join('');

    sliders.forEach(([key, , , , unit]) => {
      bindRange(`adj_${key}`, unit, (v) => {
        active.adjustments[key] = v;
        active.dirty = true;
      }, () => pushHistory(`Adjust ${key}`));
    });
  }

  // 4. ONE-CLICK FILTER PRESETS
  else if (tool === 'filters') {
    if (!active || (active.type !== 'image' && active.type !== 'paint')) {
      container.innerHTML = `<p class="text-gray-400">Select an image layer to apply filters.</p>`;
      return;
    }
    container.innerHTML = `
      <div class="grid grid-cols-2 gap-2">
        ${Object.keys(FILTER_PRESETS).map((name) => `
          <button class="preset-btn p-2.5 rounded-xl border text-left transition ${active.preset === name ? 'border-studio-pink bg-studio-pink/20 text-white' : 'border-studio-border bg-studio-bg hover:bg-studio-hover text-gray-200'}" data-preset="${name}">
            <p class="font-semibold text-[11px]">${name}</p>
            <p class="text-[9px] text-gray-400 mt-0.5">${name === 'Deep-Fried Meme' ? 'Max Sat + Contrast + Sharpen' : 'Non-destructive preset'}</p>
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

  // 5. CLONE STAMP
  else if (tool === 'clone') {
    const c = store.clone;
    container.innerHTML = `
      <div class="p-2.5 rounded-lg bg-studio-bg border border-studio-border text-[11px] text-gray-300">
        <strong class="text-pink-400">Source Point:</strong> <kbd class="px-1.5 py-0.5 bg-studio-panel rounded">Alt + Click</kbd> or drag the pink crosshair reticle directly on the canvas.
      </div>
      ${sliderRow('cloneSize', 'Brush Size', 6, 200, c.size, 'px')}
      ${sliderRow('cloneHard', 'Hardness (Feather)', 0, 100, Math.round(c.hardness * 100), '%')}
      ${sliderRow('cloneOp', 'Opacity', 10, 100, Math.round(c.opacity * 100), '%')}
      <label class="flex items-center justify-between p-2 rounded-lg bg-studio-bg border border-studio-border cursor-pointer">
        <span>Aligned Source Offset</span>
        <input id="cloneAligned" type="checkbox" ${c.aligned ? 'checked' : ''} class="accent-purple-600" />
      </label>
    `;
    bindRange('cloneSize', 'px', (v) => { c.size = v; });
    bindRange('cloneHard', '%', (v) => { c.hardness = v / 100; });
    bindRange('cloneOp', '%', (v) => { c.opacity = v / 100; });
    document.getElementById('cloneAligned')?.addEventListener('change', (e) => {
      c.aligned = e.target.checked;
      c.strokeDelta = null;
    });
  }

  // 6. SMART PATCH / SPOT HEALING
  else if (tool === 'heal') {
    const h = store.heal;
    container.innerHTML = `
      <p class="text-gray-400 text-[11px]">Paint over blemishes, text, or stray objects to sample surrounding pixels and blend smoothly.</p>
      ${sliderRow('healSize', 'Brush Size', 8, 180, h.size, 'px')}
      ${sliderRow('healStr', 'Heal Blend Strength', 10, 100, Math.round(h.strength * 100), '%')}
    `;
    bindRange('healSize', 'px', (v) => { h.size = v; });
    bindRange('healStr', '%', (v) => { h.strength = v / 100; });
  }

  // 7. MOSAIC / PIXELATE BRUSH
  else if (tool === 'mosaic') {
    const m = store.mosaic;
    container.innerHTML = `
      <p class="text-gray-400 text-[11px]">Brush over faces, usernames, or sensitive details to censor with crisp pixel blocks.</p>
      ${sliderRow('mosSize', 'Brush Size', 10, 200, m.size, 'px')}
      ${sliderRow('mosBlock', 'Pixel Block Size', 4, 48, m.blockSize, 'px')}
    `;
    bindRange('mosSize', 'px', (v) => { m.size = v; });
    bindRange('mosBlock', 'px', (v) => { m.blockSize = v; });
  }

  // 8. SELECTIVE BLUR & RADIAL TILT-SHIFT
  else if (tool === 'blur') {
    const sb = store.selectiveBlur;
    const ts = store.doc.tiltShift;
    container.innerHTML = `
      <div class="grid grid-cols-2 gap-1 bg-studio-bg p-1 rounded-lg border border-studio-border">
        <button id="btnBlurModeBrush" class="py-1.5 rounded-md text-[11px] font-semibold ${sb.mode === 'brush' ? 'bg-studio-accent text-white' : 'text-gray-400'}">Blur Brush</button>
        <button id="btnBlurModeTilt" class="py-1.5 rounded-md text-[11px] font-semibold ${sb.mode === 'tiltshift' ? 'bg-studio-accent text-white' : 'text-gray-400'}">Radial Tilt-Shift</button>
      </div>

      ${sb.mode === 'brush' ? `
        <div class="grid grid-cols-2 gap-1.5">
          <button id="btnBlurTypeGauss" class="py-1.5 rounded-lg border text-[11px] ${sb.blurType === 'gaussian' ? 'border-studio-pink bg-studio-pink/20' : 'border-studio-border bg-studio-bg'}">Gaussian Blur</button>
          <button id="btnBlurTypeMotion" class="py-1.5 rounded-lg border text-[11px] ${sb.blurType === 'motion' ? 'border-studio-pink bg-studio-pink/20' : 'border-studio-border bg-studio-bg'}">Motion Blur</button>
        </div>
        ${sliderRow('sbSize', 'Brush Size', 10, 220, sb.size, 'px')}
        ${sliderRow('sbInt', 'Blur Intensity', 2, 40, sb.intensity, 'px')}
        <label class="flex items-center justify-between p-2 rounded-lg bg-studio-bg border border-studio-border cursor-pointer">
          <span>Eraser Mode (Refine Edges)</span>
          <input id="sbEraser" type="checkbox" ${sb.eraser ? 'checked' : ''} class="accent-pink-500" />
        </label>
      ` : `
        <p class="text-gray-400 text-[11px]">Drag the center dot or inner ring handle on the canvas to focus the sharp zone.</p>
        ${sliderRow('tsRad', 'Focal Radius', 40, 600, Math.round(ts.radius), 'px')}
        ${sliderRow('tsFeath', 'Edge Feathering', 20, 400, Math.round(ts.feather), 'px')}
        ${sliderRow('tsBlur', 'Blur Intensity', 0, 40, ts.blur, 'px')}
        <button id="btnDisableTilt" class="w-full py-1.5 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-rose-400">Turn Off Tilt-Shift</button>
      `}
    `;

    document.getElementById('btnBlurModeBrush')?.addEventListener('click', () => {
      sb.mode = 'brush'; renderContextualPanel(); needsRender = true;
    });
    document.getElementById('btnBlurModeTilt')?.addEventListener('click', () => {
      sb.mode = 'tiltshift';
      ts.enabled = true;
      ts.x = store.doc.width / 2;
      ts.y = store.doc.height / 2;
      renderContextualPanel();
      needsRender = true;
    });

    document.getElementById('btnBlurTypeGauss')?.addEventListener('click', () => { sb.blurType = 'gaussian'; renderContextualPanel(); });
    document.getElementById('btnBlurTypeMotion')?.addEventListener('click', () => { sb.blurType = 'motion'; renderContextualPanel(); });
    document.getElementById('sbEraser')?.addEventListener('change', (e) => { sb.eraser = e.target.checked; });
    bindRange('sbSize', 'px', (v) => { sb.size = v; });
    bindRange('sbInt', 'px', (v) => { sb.intensity = v; });

    bindRange('tsRad', 'px', (v) => { ts.radius = v; });
    bindRange('tsFeath', 'px', (v) => { ts.feather = v; });
    bindRange('tsBlur', 'px', (v) => { ts.blur = v; });
    document.getElementById('btnDisableTilt')?.addEventListener('click', () => {
      ts.enabled = false; sb.mode = 'brush'; renderContextualPanel(); needsRender = true;
    });
  }

  // 9. LIQUIFY / MEME WARP
  else if (tool === 'liquify') {
    const lq = store.liquify;
    container.innerHTML = `
      <div class="grid grid-cols-3 gap-1 bg-studio-bg p-1 rounded-lg border border-studio-border">
        ${[
          { id: 'push', label: 'Push' },
          { id: 'bloat', label: 'Bloat' },
          { id: 'pucker', label: 'Pucker' }
        ].map((m) => `
          <button class="lq-mode-btn py-1.5 rounded-md text-[11px] font-semibold ${lq.mode === m.id ? 'bg-studio-accent text-white' : 'text-gray-400'}" data-mode="${m.id}">${m.label}</button>
        `).join('')}
      </div>
      ${sliderRow('lqSize', 'Warp Brush Size', 20, 260, lq.size, 'px')}
      ${sliderRow('lqStr', 'Deformation Strength', 10, 100, Math.round(lq.strength * 100), '%')}
    `;
    container.querySelectorAll('.lq-mode-btn').forEach((b) => {
      b.addEventListener('click', () => { lq.mode = b.dataset.mode; renderContextualPanel(); });
    });
    bindRange('lqSize', 'px', (v) => { lq.size = v; });
    bindRange('lqStr', '%', (v) => { lq.strength = v / 100; });
  }

  // 10. CUTOUT, BACKGROUND ERASER & STICKER MAKER
  else if (tool === 'cutout') {
    const co = store.cutout;
    const stickers = getSavedStickers();
    container.innerHTML = `
      <div class="grid grid-cols-2 gap-1.5">
        ${[
          { id: 'erase', label: 'Brush Eraser' },
          { id: 'restore', label: 'Restore Mask' },
          { id: 'wand', label: 'Magic Wand' },
          { id: 'lasso', label: 'Freehand Lasso' }
        ].map((m) => `
          <button class="co-mode-btn py-1.5 rounded-lg border text-[11px] font-medium ${co.mode === m.id ? 'border-studio-pink bg-studio-pink/20 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" data-mode="${m.id}">${m.label}</button>
        `).join('')}
      </div>

      ${(co.mode === 'erase' || co.mode === 'restore') ? `
        <p class="text-gray-400 text-[11px]">Non-destructive alpha mask editing. Switch to Restore anytime to bring pixels back.</p>
        ${sliderRow('coSize', 'Brush Size', 6, 200, co.size, 'px')}
        ${sliderRow('coHard', 'Hardness', 0, 100, Math.round(co.hardness * 100), '%')}
      ` : ''}

      ${co.mode === 'wand' ? `
        <p class="text-gray-400 text-[11px]">Click any background color on the image to remove matching connected pixels.</p>
        ${sliderRow('coTol', 'Color Tolerance', 5, 140, co.tolerance, '')}
        ${sliderRow('coFeath', 'Edge Feather', 0, 15, co.feather, 'px')}
      ` : ''}

      ${co.mode === 'lasso' ? `
        <p class="text-gray-400 text-[11px]">Draw a closed loop around a subject on the canvas, then isolate or save as a sticker.</p>
        <div class="flex gap-1.5">
          <button id="btnLassoLayer" class="flex-1 py-2 rounded-lg bg-studio-accent text-white font-semibold">Cut to Layer</button>
          <button id="btnLassoSticker" class="flex-1 py-2 rounded-lg bg-studio-pink text-white font-semibold">Save Sticker</button>
        </div>
      ` : ''}

      <div class="border-t border-studio-border pt-2.5">
        <span class="block text-gray-300 font-semibold mb-1.5">My Stickers (${stickers.length})</span>
        ${stickers.length === 0 ? `<p class="text-[11px] text-gray-500">Use Freehand Lasso + "Save Sticker" to build your personal sticker tray.</p>` : `
          <div class="grid grid-cols-4 gap-1.5 max-h-32 overflow-y-auto">
            ${stickers.map((s) => `
              <button class="sticker-place-btn aspect-square rounded-lg checker-bg border border-studio-border hover:border-studio-pink p-1 overflow-hidden" data-url="${s.dataUrl}">
                <img src="${s.dataUrl}" class="w-full h-full object-contain" />
              </button>
            `).join('')}
          </div>
        `}
      </div>
    `;

    container.querySelectorAll('.co-mode-btn').forEach((b) => {
      b.addEventListener('click', () => { co.mode = b.dataset.mode; renderContextualPanel(); needsRender = true; });
    });
    bindRange('coSize', 'px', (v) => { co.size = v; });
    bindRange('coHard', '%', (v) => { co.hardness = v / 100; });
    bindRange('coTol', '', (v) => { co.tolerance = v; });
    bindRange('coFeath', 'px', (v) => { co.feather = v; });

    document.getElementById('btnLassoLayer')?.addEventListener('click', () => {
      if (!executeLassoCutout(false)) showToast('Draw a lasso loop on the canvas first');
    });
    document.getElementById('btnLassoSticker')?.addEventListener('click', () => {
      if (executeLassoCutout(true)) showToast('Saved to My Stickers!');
      else showToast('Draw a lasso loop on the canvas first');
    });
    container.querySelectorAll('.sticker-place-btn').forEach((b) => {
      b.addEventListener('click', () => placeStickerFromDataUrl(b.dataset.url));
    });
  }

  // 11. MEME & TYPOGRAPHY STUDIO (ARABIC + ENGLISH + MEME GENERATORS + COLLAGE)
  else if (tool === 'text') {
    const tp = active?.type === 'text' ? active.textProps : null;
    container.innerHTML = `
      <div class="space-y-1.5">
        <span class="block text-gray-300 font-semibold">Quick Meme Generators</span>
        <div class="grid grid-cols-2 gap-1.5">
          <button id="btnNewTextLayer" class="py-1.5 px-2 rounded-lg bg-studio-accent hover:bg-studio-accentHover text-white font-semibold">+ Add Text</button>
          <button id="btnGenClassicMeme" class="py-1.5 px-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border">Classic Top/Bottom</button>
          <button id="btnGenCaptionLight" class="py-1.5 px-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border">White Caption Header</button>
          <button id="btnGenCaptionDark" class="py-1.5 px-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border">Dark Caption Header</button>
        </div>
        <div class="grid grid-cols-2 gap-1.5 pt-1">
          <button id="btnCollageSide" class="py-1.5 px-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-[10px]">Side-by-Side Collage</button>
          <button id="btnCollageStack" class="py-1.5 px-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-[10px]">Top-Bottom Collage</button>
        </div>
      </div>

      ${tp ? `
        <div class="border-t border-studio-border pt-3 space-y-2.5">
          <textarea id="txtContent" rows="2" dir="auto" placeholder="Type English or Arabic text..." class="w-full bg-studio-bg border border-studio-border rounded-lg p-2 text-xs text-white focus:outline-none focus:border-studio-accent">${tp.text}</textarea>

          <select id="txtFont" class="w-full bg-studio-bg border border-studio-border rounded-lg px-2 py-1.5 text-xs">
            ${AVAILABLE_FONTS.map((f) => `<option value="${f.value}" ${tp.fontFamily === f.value ? 'selected' : ''}>${f.label}</option>`).join('')}
          </select>

          <div class="flex items-center gap-1">
            <button id="btnTxtBold" class="px-2.5 py-1 rounded border ${tp.bold ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'} font-bold">B</button>
            <button id="btnTxtItalic" class="px-2.5 py-1 rounded border ${tp.italic ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'} italic">I</button>
            <button data-align="left" class="txt-align-btn flex-1 py-1 rounded border ${tp.align === 'left' ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'}">L</button>
            <button data-align="center" class="txt-align-btn flex-1 py-1 rounded border ${tp.align === 'center' ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'}">C</button>
            <button data-align="right" class="txt-align-btn flex-1 py-1 rounded border ${tp.align === 'right' ? 'border-studio-accent bg-studio-accent/25' : 'border-studio-border bg-studio-bg'}">R</button>
          </div>

          ${sliderRow('txtSize', 'Font Size', 14, 220, tp.fontSize, 'px')}
          ${sliderRow('txtSpacing', 'Letter Spacing', -4, 30, tp.letterSpacing, 'px')}
          ${sliderRow('txtLineH', 'Line Height', 0.8, 2.2, tp.lineHeight, 'x', 0.05)}

          <div class="flex items-center justify-between">
            <div class="flex items-center gap-1.5">
              <input id="txtColor" type="color" value="${tp.color}" class="studio-color" />
              <span>Fill</span>
            </div>
            <div class="flex items-center gap-1.5">
              <input id="txtStrokeColor" type="color" value="${tp.strokeColor}" class="studio-color" />
              <span>Outline</span>
            </div>
          </div>

          ${sliderRow('txtStrokeW', 'Outline Thickness', 0, 24, tp.strokeWidth, 'px')}
          ${sliderRow('txtShadow', 'Drop Shadow', 0, 30, tp.shadowBlur, 'px')}

          <div class="p-2 rounded-lg bg-studio-bg border border-studio-border space-y-2">
            <label class="flex items-center justify-between cursor-pointer">
              <span class="font-medium">Highlight Pill Box</span>
              <input id="txtPillCheck" type="checkbox" ${tp.pillBg ? 'checked' : ''} class="accent-pink-500" />
            </label>
            ${tp.pillBg ? `
              <div class="flex items-center justify-between">
                <span class="text-gray-400">Pill Color</span>
                <input id="txtPillColor" type="color" value="${tp.pillColor}" class="studio-color" />
              </div>
              ${sliderRow('txtPillRad', 'Pill Corner Radius', 0, 48, tp.pillRadius, 'px')}
            ` : ''}
          </div>
        </div>
      ` : ''}
    `;

    document.getElementById('btnNewTextLayer')?.addEventListener('click', () => addTextLayer({ text: 'EDIT ME' }));
    document.getElementById('btnGenClassicMeme')?.addEventListener('click', () => generateClassicMeme());
    document.getElementById('btnGenCaptionLight')?.addEventListener('click', () => generateModernCaptionHeader('When the client-side editor runs at 60fps 🚀', false));
    document.getElementById('btnGenCaptionDark')?.addEventListener('click', () => generateModernCaptionHeader('Dark mode studio mode activated ✨', true));

    const inputCollage = document.getElementById('fileInputCollage');
    document.getElementById('btnCollageSide')?.addEventListener('click', () => {
      inputCollage.dataset.layout = 'side-by-side'; inputCollage.click();
    });
    document.getElementById('btnCollageStack')?.addEventListener('click', () => {
      inputCollage.dataset.layout = 'top-bottom'; inputCollage.click();
    });

    if (tp) {
      const txtEl = document.getElementById('txtContent');
      txtEl.addEventListener('input', () => {
        tp.text = txtEl.value;
        active.name = txtEl.value.slice(0, 22) || 'Text Layer';
        needsRender = true;
      });
      txtEl.addEventListener('change', () => { renderLayersPanel(); pushHistory('Edit Text'); });

      document.getElementById('txtFont').addEventListener('change', (e) => {
        tp.fontFamily = e.target.value; pushHistory('Change Font'); needsRender = true;
      });
      document.getElementById('btnTxtBold').addEventListener('click', () => {
        tp.bold = !tp.bold; renderContextualPanel(); needsRender = true;
      });
      document.getElementById('btnTxtItalic').addEventListener('click', () => {
        tp.italic = !tp.italic; renderContextualPanel(); needsRender = true;
      });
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
      document.getElementById('txtPillCheck').addEventListener('change', (e) => {
        tp.pillBg = e.target.checked; renderContextualPanel(); needsRender = true;
      });
      document.getElementById('txtPillColor')?.addEventListener('input', (e) => { tp.pillColor = e.target.value; needsRender = true; });
    }
  }

  // 12. FREEHAND DRAWING BRUSHES
  else if (tool === 'draw') {
    const b = store.brush;
    container.innerHTML = `
      <div class="grid grid-cols-2 gap-1.5">
        ${[
          { id: 'pen', label: 'Standard Pen' },
          { id: 'airbrush', label: 'Soft Airbrush' },
          { id: 'highlighter', label: 'Highlighter' },
          { id: 'neon', label: 'Neon Glow' }
        ].map((st) => `
          <button class="draw-style-btn py-1.5 rounded-lg border text-[11px] font-medium ${b.drawStyle === st.id ? 'border-studio-pink bg-studio-pink/20 text-white' : 'border-studio-border bg-studio-bg text-gray-300'}" data-style="${st.id}">${st.label}</button>
        `).join('')}
      </div>
      ${sliderRow('drawSize', 'Brush Size', 2, 140, b.size, 'px')}
      ${sliderRow('drawOp', 'Opacity', 10, 100, Math.round(b.opacity * 100), '%')}
      <div class="flex items-center justify-between pt-1">
        <div class="flex items-center gap-2">
          <input id="drawColor" type="color" value="${b.color}" class="studio-color" />
          <span class="font-mono text-[11px]">${b.color}</span>
        </div>
        <div class="flex gap-1">
          ${['#ec4899', '#7c3aed', '#ef4444', '#facc15', '#22c55e', '#ffffff'].map((sw) => `
            <button class="draw-swatch w-5 h-5 rounded border border-white/20" style="background:${sw}" data-color="${sw}"></button>
          `).join('')}
        </div>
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

  // 13. CALLOUT SHAPES
  else if (tool === 'shapes') {
    const sp = active?.type === 'shape' ? active.shapeProps : null;
    container.innerHTML = `
      <div class="grid grid-cols-3 gap-1.5">
        ${[
          { id: 'arrow', label: 'Arrow' },
          { id: 'circle', label: 'Circle' },
          { id: 'rect', label: 'Rectangle' },
          { id: 'speech', label: 'Speech' },
          { id: 'starburst', label: 'Starburst' }
        ].map((sh) => `
          <button class="add-shape-btn py-2 rounded-lg bg-studio-bg hover:bg-studio-hover border border-studio-border text-[11px] font-medium" data-shape="${sh.id}">+ ${sh.label}</button>
        `).join('')}
      </div>

      ${sp ? `
        <div class="border-t border-studio-border pt-3 space-y-2.5">
          <div class="flex items-center justify-between">
            <label class="flex items-center gap-1.5">
              <input id="shpFillChk" type="checkbox" ${sp.fillEnabled ? 'checked' : ''} class="accent-purple-600" />
              <span>Fill Color</span>
            </label>
            <input id="shpFillCol" type="color" value="${sp.fillColor}" class="studio-color" />
          </div>
          <div class="flex items-center justify-between">
            <span>Stroke Color</span>
            <input id="shpStrokeCol" type="color" value="${sp.strokeColor}" class="studio-color" />
          </div>
          ${sliderRow('shpStrokeW', 'Stroke Width', 0, 32, sp.strokeWidth, 'px')}
        </div>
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
    showToast('Copied full-res PNG to clipboard!');
  } catch {
    showToast('Clipboard blocked — use Download in Export');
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
function bindKeyboardShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

    if (e.code === 'Space') {
      e.preventDefault();
      store.viewport.spacePressed = true;
      canvasEl.style.cursor = 'grab';
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'v') selectTool('select');
    else if (key === 'b') selectTool('draw');
    else if (key === 's') selectTool('clone');
    else if (key === 'e') selectTool('cutout');
    else if (key === 't') selectTool('text');
    else if (key === 'c') selectTool('crop');
    else if (key === '[' || key === ']') {
      const delta = key === ']' ? 8 : -8;
      store.brush.size = Math.max(4, Math.min(240, store.brush.size + delta));
      store.clone.size = Math.max(4, Math.min(240, store.clone.size + delta));
      store.cutout.size = Math.max(4, Math.min(240, store.cutout.size + delta));
      store.liquify.size = Math.max(12, Math.min(280, store.liquify.size + delta));
      renderContextualPanel();
      needsRender = true;
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (store.activeLayerId) deleteLayer(store.activeLayerId);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      store.viewport.spacePressed = false;
      canvasEl.style.cursor = 'default';
    }
  });
}
