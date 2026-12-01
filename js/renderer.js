import { store, docToScreen, screenToDoc } from './state.js';
import { applyLayerAdjustments } from './filters.js';

const layerScratch = document.createElement('canvas');
const layerScratchCtx = layerScratch.getContext('2d');

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function renderTextLayer(ctx, layer) {
  const tp = layer.textProps;
  if (!tp) return;

  const fontStyle = `${tp.italic ? 'italic ' : ''}${tp.bold ? 'bold ' : ''}${tp.fontSize}px "${tp.fontFamily}", sans-serif`;
  ctx.font = fontStyle;
  ctx.textBaseline = 'middle';

  const lines = (tp.text || 'TEXT').split('\n');
  const lineHeightPx = tp.fontSize * (tp.lineHeight || 1.2);
  const hasArabic = /[\u0600-\u06FF]/.test(tp.text || '');
  ctx.direction = hasArabic ? 'rtl' : 'ltr';

  // Measure lines for accurate bounding box & highlight pill
  let maxW = 40;
  const widths = lines.map((line) => {
    const w = ctx.measureText(line || ' ').width + Math.max(0, line.length - 1) * (tp.letterSpacing || 0);
    if (w > maxW) maxW = w;
    return w;
  });

  const padX = tp.pillBg ? (tp.pillPadding || 18) : 10;
  const padY = tp.pillBg ? (tp.pillPadding || 18) * 0.65 : 8;
  const totalW = maxW + padX * 2;
  const totalH = lines.length * lineHeightPx + padY * 2;

  layer.width = totalW;
  layer.height = totalH;

  const left = -totalW / 2;
  const top = -totalH / 2;

  // Optional Instagram/TikTok Highlight Pill Box
  if (tp.pillBg) {
    ctx.save();
    ctx.fillStyle = tp.pillColor || '#000000';
    drawRoundedRectPath(ctx, left, top, totalW, totalH, tp.pillRadius ?? 14);
    ctx.fill();
    ctx.restore();
  }

  // Drop Shadow
  if (tp.shadowBlur > 0) {
    ctx.shadowColor = tp.shadowColor || 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = tp.shadowBlur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(2, tp.shadowBlur * 0.25);
  }

  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  lines.forEach((line, idx) => {
    const yPos = top + padY + lineHeightPx * (idx + 0.5);
    let xPos = 0;
    if (tp.align === 'left') {
      ctx.textAlign = 'left';
      xPos = left + padX;
    } else if (tp.align === 'right') {
      ctx.textAlign = 'right';
      xPos = -left - padX;
    } else {
      ctx.textAlign = 'center';
      xPos = 0;
    }

    if ('letterSpacing' in ctx) {
      ctx.letterSpacing = `${tp.letterSpacing || 0}px`;
    }

    if (tp.strokeWidth > 0) {
      ctx.strokeStyle = tp.strokeColor || '#000000';
      ctx.lineWidth = tp.strokeWidth * 2;
      ctx.strokeText(line, xPos, yPos);
    }

    ctx.fillStyle = tp.color || '#ffffff';
    ctx.fillText(line, xPos, yPos);
  });
}

