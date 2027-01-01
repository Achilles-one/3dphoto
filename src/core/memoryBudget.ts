import type { ExportSize, Mp4ExportSize } from '@/types/app';
import type { StereoSplitResult } from '@/types/stereo';

import { SMOOTH_COUNT, SMOOTH_STEPS, getWiggleFrameCount } from './frameSequence.ts';
import { createPreviewSizePlan, getExportDimensions } from './sizePolicy.ts';
import {
  calculateMp4Bitrate,
  createMp4Timeline,
  BAND_ROWS, streamMp4,
  estimateMp4FileBytes,
} from './mp4Policy.ts';

const MEBIBYTE = 1024 * 1024;
const RGBA_BYTES_PER_PIXEL = 4;

export type MemoryBudgetKind = 'standard' | 'conservative';

export interface MemoryBudgetSignals {
  deviceMemoryGb?: number;
  hardwareConcurrency?: number;
  coarsePointer?: boolean;
}

export interface MemoryBudgetProfile {
  kind: MemoryBudgetKind;
  maxWorkingMemoryBytes: number;
  maxFileBytes: number;
  maxDecodedPixels: number;
  maxMpoFileBytes: number;
  maxMpoDecodedPixels: number;
}

export interface MemoryPlan {
  estimatedPeakBytes: number;
  limitBytes: number;
  allowed: boolean;
}

export interface DecodedImageMemoryPlan extends MemoryPlan {
  decodedPixels: number;
  pixelLimit: number;
}

export interface GifSourceMetrics {
  viewWidth: number;
  viewHeight: number;
  residentPixels: number;
  decodePixels: number;
}

export interface GifExportMemoryPlan extends MemoryPlan {
  size: ExportSize;
  dimensions: { width: number; height: number };
  sourceDecodeBytes: number;
  mainThreadBytes: number;
  workerBytes: number;
  outputBytes: number;
}

export type GifExportMemoryPlans = Record<ExportSize, GifExportMemoryPlan>;

export interface Mp4ExportMemoryPlan extends MemoryPlan {
  size: Mp4ExportSize;
  dimensions: { width: number; height: number };
  bitrate: number;
  durationMs: number;
  outputBytes: number;
}

export type Mp4ExportMemoryPlans = Record<Mp4ExportSize, Mp4ExportMemoryPlan>;

export interface SbsExportMemoryPlan extends MemoryPlan {
  dimensions: { width: number; height: number } | null;
  sourceBytes: number;
  outputCanvasBytes: number;
  encoderBytes: number;
  outputBytes: number;
}

export class MemoryBudgetExceededError extends Error {
  constructor(message = 'This export exceeds the device memory budget.') {
    super(message);
    this.name = 'MemoryBudgetExceededError';
  }
}

export const STANDARD_MEMORY_BUDGET: MemoryBudgetProfile = Object.freeze({
  kind: 'standard',
  maxWorkingMemoryBytes: 192 * MEBIBYTE,
  maxFileBytes: 64 * MEBIBYTE,
  maxDecodedPixels: 40_000_000,
  maxMpoFileBytes: 32 * MEBIBYTE,
  maxMpoDecodedPixels: 16_000_000,
});

export const CONSERVATIVE_MEMORY_BUDGET: MemoryBudgetProfile = Object.freeze({
  kind: 'conservative',
  maxWorkingMemoryBytes: 96 * MEBIBYTE,
  maxFileBytes: 32 * MEBIBYTE,
  maxDecodedPixels: 16_000_000,
  maxMpoFileBytes: 16 * MEBIBYTE,
  maxMpoDecodedPixels: 8_000_000,
});

export function getMemoryBudgetProfile(
  signals: MemoryBudgetSignals,
): MemoryBudgetProfile {
  // A coarse pointer only identifies touch input. It does not identify a
  // low-memory device, and iOS does not expose deviceMemory at all. Treating
  // every phone as constrained rejects the required MPO and Weeview baselines
  // before preview downsampling can happen.
  const isConstrainedDevice =
    typeof signals.deviceMemoryGb === 'number' && signals.deviceMemoryGb <= 2;

  return isConstrainedDevice
    ? CONSERVATIVE_MEMORY_BUDGET
    : STANDARD_MEMORY_BUDGET;
}

