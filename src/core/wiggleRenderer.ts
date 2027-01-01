import type { WiggleSettings } from '@/types/app';
import type { StereoSplitResult } from '@/types/stereo';

import { createFramedGifSource, getGifExportRenderPlan } from './exportFraming.ts';
import { releaseStereoSplit } from './resourceCleanup.ts';
import { prepareSmooth, smoothDimensions } from './exportEngine.ts';
import { SMOOTH_COUNT, smoothIndex, createWiggleFrameSequence } from './frameSequence.ts';
import {
  drawWiggleFrame,
  getFrameGeometry,
  getOrderedViews,
  MATTE_BACKGROUND,
} from './renderGeometry.ts';
import { getFrameInterval } from './wiggleParams.ts';

// The editor and homepage use the same crop, alignment and interpolation.
export function preparePreview(pair: StereoSplitResult, settings: WiggleSettings) {
  const framed = createFramedGifSource(pair, settings, 'medium', 'crop-overlap');
  const size = smoothDimensions(framed.leftView.width, framed.leftView.height);
  try {
    const task = prepareSmooth(framed, { ...settings, alignmentX: 0, alignmentY: 0 }, size);
    return { task, size };
  } finally {
    releaseStereoSplit(framed);
  }
}

export interface Composition {
  x: number; y: number; width: number; height: number;
  preset: string; zoom: number; frameX: number; frameY: number;
}

export class WiggleRenderer {
  private crop?: Composition;
  private animationFrameId = 0;
  private frameIndex = 0;
  private lastFrameChange = 0;
  private readonly context: CanvasRenderingContext2D;
  private stereoSplit: StereoSplitResult | null = null;
  private settings: WiggleSettings | null = null;

  private pending?: ReturnType<typeof prepareSmooth>;
  private images?: ImageData[];
  private buffer?: HTMLCanvasElement;
  private displayed = -1;

  constructor(private readonly canvas: HTMLCanvasElement,
    private readonly status: (value: 'ready' | 'preparing' | 'failed') => void = () => {}) {
    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('Canvas 2D context is unavailable.');
    }

