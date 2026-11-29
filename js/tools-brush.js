import { store, getActiveLayer, docToLayerLocal, cloneCanvas } from './state.js';

let strokeBackupCanvas = null;
let blurCacheCanvas = null;
let lastLocalPt = null;

function ensureEditableRasterLayer() {
  const layer = getActiveLayer();
  if (!layer || layer.locked) return null;
  if (layer.type !== 'image' && layer.type !== 'paint') return null;
  return layer;
}

function getLocalBrushRadius(layer, docDiameter) {
  const srcW = layer.sourceCanvas.width;
  const scale = srcW / layer.width;
  return Math.max(2, (docDiameter * scale) / 2);
}

export function beginBrushStroke(docPt, isAltKey = false) {
  const layer = ensureEditableRasterLayer();
  if (!layer) return false;

  const tool = store.activeTool;

  // Clone Stamp Alt+Click sets source point immediately
  if (tool === 'clone' && isAltKey) {
    store.clone.sourceDoc = { x: docPt.x, y: docPt.y };
    store.clone.strokeDelta = null;
    return false;
  }

  strokeBackupCanvas = cloneCanvas(layer.sourceCanvas);
  const localPt = docToLayerLocal(docPt.x, docPt.y, layer);
  lastLocalPt = localPt;

  if (tool === 'clone') {
    if (!store.clone.aligned || !store.clone.strokeDelta) {
      store.clone.strokeDelta = {
        dx: store.clone.sourceDoc.x - docPt.x,
        dy: store.clone.sourceDoc.y - docPt.y
      };
    }
  } else if (tool === 'blur' && store.selectiveBlur.mode === 'brush') {
    blurCacheCanvas = document.createElement('canvas');
    blurCacheCanvas.width = layer.sourceCanvas.width;
    blurCacheCanvas.height = layer.sourceCanvas.height;
    const bCtx = blurCacheCanvas.getContext('2d');
    const intensity = store.selectiveBlur.intensity;
    if (store.selectiveBlur.blurType === 'motion') {
      // Directional multi-tap motion blur approximation
      bCtx.globalAlpha = 0.2;
      for (let i = -4; i <= 4; i++) {
        bCtx.drawImage(layer.sourceCanvas, i * (intensity * 0.45), i * (intensity * 0.15));
      }
      bCtx.globalAlpha = 1;
    } else {
      bCtx.filter = `blur(${intensity}px)`;
      bCtx.drawImage(layer.sourceCanvas, 0, 0);
    }
  }

  applyBrushDab(layer, docPt, localPt, localPt);
  return true;
}

export function continueBrushStroke(docPt) {
  const layer = ensureEditableRasterLayer();
  if (!layer || !lastLocalPt) return;

  const localPt = docToLayerLocal(docPt.x, docPt.y, layer);
  const dist = Math.hypot(localPt.x - lastLocalPt.x, localPt.y - lastLocalPt.y);
  const step = Math.max(2, getLocalBrushRadius(layer, getActiveToolDiameter()) * 0.22);

  if (dist < step) return;

  const steps = Math.ceil(dist / step);
  let prev = lastLocalPt;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const interpLocal = {
      x: lastLocalPt.x + (localPt.x - lastLocalPt.x) * t,
      y: lastLocalPt.y + (localPt.y - lastLocalPt.y) * t
    };
    applyBrushDab(layer, docPt, interpLocal, prev);
    prev = interpLocal;
  }

  lastLocalPt = localPt;
}

export function endBrushStroke() {
  strokeBackupCanvas = null;
  blurCacheCanvas = null;
  lastLocalPt = null;
}

function getActiveToolDiameter() {
  switch (store.activeTool) {
    case 'clone': return store.clone.size;
    case 'heal': return store.heal.size;
    case 'mosaic': return store.mosaic.size;
    case 'blur': return store.selectiveBlur.size;
    case 'liquify': return store.liquify.size;
    default: return store.brush.size;
  }
}

function applyBrushDab(layer, docPt, localPt, prevLocalPt) {
  const ctx = layer.sourceCanvas.getContext('2d', { willReadFrequently: true });
  const tool = store.activeTool;

  if (tool === 'draw') {
    paintFreehandDab(ctx, layer, localPt, prevLocalPt);
  } else if (tool === 'clone') {
    paintCloneDab(ctx, layer, docPt, localPt);
  } else if (tool === 'heal') {
    paintSpotHealDab(ctx, layer, localPt);
  } else if (tool === 'mosaic') {
    paintMosaicDab(ctx, layer, localPt);
  } else if (tool === 'blur' && store.selectiveBlur.mode === 'brush') {
    paintSelectiveBlurDab(ctx, layer, localPt);
  } else if (tool === 'liquify') {
    applyLiquifyDab(ctx, layer, localPt, prevLocalPt);
  }

  layer.dirty = true;
}

