import { store, getActiveLayer, createLayer, pushHistory, emit, cloneCanvas, docToLayerLocal } from './state.js';

export const AVAILABLE_FONTS = [
  { label: 'Impact (Classic Meme)', value: 'Impact' },
  { label: 'Cairo (Arabic / English Bold)', value: 'Cairo' },
  { label: 'Tajawal (Arabic Modern)', value: 'Tajawal' },
  { label: 'Almarai (Arabic Clean)', value: 'Almarai' },
  { label: 'Anton (Condensed Poster)', value: 'Anton' },
  { label: 'Montserrat (Social Caption)', value: 'Montserrat' },
  { label: 'Comic Neue (Comic Meme)', value: 'Comic Neue' }
];

export function addTextLayer(customProps = {}) {
  const baseSize = Math.max(36, Math.round(store.doc.width * 0.068));
  const layer = createLayer({
    name: customProps.name || 'Text Layer',
    type: 'text',
    x: customProps.x ?? store.doc.width / 2,
    y: customProps.y ?? store.doc.height / 2,
    textProps: {
      text: 'TOP TEXT',
      fontFamily: 'Impact',
      fontSize: baseSize,
      bold: false,
      italic: false,
      align: 'center',
      letterSpacing: 1,
      lineHeight: 1.18,
      color: '#ffffff',
      strokeColor: '#000000',
      strokeWidth: Math.max(3, Math.round(baseSize * 0.075)),
      shadowBlur: 6,
      shadowColor: 'rgba(0,0,0,0.75)',
      pillBg: false,
      pillColor: '#000000',
      pillPadding: 20,
      pillRadius: 16,
      ...customProps
    }
  });

  store.layers.push(layer);
  store.activeLayerId = layer.id;
  pushHistory('Add Text');
  emit('stateChange');
  emit('render');
  return layer;
}

// Quick Meme Layout 1: Classic Top & Bottom Impact Meme
export function generateClassicMeme(topText = 'WHEN YOU FIX A BUG', bottomText = 'WITHOUT READING THE DOCS') {
  const size = Math.max(38, Math.round(store.doc.width * 0.072));
  const stroke = Math.max(4, Math.round(size * 0.08));

  addTextLayer({
    name: 'Top Meme Text',
    text: topText,
    y: store.doc.height * 0.11,
    fontFamily: 'Impact',
    fontSize: size,
    strokeWidth: stroke
  });

  addTextLayer({
    name: 'Bottom Meme Text',
    text: bottomText,
    y: store.doc.height * 0.89,
    fontFamily: 'Impact',
    fontSize: size,
    strokeWidth: stroke
  });
}

// Quick Meme Layout 2: Modern Social Caption Header (Extends Top Padding Bar)
export function generateModernCaptionHeader(captionText = 'POV: Everything runs 100% client-side at 60fps 🔥', darkTheme = false) {
  const barH = Math.round(store.doc.height * 0.22);
  const oldH = store.doc.height;
  store.doc.height = oldH + barH;

  // Shift existing layers down below the new caption bar
  for (const l of store.layers) {
    l.y += barH;
  }

  // Create solid header bar layer at the top
  const barLayer = createLayer({
    name: 'Caption Header Bar',
    type: 'shape',
    x: store.doc.width / 2,
    y: barH / 2,
    width: store.doc.width,
    height: barH,
    shapeProps: {
      shapeType: 'rect',
      fillEnabled: true,
      fillColor: darkTheme ? '#181b20' : '#ffffff',
      strokeWidth: 0,
      cornerRadius: 0
    }
  });
  store.layers.push(barLayer);

  const fontSize = Math.max(26, Math.round(store.doc.width * 0.044));
  addTextLayer({
    name: 'Social Caption',
    text: captionText,
    x: store.doc.width * 0.48,
    y: barH * 0.5,
    fontFamily: 'Montserrat',
    fontSize,
    bold: true,
    align: 'left',
    color: darkTheme ? '#ffffff' : '#111827',
    strokeWidth: 0,
    shadowBlur: 0
  });
}