export function getRuntimeMemoryBudget(): MemoryBudgetProfile {
  if (typeof navigator === 'undefined') {
    return STANDARD_MEMORY_BUDGET;
  }

  const runtimeNavigator = navigator as Navigator & { deviceMemory?: number };
  const coarsePointer =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;

  return getMemoryBudgetProfile({
    deviceMemoryGb: runtimeNavigator.deviceMemory,
    hardwareConcurrency: runtimeNavigator.hardwareConcurrency,
    coarsePointer,
  });
}

export function createFileReadMemoryPlan(
  fileBytes: number,
  profile: MemoryBudgetProfile,
  format: 'raster' | 'mpo' = 'raster',
): MemoryPlan {
  const limitBytes = format === 'mpo'
    ? profile.maxMpoFileBytes
    : profile.maxFileBytes;

  return {
    estimatedPeakBytes: fileBytes,
    limitBytes,
    allowed: Number.isFinite(fileBytes) && fileBytes >= 0 && fileBytes <= limitBytes,
  };
}

export function createRasterDecodeMemoryPlan(
  fileBytes: number,
  width: number,
  height: number,
  profile: MemoryBudgetProfile,
): DecodedImageMemoryPlan {
  const decodedPixels = width * height;
  const previewPlan = createPreviewSizePlan(width, height);
  const previewPixels = previewPlan.width * previewPlan.height;
  const estimatedPeakBytes =
    fileBytes +
    decodedPixels * RGBA_BYTES_PER_PIXEL +
    previewPixels * 10;

  return createDecodedPlan(estimatedPeakBytes, decodedPixels, profile);
}

export function createMpoDecodeMemoryPlan(
  fileBytes: number,
  leftWidth: number,
  leftHeight: number,
  rightWidth: number,
  rightHeight: number,
  profile: MemoryBudgetProfile,
): DecodedImageMemoryPlan {
  const decodedPixels =
    leftWidth * leftHeight + rightWidth * rightHeight;
  const estimatedPeakBytes = fileBytes * 3 + decodedPixels * 12;

  return createDecodedPlan(
    estimatedPeakBytes,
    decodedPixels,
    profile,
    profile.maxMpoDecodedPixels,
  );
}

function createDecodedPlan(
  estimatedPeakBytes: number,
  decodedPixels: number,
  profile: MemoryBudgetProfile,
  pixelLimit = profile.maxDecodedPixels,
): DecodedImageMemoryPlan {
  return {
    estimatedPeakBytes,
    limitBytes: profile.maxWorkingMemoryBytes,
    decodedPixels,
    pixelLimit,
    allowed:
      Number.isFinite(decodedPixels) &&
      decodedPixels >= 0 &&
      decodedPixels <= pixelLimit &&
      estimatedPeakBytes <= profile.maxWorkingMemoryBytes,
  };
}

// 13 unique images, two float RGBA splat buffers, bidirectional x/y fields
// and the lower-resolution analysis workspace. Preview stays resident.
function interpolationBytes(pixels: number) {
  return (SMOOTH_STEPS + 1 + 8 + 4) * pixels * 4 + 24 * MEBIBYTE;
}
const previewBytes = (SMOOTH_STEPS + 2) * 640 * 640 * 4;

export function createGifExportMemoryPlan(
  source: GifSourceMetrics,
  size: ExportSize,
  profile: MemoryBudgetProfile,
  outputDimensions?: { width: number; height: number },
  smooth = false,
): GifExportMemoryPlan {
  const dimensions = outputDimensions ?? getExportDimensions(
    { width: source.viewWidth, height: source.viewHeight },
    size,
  );
  const outputPixels = dimensions.width * dimensions.height;
  const residentBytes = source.residentPixels * RGBA_BYTES_PER_PIXEL;
  const exportViewsBytes = outputPixels * RGBA_BYTES_PER_PIXEL * 2;
  const sourceDecodeBytes = source.decodePixels * RGBA_BYTES_PER_PIXEL;
  const frameBytes = outputPixels * RGBA_BYTES_PER_PIXEL;
  const outputBytes = estimateGifOutputCopiesBytes(outputPixels, smooth);
  const workerBytes =
    frameBytes * (smooth ? SMOOTH_STEPS + 1 : getWiggleFrameCount()) +
    outputPixels +
    16 * MEBIBYTE +
    outputBytes;
  const mainThreadBytes =
    residentBytes +
    exportViewsBytes +
    (smooth ? interpolationBytes(outputPixels) : frameBytes * (getWiggleFrameCount() + 1));
  const decodePeakBytes =
    residentBytes +
    sourceDecodeBytes +
    exportViewsBytes;
  const workerPeakBytes = residentBytes + exportViewsBytes + workerBytes;
  const estimatedPeakBytes = Math.max(
    decodePeakBytes,
    mainThreadBytes,
    workerPeakBytes,
  ) + (smooth ? previewBytes : 0);

  return {
    size,
    dimensions,
    sourceDecodeBytes,
    mainThreadBytes,
    workerBytes,
    outputBytes,
    estimatedPeakBytes,
    limitBytes: profile.maxWorkingMemoryBytes,
    allowed: estimatedPeakBytes <= profile.maxWorkingMemoryBytes,
  };
}