    this.context = context;
  }

  setSize(width: number, height: number) {
    const pixelRatio = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(width * pixelRatio));
    this.canvas.height = Math.max(1, Math.round(height * pixelRatio));
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    this.drawCurrentFrame();
  }

  render(stereoSplit: StereoSplitResult, settings: WiggleSettings) {
    const previous = this.settings;
    const refresh = this.stereoSplit !== stereoSplit || previous?.smooth !== settings.smooth ||
      previous?.alignmentX !== settings.alignmentX || previous.alignmentY !== settings.alignmentY ||
      previous.swapEyes !== settings.swapEyes;
    this.stereoSplit = stereoSplit;
    const intermediateFramesChanged = this.settings?.intermediateFrames !== settings.intermediateFrames;
    this.settings = { ...settings };
    if (refresh) {
      this.releaseSmooth();
      if (settings.smooth) this.compute(stereoSplit, settings);
    }
    const count = settings.smooth ? SMOOTH_COUNT :
      createWiggleFrameSequence(settings.intermediateFrames !== false).length;
    if (refresh || intermediateFramesChanged) {
      this.frameIndex = 0;
      this.lastFrameChange = performance.now();
    } else {
      this.frameIndex %= count;
    }

    if (settings.isPlaying) {
      this.start();
    } else {
      this.stop();
      this.drawCurrentFrame();
    }
  }

  currentView() {
    return smoothIndex(this.frameIndex);
  }

  seek(index: number) {
    if (!this.images || !this.images[index]) return;
    this.stop();
    this.frameIndex = index;
    this.drawCurrentFrame();
  }

  private releaseSmooth() {
    this.pending?.cancel();
    this.pending = undefined;
    this.images = undefined;
    this.buffer = undefined;
    this.displayed = -1;
    this.status('ready');
  }

  private compute(pair: StereoSplitResult, settings: WiggleSettings) {
    this.status('preparing');
    try {
      const { task, size } = preparePreview(pair, settings);
      this.pending = task;
      task.promise.then(images => {
        if (task !== this.pending) return;
        this.images = images;
        this.buffer = document.createElement('canvas');
        this.buffer.width = size.width;
        this.buffer.height = size.height;
        this.lastFrameChange = performance.now();
        this.drawCurrentFrame();
        this.pending = undefined;
        this.status('ready');
      }).catch(() => {
        if (task === this.pending) this.status('failed');
      });
    } catch {
      this.status('failed');
    }
  }

  start() {
    if (this.animationFrameId !== 0) {
      return;
    }

    this.lastFrameChange = performance.now();
    this.animationFrameId = requestAnimationFrame(this.tick);
  }

  stop() {
    if (this.animationFrameId === 0) {
      return;
    }

    cancelAnimationFrame(this.animationFrameId);
    this.animationFrameId = 0;
  }

  destroy() {
    this.stop();
    this.releaseSmooth();
    this.stereoSplit = null;
    this.settings = null;
    this.clear();
  }

  private readonly tick = (timestamp: number) => {
    if (!this.stereoSplit || !this.settings) {
      this.stop();
      return;
    }

    if (this.settings.smooth) {
      const delay = (this.settings.smoothCycleMs ?? 800) / SMOOTH_COUNT;
      const elapsed = Math.floor((timestamp - this.lastFrameChange) / delay);
      if (elapsed > 0 && this.images) {
        this.frameIndex = (this.frameIndex + elapsed) % SMOOTH_COUNT;
        this.lastFrameChange += elapsed * delay;
        this.drawCurrentFrame();
      }
      this.animationFrameId = requestAnimationFrame(this.tick);
      return;
    }
    const sequence = createWiggleFrameSequence(this.settings.intermediateFrames !== false);
    const currentFrame = sequence[this.frameIndex % sequence.length] ?? sequence[0];

    if (!currentFrame) {
      return;
    }

    if (
      timestamp - this.lastFrameChange >=
      getFrameInterval(this.settings.speed) * currentFrame.delayMultiplier
    ) {
      this.frameIndex = (this.frameIndex + 1) % sequence.length;
      this.lastFrameChange = timestamp;
    }

    this.drawCurrentFrame();
    this.animationFrameId = requestAnimationFrame(this.tick);
  };

  setComposition(crop?: Composition) {
    this.crop = crop;
    this.drawCurrentFrame();
  }

  // Smooth frames already use the overlap. Draw classic/blended frames in
  // that same coordinate system without copying the stage matte or UI zoom.
  compositionPreview() {
    if (!this.stereoSplit || !this.settings) return;
    const pair = this.stereoSplit, settings = this.settings;
    const plan = getGifExportRenderPlan(pair, settings, 'medium', 'crop-overlap');
    const image = document.createElement('canvas');
    image.width = this.buffer?.width ?? plan.dimensions.width;
    image.height = this.buffer?.height ?? plan.dimensions.height;
    const ctx = image.getContext('2d')!;
    const images = this.images;
    if (settings.smooth && !images) return;
    const frames = createWiggleFrameSequence(settings.intermediateFrames !== false);
    const views = getOrderedViews(pair, settings);
    const count = images ? SMOOTH_COUNT : frames.length;
    const draw = (index: number) => {
      if (images) ctx.putImageData(images[smoothIndex(index)]!, 0, 0);
      else drawWiggleFrame(ctx, views, plan, frames[index]!);
    };
    draw(this.frameIndex);
    return {
      image, draw, count, initial: this.frameIndex, swapped: settings.swapEyes,
      interval: images ? (settings.smoothCycleMs ?? 800) / count : getFrameInterval(settings.speed),
    };
  }

  private drawCurrentFrame() {
    if (!this.stereoSplit || !this.settings) {
      this.clear();
      return;
    }

    const sequence = createWiggleFrameSequence(this.settings.intermediateFrames !== false);
    const frame = sequence[this.frameIndex % sequence.length] ?? sequence[0];

    if (!frame) {
      return;
    }

    const targetWidth = this.canvas.clientWidth;
    const targetHeight = this.canvas.clientHeight;
    if (!targetWidth || !targetHeight) return;
    const geometry = getFrameGeometry(
      this.stereoSplit,
      this.settings,
      targetWidth,
      targetHeight,
    );
    const views = getOrderedViews(this.stereoSplit, this.settings);

    this.clear();
    this.context.fillStyle = MATTE_BACKGROUND;
    this.context.fillRect(0, 0, targetWidth, targetHeight);
    this.context.imageSmoothingEnabled = true;
    this.context.imageSmoothingQuality = 'high';
    if (this.images && this.buffer) {
      const index = smoothIndex(this.frameIndex);
      if (index !== this.displayed) {
        this.buffer.getContext('2d')!.putImageData(this.images[index]!, 0, 0);
        this.displayed = index;
      }
    }
    if (this.crop) {
      const plan = getGifExportRenderPlan(this.stereoSplit, this.settings, 'medium', 'crop-overlap');
      const {width, height} = this.buffer ?? plan.dimensions;
      const w = width * this.crop.width, h = height * this.crop.height;
      const scale = Math.min(targetWidth / w, targetHeight / h);
      const ctx = this.context;
      ctx.save();
      ctx.translate((targetWidth - w * scale) / 2, (targetHeight - h * scale) / 2);
      ctx.scale(scale, scale);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      ctx.translate(-width * this.crop.x, -height * this.crop.y);
      if (this.buffer) ctx.drawImage(this.buffer, 0, 0);
      else drawWiggleFrame(ctx, views, plan, frame);
      ctx.restore();
    } else if (this.buffer) {
      const scale = Math.min(targetWidth / this.buffer.width, targetHeight / this.buffer.height);
      const w = this.buffer.width * scale, h = this.buffer.height * scale;
      this.context.drawImage(this.buffer, (targetWidth-w)/2, (targetHeight-h)/2, w, h);
    } else {
      drawWiggleFrame(this.context, views, geometry, frame);
    }
  }

  private clear() {
    this.context.clearRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
  }
}