// Quick Meme Layout 3: Side-by-Side or Top-Bottom 2-Image Comparison Collage
export function buildTwoImageCollage(secondImg, layout = 'side-by-side') {
  const firstLayer = store.layers.find((l) => l.type === 'image' && l.sourceCanvas);
  if (!firstLayer) return;

  const img2Canvas = document.createElement('canvas');
  img2Canvas.width = secondImg.width;
  img2Canvas.height = secondImg.height;
  img2Canvas.getContext('2d').drawImage(secondImg, 0, 0);

  const gap = 12;
  if (layout === 'side-by-side') {
    const targetH = Math.max(720, firstLayer.height);
    const w1 = Math.round((firstLayer.sourceCanvas.width / firstLayer.sourceCanvas.height) * targetH);
    const w2 = Math.round((secondImg.width / secondImg.height) * targetH);
    store.doc.width = w1 + w2 + gap;
    store.doc.height = targetH;

    firstLayer.width = w1;
    firstLayer.height = targetH;
    firstLayer.x = w1 / 2;
    firstLayer.y = targetH / 2;

    const secondLayer = createLayer({
      name: 'Collage Image 2',
      type: 'image',
      width: w2,
      height: targetH,
      x: w1 + gap + w2 / 2,
      y: targetH / 2,
      sourceCanvas: img2Canvas
    });
    store.layers.push(secondLayer);
    store.activeLayerId = secondLayer.id;
  } else {
    const targetW = Math.max(720, firstLayer.width);
    const h1 = Math.round((firstLayer.sourceCanvas.height / firstLayer.sourceCanvas.width) * targetW);
    const h2 = Math.round((secondImg.height / secondImg.width) * targetW);
    store.doc.width = targetW;
    store.doc.height = h1 + h2 + gap;

    firstLayer.width = targetW;
    firstLayer.height = h1;
    firstLayer.x = targetW / 2;
    firstLayer.y = h1 / 2;

    const secondLayer = createLayer({
      name: 'Collage Image 2',
      type: 'image',
      width: targetW,
      height: h2,
      x: targetW / 2,
      y: h1 + gap + h2 / 2,
      sourceCanvas: img2Canvas
    });
    store.layers.push(secondLayer);
    store.activeLayerId = secondLayer.id;
  }

  store.doc.fit.mode = 'solid';
  store.doc.fit.solidColor = '#0f1115';
  pushHistory('2-Image Meme Collage');
  emit('fitViewport');
  emit('stateChange');
  emit('render');
}

// Vector Callout Shapes
export function addShapeLayer(shapeType = 'arrow') {
  const size = Math.round(Math.min(store.doc.width, store.doc.height) * 0.28);
  const layer = createLayer({
    name: `Shape (${shapeType})`,
    type: 'shape',
    width: shapeType === 'arrow' ? size * 1.25 : size,
    height: shapeType === 'arrow' ? size * 0.65 : size,
    x: store.doc.width / 2,
    y: store.doc.height / 2,
    shapeProps: {
      shapeType,
      fillEnabled: shapeType !== 'circle' && shapeType !== 'rect',
      fillColor: '#ec4899',
      strokeColor: '#ef4444',
      strokeWidth: 8,
      cornerRadius: 16
    }
  });
  store.layers.push(layer);
  store.activeLayerId = layer.id;
  pushHistory('Add Shape');
  emit('stateChange');
  emit('render');
  return layer;
}

// Canvas Fit Aspect Ratio Presets without Distorting Foreground Image
export function applyCanvasAspectRatio(newW, newH) {
  const oldW = store.doc.width;
  const oldH = store.doc.height;
  store.doc.width = newW;
  store.doc.height = newH;

  // Auto-scale primary image to fit cleanly inside new canvas bounds without distortion
  const mainImg = store.layers.find((l) => l.type === 'image' && l.width > 0 && l.height > 0);
  if (mainImg) {
    const scale = Math.min(newW / mainImg.width, newH / mainImg.height);
    mainImg.width *= scale;
    mainImg.height *= scale;
    mainImg.x = newW / 2;
    mainImg.y = newH / 2;
  }

  // Re-center other layers proportionally
  for (const l of store.layers) {
    if (l === mainImg) continue;
    l.x = (l.x / oldW) * newW;
    l.y = (l.y / oldH) * newH;
  }

  if (store.doc.fit.mode === 'transparent') {
    store.doc.fit.mode = 'blur';
  }

  pushHistory('Canvas Fit Aspect Ratio');
  emit('fitViewport');
  emit('stateChange');
  emit('render');
}