export function createGifExportMemoryPlans(
  source: GifSourceMetrics,
  profile: MemoryBudgetProfile,
  outputDimensions?: Partial<Record<ExportSize, { width: number; height: number }>>,
  smooth = false,
): GifExportMemoryPlans {
  return {
    small: createGifExportMemoryPlan(source, 'small', profile, outputDimensions?.small, smooth),
    medium: createGifExportMemoryPlan(source, 'medium', profile, outputDimensions?.medium, smooth),
    original: createGifExportMemoryPlan(source, 'original', profile, outputDimensions?.original, smooth),
    large: createGifExportMemoryPlan(source, 'large', profile, outputDimensions?.large, smooth),
  };
}

export function getRecommendedGifSize(
  plans: GifExportMemoryPlans,
  requestedSize: ExportSize,
): ExportSize | null {
  const orderedSizes: ExportSize[] = ['small', 'medium', 'large', 'original'];
  const requestedIndex = orderedSizes.indexOf(requestedSize);

  for (let index = requestedIndex; index >= 0; index -= 1) {
    const size = orderedSizes[index];
    if (!size) {
      continue;
    }

    if (plans[size].allowed) {
      return size;
    }
  }

  return null;
}

export function createMp4ExportMemoryPlans(
  source: GifSourceMetrics,
  profile: MemoryBudgetProfile,
  frameCount: number,
  frameDelay: number,
  outputDimensions: Record<Mp4ExportSize, { width: number; height: number }>,
): Mp4ExportMemoryPlans {
  const createPlan = (size: Mp4ExportSize): Mp4ExportMemoryPlan => {
    const dimensions = outputDimensions[size];
    const outputPixels = dimensions.width * dimensions.height;
    const frameBytes = outputPixels * RGBA_BYTES_PER_PIXEL;
    const bitrate = calculateMp4Bitrate(dimensions.width, dimensions.height, size, 1000 / frameDelay);
    const timeline = createMp4Timeline(
      Array.from({ length: frameCount }, () => ({ delay: frameDelay })),
    );
    const outputBytes = estimateMp4FileBytes(bitrate, timeline.encodedDurationMs);
    const residentBytes = source.residentPixels * RGBA_BYTES_PER_PIXEL;
    const decodeBytes = source.decodePixels * RGBA_BYTES_PER_PIXEL;
    const exportViewsBytes = frameBytes * 2;
    const smooth = frameCount === SMOOTH_COUNT;
    const uniqueFramesBytes = frameBytes * (smooth ? SMOOTH_STEPS + 1 : frameCount);
    // Original decoders close before animation frames are allocated.
    const mainThreadPeakBytes = residentBytes + exportViewsBytes + Math.max(decodeBytes, uniqueFramesBytes + frameBytes);
    const workerPeakBytes =
      residentBytes +
      exportViewsBytes +
      uniqueFramesBytes +
      frameBytes * 2 +
      32 * MEBIBYTE +
      outputBytes * 2;
    const bufferedPeak = Math.max(mainThreadPeakBytes, workerPeakBytes,
      smooth ? residentBytes + exportViewsBytes + interpolationBytes(outputPixels) : 0,
    ) + (smooth ? previewBytes : 0);
    // At high resolution only two eye buffers cross the worker boundary.
    // Budget a band of vectors and accumulators plus encoder and mux buffers.
    const pad = Math.ceil(2 * Math.max(dimensions.width,dimensions.height) / 640) + 6;
    const band = dimensions.width * Math.min(dimensions.height, BAND_ROWS + 2*pad) * 52;
    const streamedPeak = residentBytes + (smooth ? previewBytes : 0) + Math.max(
      decodeBytes + exportViewsBytes,
      frameBytes * 5,
      frameBytes * 7 + (smooth ? band + 32*MEBIBYTE : 0) + 32*MEBIBYTE + outputBytes * 3,
    );
    const estimatedPeakBytes = streamMp4(dimensions.width, dimensions.height) ? streamedPeak : bufferedPeak;

    return {
      size,
      dimensions,
      bitrate,
      durationMs: timeline.encodedDurationMs,
      outputBytes,
      estimatedPeakBytes,
      limitBytes: profile.maxWorkingMemoryBytes,
      allowed:
        estimatedPeakBytes <= profile.maxWorkingMemoryBytes &&
        outputBytes <= profile.maxFileBytes,
    };
  };

  return {
    '1080': createPlan('1080'),
    '1440': createPlan('1440'),
    '2160': createPlan('2160'),
    '2880': createPlan('2880'),
    original: createPlan('original'),
  };
}