// 1. Freehand Drawing (Pen, Soft Airbrush, Highlighter, Neon Glow)
function paintFreehandDab(ctx, layer, pt, prevPt) {
  const { color, opacity, drawStyle } = store.brush;
  const r = getLocalBrushRadius(layer, store.brush.size);

  ctx.save();
  if (drawStyle === 'highlighter') {
    ctx.globalAlpha = 0.22;
    ctx.globalCompositeOperation = 'multiply';
    ctx.strokeStyle = color;
    ctx.lineWidth = r * 2;
    ctx.lineCap = 'square';
    ctx.beginPath();
    ctx.moveTo(prevPt.x, prevPt.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  } else if (drawStyle === 'airbrush') {
    ctx.globalAlpha = opacity * 0.25;
    const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, r);
    grad.addColorStop(0, color);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fill();
  } else if (drawStyle === 'neon') {
    ctx.globalAlpha = opacity;
    ctx.shadowColor = color;
    ctx.shadowBlur = r * 1.4;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(2, r * 0.75);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(prevPt.x, prevPt.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  } else {
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = r * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(prevPt.x, prevPt.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  }
  ctx.restore();
}

// 2. Clone Stamp with Feathered Hardness & Aligned/Fixed Offset
function paintCloneDab(ctx, layer, docPt, localPt) {
  if (!strokeBackupCanvas || !store.clone.strokeDelta) return;
  const r = getLocalBrushRadius(layer, store.clone.size);
  const { hardness, opacity, strokeDelta } = store.clone;

  const srcDocX = docPt.x + strokeDelta.dx;
  const srcDocY = docPt.y + strokeDelta.dy;
  const srcLocal = docToLayerLocal(srcDocX, srcDocY, layer);

  if (store.clone.aligned) {
    store.clone.sourceDoc = { x: srcDocX, y: srcDocY };
  }

  const size = Math.ceil(r * 2);
  const dab = document.createElement('canvas');
  dab.width = size;
  dab.height = size;
  const dCtx = dab.getContext('2d');

  // Copy source pixels into dab
  dCtx.drawImage(
    strokeBackupCanvas,
    srcLocal.x - r, srcLocal.y - r, size, size,
    0, 0, size, size
  );

  // Apply radial feather mask according to hardness
  dCtx.globalCompositeOperation = 'destination-in';
  const grad = dCtx.createRadialGradient(r, r, r * Math.min(0.95, hardness), r, r, r);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  dCtx.fillStyle = grad;
  dCtx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.drawImage(dab, localPt.x - r, localPt.y - r);
  ctx.restore();
}

// 3. Smart Patch / Spot Healing Brush (Boundary Ring Sampling & Inward Texture Blend)
function paintSpotHealDab(ctx, layer, localPt) {
  const r = Math.ceil(getLocalBrushRadius(layer, store.heal.size));
  const pad = Math.max(4, Math.ceil(r * 0.35));
  const outerR = r + pad;
  const w = layer.sourceCanvas.width;
  const h = layer.sourceCanvas.height;

  const x0 = Math.max(0, Math.floor(localPt.x - outerR));
  const y0 = Math.max(0, Math.floor(localPt.y - outerR));
  const x1 = Math.min(w, Math.ceil(localPt.x + outerR));
  const y1 = Math.min(h, Math.ceil(localPt.y + outerR));
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw <= 2 || bh <= 2) return;

  const img = ctx.getImageData(x0, y0, bw, bh);
  const d = img.data;

  // Collect boundary ring samples around the brush perimeter
  const ringSamples = [];
  for (let py = 0; py < bh; py++) {
    for (let px = 0; px < bw; px++) {
      const dist = Math.hypot(x0 + px - localPt.x, y0 + py - localPt.y);
      if (dist >= r && dist <= outerR) {
        const i = (py * bw + px) * 4;
        if (d[i + 3] > 20) {
          ringSamples.push([d[i], d[i + 1], d[i + 2]]);
        }
      }
    }
  }
  if (ringSamples.length === 0) return;

  const strength = store.heal.strength;
  for (let py = 0; py < bh; py++) {
    for (let px = 0; px < bw; px++) {
      const dist = Math.hypot(x0 + px - localPt.x, y0 + py - localPt.y);
      if (dist < r) {
        const i = (py * bw + px) * 4;
        const sample = ringSamples[(px * 7 + py * 13) % ringSamples.length];
        const falloff = (1 - dist / r) * strength;
        d[i] = d[i] * (1 - falloff) + sample[0] * falloff;
        d[i + 1] = d[i + 1] * (1 - falloff) + sample[1] * falloff;
        d[i + 2] = d[i + 2] * (1 - falloff) + sample[2] * falloff;
      }
    }
  }
  ctx.putImageData(img, x0, y0);
}

// 4. Mosaic / Pixelate Censor Brush
function paintMosaicDab(ctx, layer, localPt) {
  const r = Math.ceil(getLocalBrushRadius(layer, store.mosaic.size));
  const block = Math.max(4, store.mosaic.blockSize);
  const w = layer.sourceCanvas.width;
  const h = layer.sourceCanvas.height;

  const x0 = Math.max(0, Math.floor((localPt.x - r) / block) * block);
  const y0 = Math.max(0, Math.floor((localPt.y - r) / block) * block);
  const x1 = Math.min(w, Math.ceil((localPt.x + r) / block) * block);
  const y1 = Math.min(h, Math.ceil((localPt.y + r) / block) * block);

  for (let by = y0; by < y1; by += block) {
    for (let bx = x0; bx < x1; bx += block) {
      if (Math.hypot(bx + block / 2 - localPt.x, by + block / 2 - localPt.y) > r) continue;
      const bw = Math.min(block, w - bx);
      const bh = Math.min(block, h - by);
      const data = ctx.getImageData(bx, by, bw, bh).data;
      let sr = 0, sg = 0, sb = 0, count = 0;
      for (let i = 0; i < data.length; i += 4) {
        sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; count++;
      }
      if (count > 0) {
        ctx.fillStyle = `rgb(${Math.round(sr / count)},${Math.round(sg / count)},${Math.round(sb / count)})`;
        ctx.fillRect(bx, by, bw, bh);
      }
    }
  }
}

// 5. Selective Blur Brush (with Eraser Restore Toggle)
function paintSelectiveBlurDab(ctx, layer, localPt) {
  const sourceRef = store.selectiveBlur.eraser ? strokeBackupCanvas : blurCacheCanvas;
  if (!sourceRef) return;

  const r = getLocalBrushRadius(layer, store.selectiveBlur.size);
  const size = Math.ceil(r * 2);

  const dab = document.createElement('canvas');
  dab.width = size;
  dab.height = size;
  const dCtx = dab.getContext('2d');

  dCtx.drawImage(sourceRef, localPt.x - r, localPt.y - r, size, size, 0, 0, size, size);
  dCtx.globalCompositeOperation = 'destination-in';
  const grad = dCtx.createRadialGradient(r, r, r * 0.35, r, r, r);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  dCtx.fillStyle = grad;
  dCtx.fillRect(0, 0, size, size);

  ctx.drawImage(dab, localPt.x - r, localPt.y - r);
}

// 6. Liquify / Meme Warp (Push, Bloat/Expand, Pucker/Shrink with Bilinear Sampling)
function applyLiquifyDab(ctx, layer, pt, prevPt) {
  const r = Math.ceil(getLocalBrushRadius(layer, store.liquify.size));
  const strength = store.liquify.strength;
  const mode = store.liquify.mode;
  const w = layer.sourceCanvas.width;
  const h = layer.sourceCanvas.height;

  const x0 = Math.max(0, Math.floor(pt.x - r));
  const y0 = Math.max(0, Math.floor(pt.y - r));
  const x1 = Math.min(w, Math.ceil(pt.x + r));
  const y1 = Math.min(h, Math.ceil(pt.y + r));
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw <= 4 || bh <= 4) return;

  const srcImg = ctx.getImageData(x0, y0, bw, bh);
  const outImg = ctx.createImageData(bw, bh);
  const s = srcImg.data;
  const d = outImg.data;

  const moveX = pt.x - prevPt.x;
  const moveY = pt.y - prevPt.y;

  for (let py = 0; py < bh; py++) {
    for (let px = 0; px < bw; px++) {
      const gx = x0 + px;
      const gy = y0 + py;
      const dx = gx - pt.x;
      const dy = gy - pt.y;
      const dist = Math.hypot(dx, dy);
      const dstIdx = (py * bw + px) * 4;

      if (dist >= r) {
        d[dstIdx] = s[dstIdx];
        d[dstIdx + 1] = s[dstIdx + 1];
        d[dstIdx + 2] = s[dstIdx + 2];
        d[dstIdx + 3] = s[dstIdx + 3];
        continue;
      }

      const falloff = Math.pow(1 - dist / r, 2);
      let sx = px;
      let sy = py;

      if (mode === 'push') {
        sx = px - moveX * falloff * (strength * 1.4);
        sy = py - moveY * falloff * (strength * 1.4);
      } else if (mode === 'bloat') {
        const factor = 1 - falloff * strength * 0.45;
        sx = (pt.x - x0) + dx * factor;
        sy = (pt.y - y0) + dy * factor;
      } else if (mode === 'pucker') {
        const factor = 1 + falloff * strength * 0.55;
        sx = (pt.x - x0) + dx * factor;
        sy = (pt.y - y0) + dy * factor;
      }

      sx = Math.max(0, Math.min(bw - 1.001, sx));
      sy = Math.max(0, Math.min(bh - 1.001, sy));

      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;

      const i00 = (iy * bw + ix) * 4;
      const i10 = (iy * bw + (ix + 1)) * 4;
      const i01 = ((iy + 1) * bw + ix) * 4;
      const i11 = ((iy + 1) * bw + (ix + 1)) * 4;

      for (let c = 0; c < 4; c++) {
        const top = s[i00 + c] * (1 - fx) + s[i10 + c] * fx;
        const bot = s[i01 + c] * (1 - fx) + s[i11 + c] * fx;
        d[dstIdx + c] = top * (1 - fy) + bot * fy;
      }
    }
  }

  ctx.putImageData(outImg, x0, y0);
}