// Crop & Resize Execution (Supports both 'layer' Overlay Crop and 'canvas' Full Crop)
export function canCropActiveLayer() {
  const active = getActiveLayer();
  return !!(active && !active.locked && (active.type === 'image' || active.type === 'paint') && active.sourceCanvas);
}

export function initCropBox(target = null) {
  const active = getActiveLayer();
  const layerEligible = canCropActiveLayer();
  const isOverlay = store.layers.length > 1 && store.layers.indexOf(active) > 0 && layerEligible;
  const resolvedTarget = target || (isOverlay ? 'layer' : 'canvas');

  if (resolvedTarget === 'layer' && layerEligible) {
    const left = Math.max(0, active.x - active.width / 2);
    const top = Math.max(0, active.y - active.height / 2);
    const right = Math.min(store.doc.width, active.x + active.width / 2);
    const bottom = Math.min(store.doc.height, active.y + active.height / 2);
    const w = Math.max(32, right - left);
    const h = Math.max(32, bottom - top);
    const padX = Math.round(w * 0.08);
    const padY = Math.round(h * 0.08);
    store.cropBox = {
      target: 'layer',
      layerId: active.id,
      x: Math.round(left + padX),
      y: Math.round(top + padY),
      w: Math.max(32, Math.round(w - padX * 2)),
      h: Math.max(32, Math.round(h - padY * 2)),
      aspect: null
    };
  } else {
    store.cropBox = {
      target: 'canvas',
      layerId: null,
      x: Math.round(store.doc.width * 0.1),
      y: Math.round(store.doc.height * 0.1),
      w: Math.round(store.doc.width * 0.8),
      h: Math.round(store.doc.height * 0.8),
      aspect: null
    };
  }
}

