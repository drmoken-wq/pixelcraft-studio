import { store, getActiveLayer, docToLayerLocal, createLayer, pushHistory, emit } from './state.js';

const STICKER_STORAGE_KEY = 'pixelcraft_my_stickers_v1';

// 1. Non-Destructive Layer Alpha Mask Eraser & Restore
export function paintMaskAt(docPt) {
  const layer = getActiveLayer();
  if (!layer || layer.locked || !layer.maskCanvas) return;

  const local = docToLayerLocal(docPt.x, docPt.y, layer);
  const scale = layer.maskCanvas.width / layer.width;
  const r = Math.max(2, (store.cutout.size * scale) / 2);
  const hardness = store.cutout.hardness;
  const isRestore = store.cutout.mode === 'restore';

  const ctx = layer.maskCanvas.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = isRestore ? 'source-over' : 'destination-out';

  const grad = ctx.createRadialGradient(local.x, local.y, r * Math.min(0.95, hardness), local.x, local.y, r);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(local.x, local.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// 2. Magic Wand / Auto-Remove Color with Tolerance & Edge Feathering
export function applyMagicWand(docPt) {
  const layer = getActiveLayer();
  if (!layer || layer.locked || !layer.sourceCanvas || !layer.maskCanvas) return false;

  const local = docToLayerLocal(docPt.x, docPt.y, layer);
  const w = layer.sourceCanvas.width;
  const h = layer.sourceCanvas.height;
  const sx = Math.round(local.x);
  const sy = Math.round(local.y);

  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return false;

  const srcCtx = layer.sourceCanvas.getContext('2d');
  const srcData = srcCtx.getImageData(0, 0, w, h).data;
  const targetIdx = (sy * w + sx) * 4;
  const tr = srcData[targetIdx];
  const tg = srcData[targetIdx + 1];
  const tb = srcData[targetIdx + 2];

  const tol = store.cutout.tolerance;
  const feather = store.cutout.feather;

  const maskCtx = layer.maskCanvas.getContext('2d');
  const maskImg = maskCtx.getImageData(0, 0, w, h);
  const md = maskImg.data;

  // Connected flood-fill + soft edge feathering
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;

  queue[tail++] = sy * w + sx;
  visited[sy * w + sx] = 1;

  while (head < tail) {
    const pos = queue[head++];
    const px = pos % w;
    const py = (pos - px) / w;
    const i = pos * 4;

    const dist = Math.hypot(srcData[i] - tr, srcData[i + 1] - tg, srcData[i + 2] - tb);
    if (dist <= tol + feather * 4) {
      const alphaFactor = dist <= tol ? 0 : Math.min(1, (dist - tol) / Math.max(1, feather * 4));
      md[i + 3] = Math.round(md[i + 3] * alphaFactor);

      if (dist <= tol) {
        if (px > 0 && !visited[pos - 1]) { visited[pos - 1] = 1; queue[tail++] = pos - 1; }
        if (px < w - 1 && !visited[pos + 1]) { visited[pos + 1] = 1; queue[tail++] = pos + 1; }
        if (py > 0 && !visited[pos - w]) { visited[pos - w] = 1; queue[tail++] = pos - w; }
        if (py < h - 1 && !visited[pos + w]) { visited[pos + w] = 1; queue[tail++] = pos + w; }
      }
    }
  }

  maskCtx.putImageData(maskImg, 0, 0);
  pushHistory('Magic Wand Cutout');
  emit('render');
  return true;
}

// 3. Freehand Lasso Cutout -> Isolate into New Layer or Save to "My Stickers"
export function executeLassoCutout(saveToStickerTray = false) {
  const pts = store.cutout.lassoPoints;
  const layer = getActiveLayer();
  if (!layer || !layer.sourceCanvas || pts.length < 3) {
    store.cutout.lassoPoints = [];
    return null;
  }

  const localPts = pts.map((p) => docToLayerLocal(p.x, p.y, layer));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of localPts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const srcW = layer.sourceCanvas.width;
  const srcH = layer.sourceCanvas.height;
  minX = Math.max(0, Math.floor(minX));
  minY = Math.max(0, Math.floor(minY));
  maxX = Math.min(srcW, Math.ceil(maxX));
  maxY = Math.min(srcH, Math.ceil(maxY));

  const cw = maxX - minX;
  const ch = maxY - minY;
  if (cw < 8 || ch < 8) {
    store.cutout.lassoPoints = [];
    return null;
  }

  const cutCanvas = document.createElement('canvas');
  cutCanvas.width = cw;
  cutCanvas.height = ch;
  const cCtx = cutCanvas.getContext('2d');

  cCtx.save();
  cCtx.beginPath();
  localPts.forEach((p, idx) => {
    if (idx === 0) cCtx.moveTo(p.x - minX, p.y - minY);
    else cCtx.lineTo(p.x - minX, p.y - minY);
  });
  cCtx.closePath();
  cCtx.clip();
  cCtx.drawImage(layer.processedCanvas || layer.sourceCanvas, minX, minY, cw, ch, 0, 0, cw, ch);
  cCtx.restore();

  if (saveToStickerTray) {
    saveStickerToTray(cutCanvas);
  }

  const newLayer = createLayer({
    name: saveToStickerTray ? 'Saved Sticker' : 'Lasso Cutout',
    type: 'image',
    width: cw * (layer.width / srcW),
    height: ch * (layer.height / srcH),
    x: store.doc.width / 2,
    y: store.doc.height / 2,
    sourceCanvas: cutCanvas
  });

  store.layers.push(newLayer);
  store.activeLayerId = newLayer.id;
  store.cutout.lassoPoints = [];
  pushHistory('Lasso Cutout');
  emit('stateChange');
  emit('render');
  return newLayer;
}

export function getSavedStickers() {
  try {
    return JSON.parse(localStorage.getItem(STICKER_STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function saveStickerToTray(canvas) {
  // Normalize sticker max edge to 420px so localStorage holds plenty of stickers cleanly
  const maxDim = 420;
  const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const out = document.createElement('canvas');
  out.width = Math.round(canvas.width * scale);
  out.height = Math.round(canvas.height * scale);
  out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height);

  const list = getSavedStickers();
  list.unshift({
    id: 'stk_' + Date.now(),
    dataUrl: out.toDataURL('image/png')
  });
  if (list.length > 24) list.length = 24;
  localStorage.setItem(STICKER_STORAGE_KEY, JSON.stringify(list));
}

export function placeStickerFromDataUrl(dataUrl) {
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d').drawImage(img, 0, 0);

    const layer = createLayer({
      name: 'Sticker',
      type: 'image',
      width: img.width,
      height: img.height,
      x: store.doc.width / 2,
      y: store.doc.height / 2,
      sourceCanvas: c
    });
    store.layers.push(layer);
    store.activeLayerId = layer.id;
    pushHistory('Add Sticker');
    emit('stateChange');
    emit('render');
  };
  img.src = dataUrl;
}
