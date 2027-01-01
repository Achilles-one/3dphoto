import type {
  ExportFraming,
  ExportSize,
  Mp4ExportSize,
  WiggleSettings,
} from '@/types/app';
import type { StereoSplitResult, StereoView } from '@/types/stereo';

import { getRuntimeMemoryBudget } from './memoryBudget.ts';
import { getExportDimensions, getMp4ExportDimensions } from './sizePolicy.ts';
import { getFrameGeometry, getOrderedViews, type DrawRect } from './renderGeometry.ts';

export interface GifExportRenderPlan {
  dimensions: { width: number; height: number };
  first: DrawRect;
  second: DrawRect;
}

interface SourceFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

function getOverlapFrame(
  first: DrawRect,
  second: DrawRect,
  baseWidth: number,
  baseHeight: number,
): SourceFrame {
  const left = Math.ceil(Math.max(0, first.x, second.x));
  const top = Math.ceil(Math.max(0, first.y, second.y));
  const right = Math.floor(Math.min(baseWidth, first.x + first.width, second.x + second.width));
  const bottom = Math.floor(Math.min(baseHeight, first.y + first.height, second.y + second.height));

  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

function scaleRect(rect: DrawRect, frame: SourceFrame, scaleX: number, scaleY: number): DrawRect {
  return {
    x: (rect.x - frame.x) * scaleX,
    y: (rect.y - frame.y) * scaleY,
    width: rect.width * scaleX,
    height: rect.height * scaleY,
    scale: rect.scale * Math.min(scaleX, scaleY),
  };
}

export function compositionBounds(pair: StereoSplitResult, settings: WiggleSettings) {
  const [{width,height}] = getOrderedViews(pair, settings);
  const {first,second} = getFrameGeometry(pair,settings,width,height);
  return getOverlapFrame(first,second,width,height);
}

// Preserve the selected subject in left-eye coordinates when alignment changes.
// Only shrink if the previous rectangle no longer fits inside the overlap.
export function fitComposition(saved: SourceFrame, bounds: SourceFrame, aspect: number) {
  const width = Math.min(saved.width, bounds.width, bounds.height * aspect);
  const height = width / aspect;
  const x = saved.x + (saved.width-width)/2 - bounds.x;
  const y = saved.y + (saved.height-height)/2 - bounds.y;
  return {
    x: Math.max(0, Math.min(x, bounds.width-width)) / bounds.width,
    y: Math.max(0, Math.min(y, bounds.height-height)) / bounds.height,
    width: width / bounds.width, height: height / bounds.height,
  };
}

/**
 * Produces one stable rendering plan for every A/B/M frame. The overlap frame
 * is rounded inward so neither eye can expose a one-pixel matte sliver.
 */
function getAnimatedExportRenderPlan(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  framing: ExportFraming,
  getDimensions: (frame: SourceFrame) => { width: number; height: number },
): GifExportRenderPlan {
  const [firstView] = getOrderedViews(stereoSplit, settings);
  const baseWidth = firstView.width;
  const baseHeight = firstView.height;
  const baseGeometry = getFrameGeometry(
    stereoSplit,
    settings,
    baseWidth,
    baseHeight,
  );
  const crop = settings.exportCrop;
  let frame = crop || framing === 'crop-overlap'
    ? getOverlapFrame(baseGeometry.first, baseGeometry.second, baseWidth, baseHeight)
    : { x: 0, y: 0, width: baseWidth, height: baseHeight };
  if (crop) {
    // Work in source pixels before applying GIF edge limits or video even sizing.
    const width = Math.min(crop.width * frame.width, crop.height * frame.height * crop.aspect);
    const height = width / crop.aspect;
    frame = {
      x: frame.x + (crop.x + crop.width/2)*frame.width - width/2,
      y: frame.y + (crop.y + crop.height/2)*frame.height - height/2,
      width, height,
    };
  }
  const dimensions = getDimensions(frame);
  const scaleX = dimensions.width / frame.width;
  const scaleY = dimensions.height / frame.height;

  return {
    dimensions,
    first: scaleRect(baseGeometry.first, frame, scaleX, scaleY),
    second: scaleRect(baseGeometry.second, frame, scaleX, scaleY),
  };
}

export function getSbsCropPlan(pair: StereoSplitResult, settings: WiggleSettings) {
  return getAnimatedExportRenderPlan(pair, settings, 'crop-overlap', frame => ({
    width: Math.max(1, Math.round(frame.width)),
    height: Math.max(1, Math.round(frame.height)),
  }));
}

export function getGifExportRenderPlan(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  exportSize: ExportSize,
  framing: ExportFraming,
): GifExportRenderPlan {
  return getAnimatedExportRenderPlan(
    stereoSplit,
    settings,
    framing,
    (frame) => {
      const compact = settings.smooth && exportSize === 'small' &&
        getRuntimeMemoryBudget().kind === 'conservative';
      return getExportDimensions(frame, exportSize, compact ? 480 : undefined);
    },
  );
}

export function getMp4ExportRenderPlan(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  exportSize: Mp4ExportSize,
  framing: ExportFraming,
): GifExportRenderPlan {
  return getAnimatedExportRenderPlan(
    stereoSplit,
    settings,
    framing,
    (frame) => getMp4ExportDimensions(frame, exportSize),
  );
}

export function getFramedGifOutputDimensions(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  exportSize: ExportSize,
  framing: ExportFraming,
) {
  return getGifExportRenderPlan(stereoSplit, settings, exportSize, framing)
    .dimensions;
}

export function getFramedMp4OutputDimensions(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  exportSize: Mp4ExportSize,
  framing: ExportFraming,
) {
  return getMp4ExportRenderPlan(stereoSplit, settings, exportSize, framing)
    .dimensions;
}

function drawFramedView(
  view: StereoView,
  geometry: DrawRect,
  dimensions: { width: number; height: number },
): StereoView {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Canvas 2D context is unavailable.');
  }

  canvas.width = dimensions.width;
  canvas.height = dimensions.height;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(view.canvas, geometry.x, geometry.y, geometry.width, geometry.height);

  return {
    width: dimensions.width,
    height: dimensions.height,
    dataUrl: '',
    canvas,
  };
}

