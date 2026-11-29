import { DEFAULT_ADJUSTMENTS } from './filters.js';
import { drawSingleLayer } from './renderer.js';

const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
}

export function emit(event, payload) {
  if (!listeners.has(event)) return;
  for (const fn of listeners.get(event)) fn(payload);
}

export const store = {
  doc: {
    width: 1080,
    height: 1080,
    fit: {
      mode: 'transparent', // 'transparent' | 'blur' | 'solid' | 'gradient'
      blurRadius: 28,
      blurZoom: 1.15,
      solidColor: '#181b20',
      gradType: 'linear', // 'linear' | 'radial'
      gradColor1: '#7c3aed',
      gradColor2: '#ec4899',
      gradAngle: 135,
      padding: 0,
      borderRadius: 0,
      eyedropperActive: false
    },
    tiltShift: {
      enabled: false,
      x: 540,
      y: 540,
      radius: 220,
      feather: 140,
      blur: 14
    }
  },
  viewport: {
    zoom: 0.5,
    panX: 0,
    panY: 0,
    spacePressed: false,
    isComparing: false,
    snapGuides: { x: null, y: null },
    cursorDoc: null
  },
  activeTool: 'select',
  layers: [],
  activeLayerId: null,
  originalSnapshot: null, // Canvas holding pristine initial image for Before/After compare

  // Tool Configurations
  brush: {
    size: 36,
    hardness: 0.75,
    opacity: 1.0,
    color: '#ec4899',
    drawStyle: 'pen' // 'pen' | 'airbrush' | 'highlighter' | 'neon'
  },
  clone: {
    size: 44,
    hardness: 0.7,
    opacity: 1.0,
    aligned: true,
    sourceDoc: { x: 400, y: 400 },
    strokeDelta: null
  },
  heal: {
    size: 38,
    strength: 0.85
  },
  mosaic: {
    size: 46,
    blockSize: 16
  },
  selectiveBlur: {
    mode: 'brush', // 'brush' | 'tiltshift'
    blurType: 'gaussian', // 'gaussian' | 'motion'
    eraser: false,
    size: 56,
    intensity: 14
  },
  liquify: {
    mode: 'push', // 'push' | 'bloat' | 'pucker'
    size: 90,
    strength: 0.55
  },
  cutout: {
    mode: 'erase', // 'erase' | 'restore' | 'wand' | 'lasso'
    size: 42,
    hardness: 0.8,
    tolerance: 36,
    feather: 2,
    lassoPoints: []
  },
  cropBox: null, // { x, y, w, h, aspect }
  history: {
    stack: [],
    index: -1,
    maxSteps: 30
  }
};

export function getActiveLayer() {
  return store.layers.find((l) => l.id === store.activeLayerId) || null;
}

export function cloneCanvas(src) {
  if (!src) return null;
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

export function createMaskCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  return c;
}

export function createLayer(opts = {}) {
  const id = 'layer_' + Math.random().toString(36).slice(2, 9);
  const w = opts.width || store.doc.width;
  const h = opts.height || store.doc.height;

  const layer = {
    id,
    name: opts.name || `Layer ${store.layers.length + 1}`,
    type: opts.type || 'image', // 'image' | 'text' | 'shape' | 'paint'
    visible: opts.visible !== undefined ? opts.visible : true,
    locked: opts.locked || false,
    opacity: opts.opacity !== undefined ? opts.opacity : 1,
    blendMode: opts.blendMode || 'source-over',
    x: opts.x !== undefined ? opts.x : store.doc.width / 2,
    y: opts.y !== undefined ? opts.y : store.doc.height / 2,
    width: w,
    height: h,
    rotation: opts.rotation || 0,
    flipX: opts.flipX || 1,
    flipY: opts.flipY || 1,
    sourceCanvas: opts.sourceCanvas || null,
    maskCanvas: opts.maskCanvas || ((opts.type === 'image' || opts.type === 'paint') ? createMaskCanvas(w, h) : null),
    processedCanvas: null,
    dirty: true,
    adjustments: { ...DEFAULT_ADJUSTMENTS, ...(opts.adjustments || {}) },
    preset: opts.preset || 'None',
    textProps: opts.textProps || null,
    shapeProps: opts.shapeProps || null
  };

  if (layer.type === 'paint' && !layer.sourceCanvas) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    layer.sourceCanvas = c;
  }

  return layer;
}

export function pushHistory(label = 'Edit') {
  const snapshot = {
    label,
    doc: JSON.parse(JSON.stringify(store.doc)),
    activeLayerId: store.activeLayerId,
    layers: store.layers.map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      visible: l.visible,
      locked: l.locked,
      opacity: l.opacity,
      blendMode: l.blendMode,
      x: l.x,
      y: l.y,
      width: l.width,
      height: l.height,
      rotation: l.rotation,
      flipX: l.flipX,
      flipY: l.flipY,
      sourceCanvas: cloneCanvas(l.sourceCanvas),
      maskCanvas: cloneCanvas(l.maskCanvas),
      adjustments: { ...l.adjustments },
      preset: l.preset,
      textProps: l.textProps ? { ...l.textProps } : null,
      shapeProps: l.shapeProps ? { ...l.shapeProps } : null
    }))
  };

  const h = store.history;
  if (h.index < h.stack.length - 1) {
    h.stack = h.stack.slice(0, h.index + 1);
  }
  h.stack.push(snapshot);
  if (h.stack.length > h.maxSteps) {
    h.stack.shift();
  }
  h.index = h.stack.length - 1;
  emit('historyChange');
}