function renderShapeLayer(ctx, layer) {
  const sp = layer.shapeProps;
  if (!sp) return;
  const w = layer.width;
  const h = layer.height;
  const hw = w / 2;
  const hh = h / 2;

  ctx.save();
  ctx.fillStyle = sp.fillColor || '#ec4899';
  ctx.strokeStyle = sp.strokeColor || '#ffffff';
  ctx.lineWidth = sp.strokeWidth || 6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  ctx.beginPath();
  switch (sp.shapeType) {
    case 'rect':
      drawRoundedRectPath(ctx, -hw, -hh, w, h, sp.cornerRadius || 12);
      break;
    case 'circle':
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
      break;
    case 'arrow': {
      const shaftH = h * 0.28;
      const headW = Math.min(w * 0.45, h * 0.65);
      ctx.moveTo(-hw, -shaftH);
      ctx.lineTo(hw - headW, -shaftH);
      ctx.lineTo(hw - headW, -hh);
      ctx.lineTo(hw, 0);
      ctx.lineTo(hw - headW, hh);
      ctx.lineTo(hw - headW, shaftH);
      ctx.lineTo(-hw, shaftH);
      ctx.closePath();
      break;
    }
    case 'speech': {
      const boxH = h * 0.78;
      const topY = -hh;
      const botY = topY + boxH;
      const r = Math.min(24, w * 0.15, boxH * 0.25);
      ctx.moveTo(-hw + r, topY);
      ctx.arcTo(hw, topY, hw, botY, r);
      ctx.arcTo(hw, botY, -hw, botY, r);
      ctx.lineTo(-hw * 0.15, botY);
      ctx.lineTo(-hw * 0.45, hh);
      ctx.lineTo(-hw * 0.42, botY);
      ctx.arcTo(-hw, botY, -hw, topY, r);
      ctx.arcTo(-hw, topY, hw, topY, r);
      ctx.closePath();
      break;
    }
    case 'starburst': {
      const spikes = 14;
      const outerR = Math.min(hw, hh);
      const innerR = outerR * 0.62;
      for (let i = 0; i < spikes * 2; i++) {
        const rad = i % 2 === 0 ? outerR : innerR;
        const ang = (i * Math.PI) / spikes;
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
  }

  if (sp.fillEnabled) ctx.fill();
  if ((sp.strokeWidth || 0) > 0) ctx.stroke();
  ctx.restore();
}

function renderSmartFitBackground(ctx, docW, docH) {
  const fit = store.doc.fit;
  if (fit.mode === 'transparent') return;

  if (fit.mode === 'solid') {
    ctx.fillStyle = fit.solidColor;
    ctx.fillRect(0, 0, docW, docH);
    return;
  }

  if (fit.mode === 'gradient') {
    let grad;
    if (fit.gradType === 'radial') {
      grad = ctx.createRadialGradient(
        docW / 2, docH / 2, 10,
        docW / 2, docH / 2, Math.max(docW, docH) * 0.7
      );
    } else {
      const rad = (fit.gradAngle * Math.PI) / 180;
      const cx = docW / 2;
      const cy = docH / 2;
      const len = Math.abs(docW * Math.cos(rad)) + Math.abs(docH * Math.sin(rad));
      grad = ctx.createLinearGradient(
        cx - Math.cos(rad) * len * 0.5,
        cy - Math.sin(rad) * len * 0.5,
        cx + Math.cos(rad) * len * 0.5,
        cy + Math.sin(rad) * len * 0.5
      );
    }
    grad.addColorStop(0, fit.gradColor1);
    grad.addColorStop(1, fit.gradColor2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, docW, docH);
    return;
  }

  if (fit.mode === 'blur') {
    const baseImgLayer = store.layers.find((l) => l.type === 'image' && l.sourceCanvas);
    if (!baseImgLayer) return;
    const src = baseImgLayer.dirty ? applyLayerAdjustments(baseImgLayer) : (baseImgLayer.processedCanvas || baseImgLayer.sourceCanvas);

    ctx.save();
    const coverScale = Math.max(docW / src.width, docH / src.height) * (fit.blurZoom || 1.15);
    const drawW = src.width * coverScale;
    const drawH = src.height * coverScale;
    ctx.filter = `blur(${fit.blurRadius}px)`;
    ctx.drawImage(src, (docW - drawW) / 2, (docH - drawH) / 2, drawW, drawH);
    ctx.restore();
  }
}

export function drawSingleLayer(targetCtx, layer) {
  targetCtx.save();
  targetCtx.imageSmoothingEnabled = true;
  targetCtx.imageSmoothingQuality = 'high';
  targetCtx.globalAlpha = layer.opacity;
  targetCtx.globalCompositeOperation = layer.blendMode;
  targetCtx.translate(layer.x, layer.y);
  targetCtx.rotate(layer.rotation);
  targetCtx.scale(layer.flipX, layer.flipY);

  if (layer.type === 'image' || layer.type === 'paint') {
    const visual = layer.dirty ? applyLayerAdjustments(layer) : (layer.processedCanvas || layer.sourceCanvas);
    if (visual) {
      if (layer.maskCanvas) {
        layerScratch.width = visual.width;
        layerScratch.height = visual.height;
        layerScratchCtx.clearRect(0, 0, visual.width, visual.height);
        layerScratchCtx.drawImage(visual, 0, 0);
        layerScratchCtx.globalCompositeOperation = 'destination-in';
        layerScratchCtx.drawImage(layer.maskCanvas, 0, 0, visual.width, visual.height);
        layerScratchCtx.globalCompositeOperation = 'source-over';
        targetCtx.drawImage(layerScratch, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
      } else {
        targetCtx.drawImage(visual, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
      }
    }
  } else if (layer.type === 'text') {
    renderTextLayer(targetCtx, layer);
  } else if (layer.type === 'shape') {
    renderShapeLayer(targetCtx, layer);
  }

  targetCtx.restore();
}

// Renders the complete document at exact native resolution (used by both Viewport & Export)
export function renderComposite(targetCtx, width, height) {
  targetCtx.save();
  targetCtx.clearRect(0, 0, width, height);

  // 1. Smart Fit Background
  renderSmartFitBackground(targetCtx, width, height);

  // 2. Optional Inner Padding & Rounded Corner Clip for Foreground Content
  const pad = store.doc.fit.padding || 0;
  const rad = store.doc.fit.borderRadius || 0;
  if (pad > 0 || rad > 0) {
    targetCtx.save();
    const innerW = Math.max(20, width - pad * 2);
    const innerH = Math.max(20, height - pad * 2);
    drawRoundedRectPath(targetCtx, pad, pad, innerW, innerH, rad);
    targetCtx.clip();

    if (pad > 0) {
      const scale = Math.min(innerW / width, innerH / height);
      targetCtx.translate(width / 2, height / 2);
      targetCtx.scale(scale, scale);
      targetCtx.translate(-width / 2, -height / 2);
    }
  }

  // 3. Render Layer Stack Bottom-to-Top
  for (const layer of store.layers) {
    if (!layer.visible) continue;
    drawSingleLayer(targetCtx, layer);
  }

  if (pad > 0 || rad > 0) {
    targetCtx.restore();
  }

  // 4. Radial / Tilt-Shift Selective Blur Overlay
  const ts = store.doc.tiltShift;
  if (ts.enabled && ts.blur > 0) {
    const blurredCopy = document.createElement('canvas');
    blurredCopy.width = width;
    blurredCopy.height = height;
    const bCtx = blurredCopy.getContext('2d');
    bCtx.filter = `blur(${ts.blur}px)`;
    bCtx.drawImage(targetCtx.canvas, 0, 0);

    // Punch a feathered transparent hole in the focal zone
    bCtx.filter = 'none';
    bCtx.globalCompositeOperation = 'destination-out';
    const grad = bCtx.createRadialGradient(
      ts.x, ts.y, Math.max(10, ts.radius - ts.feather * 0.5),
      ts.x, ts.y, ts.radius + ts.feather
    );
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    bCtx.fillStyle = grad;
    bCtx.fillRect(0, 0, width, height);

    targetCtx.drawImage(blurredCopy, 0, 0);
  }

  targetCtx.restore();
}

// Offscreen Document Buffer for Viewport Display
const docBuffer = document.createElement('canvas');
const docBufferCtx = docBuffer.getContext('2d');

export function renderViewport(ctx, canvasEl) {
  const dpr = canvasEl._dpr || Math.min(window.devicePixelRatio || 1, 3);
  const vw = canvasEl._cssWidth || (canvasEl.width / dpr);
  const vh = canvasEl._cssHeight || (canvasEl.height / dpr);

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, vw, vh);

  const { zoom, panX, panY, isComparing } = store.viewport;
  const docW = store.doc.width;
  const docH = store.doc.height;

  // Before / After Hold-to-Compare Mode (Preserves exact zoom, pan & focal point!)
  if (isComparing && store.originalSnapshot) {
    const orig = store.originalSnapshot;
    const scaleX = docW / Math.max(1, orig.width);
    const scaleY = docH / Math.max(1, orig.height);
    const drawW = orig.width * scaleX * zoom;
    const drawH = orig.height * scaleY * zoom;

    // Dark studio backdrop + checkerboard
    ctx.fillStyle = '#0f1115';
    ctx.fillRect(0, 0, vw, vh);

    const tile = 12;
    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, scaledW, scaledH);
    ctx.clip();
    for (let y = originY; y < originY + scaledH; y += tile) {
      for (let x = originX; x < originX + scaledW; x += tile) {
        const even = (Math.floor((x - originX) / tile) + Math.floor((y - originY) / tile)) % 2 === 0;
        ctx.fillStyle = even ? '#222630' : '#191c24';
        ctx.fillRect(x, y, tile, tile);
      }
    }

    ctx.imageSmoothingEnabled = zoom < 2;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(orig, originX, originY, drawW, drawH);
    ctx.restore();

    ctx.strokeStyle = 'rgba(236, 72, 153, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(originX, originY, scaledW, scaledH);

    // Subtle crosshair indicator at last cursor/edit spot so the user never loses their place
    if (store.viewport.cursorDoc) {
      const fp = docToScreen(store.viewport.cursorDoc.x, store.viewport.cursorDoc.y, vw, vh);
      ctx.save();
      ctx.strokeStyle = '#ec4899';
      ctx.fillStyle = 'rgba(236, 72, 153, 0.25)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(fp.x, fp.y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  // Update full-resolution composite buffer
  if (docBuffer.width !== docW || docBuffer.height !== docH) {
    docBuffer.width = docW;
    docBuffer.height = docH;
  }
  renderComposite(docBufferCtx, docW, docH);

  const originX = vw / 2 + panX - (docW * zoom) / 2;
  const originY = vh / 2 + panY - (docH * zoom) / 2;
  const scaledW = docW * zoom;
  const scaledH = docH * zoom;

  // 1. Transparency Checkerboard under Document Bounds
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = 32;
  ctx.fillStyle = '#181b20';
  ctx.fillRect(originX, originY, scaledW, scaledH);
  ctx.restore();

  const tile = 12;
  ctx.save();
  ctx.beginPath();
  ctx.rect(originX, originY, scaledW, scaledH);
  ctx.clip();
  for (let y = originY; y < originY + scaledH; y += tile) {
    for (let x = originX; x < originX + scaledW; x += tile) {
      const even = (Math.floor((x - originX) / tile) + Math.floor((y - originY) / tile)) % 2 === 0;
      ctx.fillStyle = even ? '#222630' : '#191c24';
      ctx.fillRect(x, y, tile, tile);
    }
  }

  // 2. Draw Composited Document (Sharp HiDPI Downsampling)
  ctx.imageSmoothingEnabled = zoom < 2;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(docBuffer, originX, originY, scaledW, scaledH);
  ctx.restore();

  // Document Border Frame
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1;
  ctx.strokeRect(originX, originY, scaledW, scaledH);

  // 3. Magnetic Center Snap Guides
  const { x: snapX, y: snapY } = store.viewport.snapGuides;
  if (snapX !== null || snapY !== null) {
    ctx.save();
    ctx.strokeStyle = '#ec4899';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    if (snapX !== null) {
      const sx = originX + snapX * zoom;
      ctx.beginPath();
      ctx.moveTo(sx, originY - 24);
      ctx.lineTo(sx, originY + scaledH + 24);
      ctx.stroke();
    }
    if (snapY !== null) {
      const sy = originY + snapY * zoom;
      ctx.beginPath();
      ctx.moveTo(originX - 24, sy);
      ctx.lineTo(originX + scaledW + 24, sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. Active Layer Transform Bounding Box (in Select/Text/Shapes tools)
  const active = store.layers.find((l) => l.id === store.activeLayerId);
  if (active && active.visible && ['select', 'text', 'shapes'].includes(store.activeTool)) {
    drawTransformBox(ctx, active, vw, vh);
  }

  // 5. Interactive Crop Overlay
  if (store.activeTool === 'crop' && store.cropBox) {
    drawCropOverlay(ctx, store.cropBox, vw, vh);
  }

  // 6. Clone Stamp Source Crosshair Reticle
  if (store.activeTool === 'clone') {
    const srcPos = docToScreen(store.clone.sourceDoc.x, store.clone.sourceDoc.y, vw, vh);
    ctx.save();
    ctx.strokeStyle = '#ec4899';
    ctx.fillStyle = 'rgba(236, 72, 153, 0.2)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(srcPos.x, srcPos.y, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(srcPos.x - 18, srcPos.y);
    ctx.lineTo(srcPos.x + 18, srcPos.y);
    ctx.moveTo(srcPos.x, srcPos.y - 18);
    ctx.lineTo(srcPos.x, srcPos.y + 18);
    ctx.stroke();
    ctx.restore();
  }

  // 7. Tilt-Shift Focal Ring Overlay
  if (store.activeTool === 'blur' && store.selectiveBlur.mode === 'tiltshift' && store.doc.tiltShift.enabled) {
    const ts = store.doc.tiltShift;
    const center = docToScreen(ts.x, ts.y, vw, vh);
    const rInner = ts.radius * zoom;
    const rOuter = (ts.radius + ts.feather) * zoom;
    ctx.save();
    ctx.strokeStyle = '#7c3aed';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(center.x, center.y, rInner, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(236, 72, 153, 0.7)';
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(center.x, center.y, rOuter, 0, Math.PI * 2);
    ctx.stroke();

    // Center & Radius Drag Handles
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(center.x, center.y, 6, 0, Math.PI * 2);
    ctx.arc(center.x + rInner, center.y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 8. Freehand Lasso Path Overlay (Closed Preview + Fill)
  if (store.activeTool === 'cutout' && store.cutout.mode === 'lasso' && store.cutout.lassoPoints.length > 0) {
    const pts = store.cutout.lassoPoints;
    ctx.save();
    ctx.strokeStyle = '#ec4899';
    ctx.fillStyle = 'rgba(236, 72, 153, 0.16)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const sp = docToScreen(p.x, p.y, vw, vh);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    if (pts.length > 2) {
      ctx.closePath();
      ctx.fill();
    }
    ctx.stroke();
    ctx.restore();
  }

  // 9. Brush Cursor Ring Preview
  const brushTools = ['clone', 'heal', 'mosaic', 'blur', 'liquify', 'cutout', 'draw'];
  if (brushTools.includes(store.activeTool) && store.viewport.cursorDoc) {
    let bSize = store.brush.size;
    if (store.activeTool === 'clone') bSize = store.clone.size;
    if (store.activeTool === 'heal') bSize = store.heal.size;
    if (store.activeTool === 'mosaic') bSize = store.mosaic.size;
    if (store.activeTool === 'blur') bSize = store.selectiveBlur.size;
    if (store.activeTool === 'liquify') bSize = store.liquify.size;
    if (store.activeTool === 'cutout') bSize = store.cutout.size;

    if (!(store.activeTool === 'cutout' && ['wand', 'lasso'].includes(store.cutout.mode)) &&
        !(store.activeTool === 'blur' && store.selectiveBlur.mode === 'tiltshift')) {
      const cp = docToScreen(store.viewport.cursorDoc.x, store.viewport.cursorDoc.y, vw, vh);
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.shadowColor = 'rgba(0,0,0,0.8)';
      ctx.shadowBlur = 3;
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, (bSize * zoom) / 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
}

function drawTransformBox(ctx, layer, vw, vh) {
  const center = docToScreen(layer.x, layer.y, vw, vh);
  const w = layer.width * store.viewport.zoom;
  const h = layer.height * store.viewport.zoom;

  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(layer.rotation);

  ctx.strokeStyle = '#7c3aed';
  ctx.lineWidth = 1.75;
  ctx.strokeRect(-w / 2, -h / 2, w, h);

  // Rotation Stalk & Handle
  ctx.beginPath();
  ctx.moveTo(0, -h / 2);
  ctx.lineTo(0, -h / 2 - 24);
  ctx.stroke();

  ctx.fillStyle = '#ec4899';
  ctx.beginPath();
  ctx.arc(0, -h / 2 - 24, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 8 Resize Handles
  const pts = [
    [-w / 2, -h / 2], [0, -h / 2], [w / 2, -h / 2],
    [-w / 2, 0],                   [w / 2, 0],
    [-w / 2, h / 2],  [0, h / 2],  [w / 2, h / 2]
  ];
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#7c3aed';
  ctx.lineWidth = 2;
  for (const [hx, hy] of pts) {
    ctx.beginPath();
    ctx.rect(hx - 4.5, hy - 4.5, 9, 9);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

function drawCropOverlay(ctx, crop, vw, vh) {
  const tl = docToScreen(crop.x, crop.y, vw, vh);
  const br = docToScreen(crop.x + crop.w, crop.y + crop.h, vw, vh);
  const cw = br.x - tl.x;
  const ch = br.y - tl.y;

  ctx.save();
  // Darken outside region
  ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
  ctx.beginPath();
  ctx.rect(0, 0, vw, vh);
  ctx.rect(tl.x, tl.y, cw, ch);
  ctx.fill('evenodd');

  // Crop Border & Rule-of-Thirds Grid
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.strokeRect(tl.x, tl.y, cw, ch);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tl.x + cw / 3, tl.y); ctx.lineTo(tl.x + cw / 3, br.y);
  ctx.moveTo(tl.x + (cw * 2) / 3, tl.y); ctx.lineTo(tl.x + (cw * 2) / 3, br.y);
  ctx.moveTo(tl.x, tl.y + ch / 3); ctx.lineTo(br.x, tl.y + ch / 3);
  ctx.moveTo(tl.x, tl.y + (ch * 2) / 3); ctx.lineTo(br.x, tl.y + (ch * 2) / 3);
  ctx.stroke();

  // Corner Handles
  const corners = [
    [tl.x, tl.y], [br.x, tl.y],
    [tl.x, br.y], [br.x, br.y]
  ];
  ctx.fillStyle = '#ec4899';
  for (const [cx, cy] of corners) {
    ctx.fillRect(cx - 6, cy - 6, 12, 12);
  }
  ctx.restore();
}

export function getTransformHandleAt(sx, sy, layer, vw, vh, isTouch = false) {
  if (!layer) return null;
  const center = docToScreen(layer.x, layer.y, vw, vh);
  const dx = sx - center.x;
  const dy = sy - center.y;
  const cos = Math.cos(-layer.rotation);
  const sin = Math.sin(-layer.rotation);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;

  const w = layer.width * store.viewport.zoom;
  const h = layer.height * store.viewport.zoom;
  const hitR = isTouch ? 22 : 12;

  if (Math.hypot(lx - 0, ly - (-h / 2 - 24)) <= hitR) return 'rot';

  const handles = {
    tl: [-w / 2, -h / 2], tm: [0, -h / 2], tr: [w / 2, -h / 2],
    ml: [-w / 2, 0],                       mr: [w / 2, 0],
    bl: [-w / 2, h / 2],  bm: [0, h / 2],  br: [w / 2, h / 2]
  };

  for (const [name, [hx, hy]] of Object.entries(handles)) {
    if (Math.abs(lx - hx) <= hitR && Math.abs(ly - hy) <= hitR) return name;
  }

  if (Math.abs(lx) <= w / 2 && Math.abs(ly) <= h / 2) return 'move';
  return null;
}

export function sampleDocumentColor(docX, docY) {
  const x = Math.max(0, Math.min(docBuffer.width - 1, Math.round(docX)));
  const y = Math.max(0, Math.min(docBuffer.height - 1, Math.round(docY)));
  const p = docBufferCtx.getImageData(x, y, 1, 1).data;
  const hex = '#' + [p[0], p[1], p[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
  return hex;
}