/** Builds final-size GIF-only source canvases with alignment already applied. */
export function createFramedGifSource(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  exportSize: ExportSize,
  framing: ExportFraming,
): StereoSplitResult {
  const plan = getGifExportRenderPlan(stereoSplit, settings, exportSize, framing);
  const [firstView] = getOrderedViews(stereoSplit, settings);
  const firstOutput = drawFramedView(firstView, plan.first, plan.dimensions);
  const secondView = firstView === stereoSplit.leftView
    ? stereoSplit.rightView
    : stereoSplit.leftView;
  const secondOutput = drawFramedView(secondView, plan.second, plan.dimensions);

  return firstView === stereoSplit.leftView
    ? { layout: stereoSplit.layout, leftView: firstOutput, rightView: secondOutput }
    : { layout: stereoSplit.layout, leftView: secondOutput, rightView: firstOutput };
}

export function createFramedMp4Source(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  exportSize: Mp4ExportSize,
  framing: ExportFraming,
): StereoSplitResult {
  const plan = getMp4ExportRenderPlan(stereoSplit, settings, exportSize, framing);
  const [firstView] = getOrderedViews(stereoSplit, settings);
  const firstOutput = drawFramedView(firstView, plan.first, plan.dimensions);
  const secondView = firstView === stereoSplit.leftView
    ? stereoSplit.rightView
    : stereoSplit.leftView;
  const secondOutput = drawFramedView(secondView, plan.second, plan.dimensions);

  return firstView === stereoSplit.leftView
    ? { layout: stereoSplit.layout, leftView: firstOutput, rightView: secondOutput }
    : { layout: stereoSplit.layout, leftView: secondOutput, rightView: firstOutput };
}
