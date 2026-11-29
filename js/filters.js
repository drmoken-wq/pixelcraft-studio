export const DEFAULT_ADJUSTMENTS = {
  brightness: 0,   // -100 to 100
  contrast: 0,     // -100 to 100
  saturation: 0,   // -100 to 100
  exposure: 0,     // -100 to 100
  highlights: 0,   // -100 to 100
  shadows: 0,      // -100 to 100
  temperature: 0,  // -100 to 100
  tint: 0,         // -100 to 100
  hue: 0,          // -180 to 180
  sharpen: 0,      // 0 to 100
  blur: 0,         // 0 to 40
  vignette: 0,     // 0 to 100
  grain: 0         // 0 to 100
};

export const FILTER_PRESETS = {
  None: {},
  Vivid: {
    saturation: 38,
    contrast: 18,
    brightness: 6,
    sharpen: 22
  },
  'Warm Vintage': {
    temperature: 34,
    tint: 10,
    contrast: -10,
    saturation: -16,
    brightness: 8,
    vignette: 35,
    grain: 22
  },
  'Cool Matte': {
    temperature: -28,
    tint: -6,
    contrast: -14,
    shadows: 24,
    saturation: -12
  },
  'High-Contrast B&W': {
    saturation: -100,
    contrast: 48,
    highlights: 16,
    shadows: -14,
    sharpen: 25
  },
  'Cinematic HDR': {
    contrast: 32,
    highlights: -26,
    shadows: 34,
    saturation: 22,
    sharpen: 35,
    vignette: 28
  },
  'Retro VHS': {
    temperature: 14,
    tint: 26,
    hue: -12,
    contrast: 15,
    saturation: 28,
    grain: 45,
    vignette: 42
  },
  'Deep-Fried Meme': {
    saturation: 100,
    contrast: 92,
    sharpen: 100,
    exposure: 22,
    temperature: 35,
    grain: 55
  }
};

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hue2rgb(p, q, h + 1 / 3) * 255,
    hue2rgb(p, q, h) * 255,
    hue2rgb(p, q, h - 1 / 3) * 255
  ];
}

// True 3x3 Unsharp Mask Convolution Kernel
function applySharpenConvolution(data, width, height, amount) {
  const k = (amount / 100) * 1.4;
  if (k <= 0.001) return;

  const copy = new Uint8ClampedArray(data);
  const center = 1 + 4 * k;
  const edge = -k;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = (row + x) * 4;
      const top = ((row - width) + x) * 4;
      const bot = ((row + width) + x) * 4;
      const left = idx - 4;
      const right = idx + 4;

      for (let c = 0; c < 3; c++) {
        const val =
          copy[idx + c] * center +
          (copy[top + c] + copy[bot + c] + copy[left + c] + copy[right + c]) * edge;
        data[idx + c] = clamp255(val);
      }
    }
  }
}

export function applyLayerAdjustments(layer) {
  if (!layer.sourceCanvas) return null;
  const src = layer.sourceCanvas;
  const w = src.width;
  const h = src.height;

  if (!layer.processedCanvas) {
    layer.processedCanvas = document.createElement('canvas');
  }
  const out = layer.processedCanvas;
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });

  const adj = layer.adjustments;
  const hasAny = Object.keys(DEFAULT_ADJUSTMENTS).some((k) => adj[k] !== 0);

  if (!hasAny) {
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(src, 0, 0);
    layer.dirty = false;
    return out;
  }

  // Step 1: GPU-accelerated Gaussian blur pass if blur > 0
  ctx.clearRect(0, 0, w, h);
  if (adj.blur > 0) {
    ctx.save();
    ctx.filter = `blur(${adj.blur}px)`;
    ctx.drawImage(src, 0, 0);
    ctx.restore();
  } else {
    ctx.drawImage(src, 0, 0);
  }

  // Step 2: Per-pixel Light, Color, Hue, Grain & Vignette
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  const brightOffset = (adj.brightness / 100) * 110;
  const exposureMul = Math.pow(2, adj.exposure / 65);
  const contrastFactor = (259 * (adj.contrast * 1.6 + 255)) / (255 * (259 - adj.contrast * 1.6));
  const satMul = 1 + adj.saturation / 100;
  const tempShift = (adj.temperature / 100) * 45;
  const tintShift = (adj.tint / 100) * 35;
  const hueShift = adj.hue / 360;
  const shadowAmt = adj.shadows / 100;
  const highAmt = adj.highlights / 100;
  const grainAmt = (adj.grain / 100) * 65;
  const vigAmt = adj.vignette / 100;

  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const maxDistSq = halfW * halfW + halfH * halfH;

  for (let y = 0; y < h; y++) {
    const dy = y - halfH;
    const dySq = dy * dy;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] === 0) continue;

      let r = d[i];
      let g = d[i + 1];
      let b = d[i + 2];

      // Exposure & Brightness
      r = r * exposureMul + brightOffset;
      g = g * exposureMul + brightOffset;
      b = b * exposureMul + brightOffset;

      // Temperature & Tint
      r += tempShift;
      b -= tempShift;
      g -= tintShift * 0.6;
      r += tintShift * 0.4;
      b += tintShift * 0.4;

      // Highlights & Shadows tone curve
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (shadowAmt !== 0 && lum < 0.5) {
        const wShadow = Math.pow(1 - lum * 2, 1.6) * shadowAmt * 85;
        r += wShadow; g += wShadow; b += wShadow;
      }
      if (highAmt !== 0 && lum > 0.5) {
        const wHigh = Math.pow((lum - 0.5) * 2, 1.6) * highAmt * 85;
        r += wHigh; g += wHigh; b += wHigh;
      }

      // Contrast
      r = contrastFactor * (r - 128) + 128;
      g = contrastFactor * (g - 128) + 128;
      b = contrastFactor * (b - 128) + 128;

      // Saturation
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray + (r - gray) * satMul;
      g = gray + (g - gray) * satMul;
      b = gray + (b - gray) * satMul;

      // Hue Rotation
      if (hueShift !== 0) {
        const [hh, ss, ll] = rgbToHsl(clamp255(r), clamp255(g), clamp255(b));
        [r, g, b] = hslToRgb((hh + hueShift + 1) % 1, ss, ll);
      }

      // Film Grain
      if (grainAmt > 0) {
        const noise = (Math.random() - 0.5) * grainAmt;
        r += noise; g += noise; b += noise;
      }

      // Vignette
      if (vigAmt > 0) {
        const dx = x - halfW;
        const distRatio = (dx * dx + dySq) / maxDistSq;
        const vigFactor = 1 - Math.pow(distRatio, 1.35) * vigAmt * 0.85;
        r *= vigFactor; g *= vigFactor; b *= vigFactor;
      }

      d[i] = clamp255(r);
      d[i + 1] = clamp255(g);
      d[i + 2] = clamp255(b);
    }
  }

  // Step 3: Convolution Sharpening
  if (adj.sharpen > 0) {
    applySharpenConvolution(d, w, h, adj.sharpen);
  }

  ctx.putImageData(imgData, 0, 0);
  layer.dirty = false;
  return out;
}