function restoreSnapshot(snap) {
  store.doc = JSON.parse(JSON.stringify(snap.doc));
  store.activeLayerId = snap.activeLayerId;
  store.layers = snap.layers.map((l) => ({
    ...l,
    sourceCanvas: cloneCanvas(l.sourceCanvas),
    maskCanvas: cloneCanvas(l.maskCanvas),
    processedCanvas: null,
    dirty: true,
    adjustments: { ...l.adjustments },
    textProps: l.textProps ? { ...l.textProps } : null,
    shapeProps: l.shapeProps ? { ...l.shapeProps } : null
  }));
  emit('stateChange');
  emit('historyChange');
  emit('render');
}

export function undo() {
  if (store.history.index <= 0) return false;
  store.history.index--;
  restoreSnapshot(store.history.stack[store.history.index]);
  return true;
}

export function redo() {
  if (store.history.index >= store.history.stack.length - 1) return false;
  store.history.index++;
  restoreSnapshot(store.history.stack[store.history.index]);
  return true;
}

export function duplicateLayer(id) {
  const idx = store.layers.findIndex((l) => l.id === id);
  if (idx === -1) return;
  const orig = store.layers[idx];
  const copy = createLayer({
    ...orig,
    name: `${orig.name} Copy`,
    x: orig.x + 24,
    y: orig.y + 24,
    sourceCanvas: cloneCanvas(orig.sourceCanvas),
    maskCanvas: cloneCanvas(orig.maskCanvas),
    adjustments: { ...orig.adjustments },
    textProps: orig.textProps ? { ...orig.textProps } : null,
    shapeProps: orig.shapeProps ? { ...orig.shapeProps } : null
  });
  store.layers.splice(idx + 1, 0, copy);
  store.activeLayerId = copy.id;
  pushHistory('Duplicate Layer');
  emit('stateChange');
  emit('render');
}

export function deleteLayer(id) {
  if (store.layers.length <= 1) return false;
  const idx = store.layers.findIndex((l) => l.id === id);
  if (idx === -1) return false;
  store.layers.splice(idx, 1);
  if (store.activeLayerId === id) {
    store.activeLayerId = store.layers[Math.max(0, idx - 1)].id;
  }
  pushHistory('Delete Layer');
  emit('stateChange');
  emit('render');
  return true;
}

export function reorderLayers(fromIdx, toIdx) {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
  const [moved] = store.layers.splice(fromIdx, 1);
  store.layers.splice(toIdx, 0, moved);
  pushHistory('Reorder Layers');
  emit('stateChange');
  emit('render');
}

export function moveLayer(id, dir) {
  const idx = store.layers.findIndex((l) => l.id === id);
  const next = idx + dir;
  if (idx === -1 || next < 0 || next >= store.layers.length) return false;
  reorderLayers(idx, next);
  return true;
}

export function renameLayer(id, name) {
  const layer = store.layers.find((l) => l.id === id);
  const trimmed = (name || '').trim();
  if (!layer || !trimmed) return false;
  layer.name = trimmed;
  pushHistory('Rename Layer');
  emit('stateChange');
  return true;
}

export function mergeLayerDown(id) {
  const idx = store.layers.findIndex((l) => l.id === id);
  if (idx <= 0) return false;
  const top = store.layers[idx];
  const bottom = store.layers[idx - 1];

  const merged = document.createElement('canvas');
  merged.width = store.doc.width;
  merged.height = store.doc.height;
  const mCtx = merged.getContext('2d');

  drawSingleLayer(mCtx, bottom);
  drawSingleLayer(mCtx, top);

  const newLayer = createLayer({
    name: `${bottom.name} + ${top.name}`.slice(0, 28),
    type: 'image',
    width: store.doc.width,
    height: store.doc.height,
    x: store.doc.width / 2,
    y: store.doc.height / 2,
    sourceCanvas: merged
  });

  store.layers.splice(idx - 1, 2, newLayer);
  store.activeLayerId = newLayer.id;
  pushHistory('Merge Layer Down');
  emit('stateChange');
  emit('render');
  return true;
}

// Coordinate Conversion: Viewport Screen Pixels <-> Document Pixels
export function screenToDoc(sx, sy, viewportWidth, viewportHeight) {
  const { zoom, panX, panY } = store.viewport;
  const originX = viewportWidth / 2 + panX - (store.doc.width * zoom) / 2;
  const originY = viewportHeight / 2 + panY - (store.doc.height * zoom) / 2;
  return {
    x: (sx - originX) / zoom,
    y: (sy - originY) / zoom
  };
}

export function docToScreen(dx, dy, viewportWidth, viewportHeight) {
  const { zoom, panX, panY } = store.viewport;
  const originX = viewportWidth / 2 + panX - (store.doc.width * zoom) / 2;
  const originY = viewportHeight / 2 + panY - (store.doc.height * zoom) / 2;
  return {
    x: originX + dx * zoom,
    y: originY + dy * zoom
  };
}

// Document Pixels -> Layer Local Pixel Buffer Coordinates (accounting for translation, rotation, flip, scale)
export function docToLayerLocal(dx, dy, layer) {
  const tx = dx - layer.x;
  const ty = dy - layer.y;
  const cos = Math.cos(-layer.rotation);
  const sin = Math.sin(-layer.rotation);
  const rx = (tx * cos - ty * sin) * layer.flipX;
  const ry = (tx * sin + ty * cos) * layer.flipY;

  const srcW = layer.sourceCanvas ? layer.sourceCanvas.width : layer.width;
  const srcH = layer.sourceCanvas ? layer.sourceCanvas.height : layer.height;
  const scaleX = srcW / layer.width;
  const scaleY = srcH / layer.height;

  return {
    x: (rx + layer.width / 2) * scaleX,
    y: (ry + layer.height / 2) * scaleY
  };
}