export function applyCropBox() {
  const c = store.cropBox;
  if (!c || c.w < 16 || c.h < 16) return;

  if (c.target === 'layer') {
    const layer = store.layers.find((l) => l.id === c.layerId) || getActiveLayer();
    if (!layer || !layer.sourceCanvas) {
      store.cropBox = null;
      return;
    }

    const srcW = layer.sourceCanvas.width;
    const srcH = layer.sourceCanvas.height;
    const scaleX = srcW / layer.width;
    const scaleY = srcH / layer.height;
    const outW = Math.max(8, Math.round(c.w * scaleX));
    const outH = Math.max(8, Math.round(c.h * scaleY));

    const newSrc = document.createElement('canvas');
    newSrc.width = outW;
    newSrc.height = outH;
    const sCtx = newSrc.getContext('2d');
    sCtx.imageSmoothingEnabled = true;
    sCtx.imageSmoothingQuality = 'high';

    // Render layer's raw source pixels into the cropped box frame (handles rotation, flip & scale cleanly)
    const cropCenterX = c.x + c.w / 2;
    const cropCenterY = c.y + c.h / 2;
    sCtx.save();
    sCtx.translate(outW / 2, outH / 2);
    sCtx.scale(scaleX, scaleY);
    sCtx.translate(layer.x - cropCenterX, layer.y - cropCenterY);
    sCtx.rotate(layer.rotation);
    sCtx.scale(layer.flipX, layer.flipY);
    sCtx.drawImage(layer.sourceCanvas, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
    sCtx.restore();

    let newMask = null;
    if (layer.maskCanvas) {
      newMask = document.createElement('canvas');
      newMask.width = outW;
      newMask.height = outH;
      const mCtx = newMask.getContext('2d');
      mCtx.save();
      mCtx.translate(outW / 2, outH / 2);
      mCtx.scale(scaleX, scaleY);
      mCtx.translate(layer.x - cropCenterX, layer.y - cropCenterY);
      mCtx.rotate(layer.rotation);
      mCtx.scale(layer.flipX, layer.flipY);
      mCtx.drawImage(layer.maskCanvas, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
      mCtx.restore();
    }

    layer.sourceCanvas = newSrc;
    layer.maskCanvas = newMask;
    layer.processedCanvas = null;
    layer.width = Math.round(c.w);
    layer.height = Math.round(c.h);
    layer.x = cropCenterX;
    layer.y = cropCenterY;
    layer.rotation = 0;
    layer.flipX = 1;
    layer.flipY = 1;
    layer.dirty = true;

    store.cropBox = null;
    store.activeTool = 'select';
    pushHistory('Crop Layer');
    emit('stateChange');
    emit('render');
    return;
  }

  // Full Canvas Crop
  store.doc.width = Math.round(c.w);
  store.doc.height = Math.round(c.h);

  for (const l of store.layers) {
    l.x -= c.x;
    l.y -= c.y;
  }

  store.cropBox = null;
  store.activeTool = 'select';
  pushHistory('Crop Canvas');
  emit('fitViewport');
  emit('stateChange');
  emit('render');
}

export function resizeDocument(targetW, targetH) {
  const sx = targetW / Math.max(1, store.doc.width);
  const sy = targetH / Math.max(1, store.doc.height);
  store.doc.width = Math.round(targetW);
  store.doc.height = Math.round(targetH);

  for (const l of store.layers) {
    l.x *= sx;
    l.y *= sy;
    l.width *= sx;
    l.height *= sy;
    if (l.type === 'text' && l.textProps) {
      l.textProps.fontSize = Math.max(10, Math.round(l.textProps.fontSize * ((sx + sy) / 2)));
    }
  }

  pushHistory('Resize Image');
  emit('fitViewport');
  emit('stateChange');
  emit('render');
}

// Built-in Starter Canvas so the studio is immediately interactive on load
export function createStarterStudioCanvas() {
  const w = 1080;
  const h = 1080;
  store.doc.width = w;
  store.doc.height = h;

  const base = document.createElement('canvas');
  base.width = w;
  base.height = h;
  const ctx = base.getContext('2d');

  // Rich Cyberpunk / Synthwave Studio Scene
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#1e1b4b');
  grad.addColorStop(0.5, '#581c87');
  grad.addColorStop(1, '#be185d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Glowing Sun Disc
  const sunGrad = ctx.createLinearGradient(0, 220, 0, 680);
  sunGrad.addColorStop(0, '#fde047');
  sunGrad.addColorStop(0.5, '#fb7185');
  sunGrad.addColorStop(1, '#7c3aed');
  ctx.fillStyle = sunGrad;
  ctx.beginPath();
  ctx.arc(w / 2, 460, 230, 0, Math.PI * 2);
  ctx.fill();

  // Perspective Horizon Grid
  ctx.strokeStyle = 'rgba(236, 72, 153, 0.45)';
  ctx.lineWidth = 2;
  for (let y = 640; y <= h; y += 44) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  for (let x = -400; x <= w + 400; x += 110) {
    ctx.beginPath();
    ctx.moveTo(w / 2 + (x - w / 2) * 0.2, 640);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  store.originalSnapshot = cloneCanvas(base);

  const bgLayer = createLayer({
    name: 'Studio Canvas',
    type: 'image',
    width: w,
    height: h,
    x: w / 2,
    y: h / 2,
    sourceCanvas: base
  });

  store.layers = [bgLayer];
  store.activeLayerId = bgLayer.id;
  pushHistory('Initial Canvas');
}

// Empty welcome workspace (no default image on startup)
export function initEmptyStudioWorkspace() {
  store.doc.width = 1080;
  store.doc.height = 1080;
  store.doc.fit.mode = 'transparent';
  store.doc.fit.padding = 0;
  store.doc.fit.borderRadius = 0;
  store.originalSnapshot = null;
  store.layers = [];
  store.activeLayerId = null;
  store.history.stack = [];
  store.history.index = -1;
  pushHistory('Empty Workspace');
}