export function estimateGifEncodingMemoryBytes(
  stereoSplit: StereoSplitResult,
  size: ExportSize,
  smooth = false,
): number {
  const dimensions = getExportDimensions(stereoSplit.leftView, size);
  const outputPixels = dimensions.width * dimensions.height;
  const sourcePixels =
    stereoSplit.leftView.width * stereoSplit.leftView.height +
    stereoSplit.rightView.width * stereoSplit.rightView.height;

  const frameBytes = outputPixels * RGBA_BYTES_PER_PIXEL;
  const preparePeakBytes =
    sourcePixels * RGBA_BYTES_PER_PIXEL +
    (smooth ? interpolationBytes(outputPixels) : frameBytes * (getWiggleFrameCount() + 1));
  const workerPeakBytes =
    sourcePixels * RGBA_BYTES_PER_PIXEL +
    frameBytes * (smooth ? SMOOTH_STEPS + 1 : getWiggleFrameCount()) +
    outputPixels +
    16 * MEBIBYTE +
    estimateGifOutputCopiesBytes(outputPixels, smooth);

  return Math.max(preparePeakBytes, workerPeakBytes);
}

function estimateGifOutputCopiesBytes(outputPixels: number, smooth: boolean): number {
  const encodedUpperBound =
    outputPixels * (smooth ? SMOOTH_COUNT : getWiggleFrameCount()) * 2 + 4 * 1024;
  return Math.ceil(encodedUpperBound * 3.125);
}

export function createSbsExportMemoryPlan(
  stereoSplit: StereoSplitResult,
  profile: MemoryBudgetProfile,
  cropped?: {width: number; height: number},
): SbsExportMemoryPlan {
  const { leftView, rightView } = stereoSplit;
  if (
    leftView.width !== rightView.width ||
    leftView.height !== rightView.height
  ) {
    return {
      dimensions: null,
      sourceBytes: 0,
      outputCanvasBytes: 0,
      encoderBytes: 0,
      outputBytes: 0,
      estimatedPeakBytes: 0,
      limitBytes: profile.maxWorkingMemoryBytes,
      allowed: false,
    };
  }

  const dimensions = cropped ?? {
    width: leftView.width + rightView.width,
    height: leftView.height,
  };
  const estimatedPeakBytes = estimateSbsEncodingMemoryBytes(stereoSplit, dimensions);
  const outputPixels = dimensions.width * dimensions.height;
  const sourcePixels =
    leftView.width * leftView.height +
    rightView.width * rightView.height;
  const sourceBytes = sourcePixels * RGBA_BYTES_PER_PIXEL;
  const outputCanvasBytes = outputPixels * RGBA_BYTES_PER_PIXEL;
  const encoderBytes = outputPixels * RGBA_BYTES_PER_PIXEL;
  const outputBytes = outputPixels * RGBA_BYTES_PER_PIXEL;

  return {
    dimensions,
    sourceBytes,
    outputCanvasBytes,
    encoderBytes,
    outputBytes,
    estimatedPeakBytes,
    limitBytes: profile.maxWorkingMemoryBytes,
    allowed: estimatedPeakBytes <= profile.maxWorkingMemoryBytes,
  };
}

export function estimateSbsEncodingMemoryBytes(
  stereoSplit: StereoSplitResult,
  output?: {width: number; height: number},
): number {
  const sourcePixels =
    stereoSplit.leftView.width * stereoSplit.leftView.height +
    stereoSplit.rightView.width * stereoSplit.rightView.height;
  const outputPixels = output ? output.width * output.height :
    (stereoSplit.leftView.width + stereoSplit.rightView.width) *
    stereoSplit.leftView.height;

  // The two decoded MPO views stay resident while one SBS canvas is encoded.
  // Model those three RGBA surfaces; the encoded PNG blob is compressed and is
  // not another full-size RGBA surface.
  return (sourcePixels + outputPixels * 2) * RGBA_BYTES_PER_PIXEL;
}
