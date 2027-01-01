import { SMOOTH_COUNT } from './frameSequence.ts';
import type { Mp4ExportSize } from '@/types/app';
import type { AnimationFramePayload } from '@/types/export';

export const MP4_FRAME_RATE = 25;
export const MP4_FRAME_DURATION_MS = 1000 / MP4_FRAME_RATE;
export const MP4_BITRATE_FACTOR = 0.6;
export const MP4_BITRATE_LIMITS = {
  '1080': { min: 8_000_000, max: 20_000_000 },
  '2160': { min: 24_000_000, max: 80_000_000 },
  '2880': { min: 24_000_000, max: 100_000_000 },
  original: { min: 8_000_000, max: 100_000_000 },
  '1440': { min: 16_000_000, max: 50_000_000 },
} as const;

export const BAND_ROWS = 144;
export function streamMp4(width: number, height: number) {
  return Math.max(width, height) > 1440;
}

export function streamConfig(width: number, height: number, bitrate: number, framerate: number): VideoEncoderConfig {
  const blocks = Math.ceil(width/16) * Math.ceil(height/16);
  const level52 = blocks <= 36864 && blocks * framerate <= 2073600;
  return {
    codec: level52 ? 'avc1.640034' : 'avc1.64003c',
    width, height, framerate, bitrate, latencyMode: 'realtime', avc: {format:'avc'},
  };
}

// Non-integral classic/blend periods can straddle the 25 fps frame grid.
// Only repeat a GOP if the original timeline really repeats verbatim.
export function encodedPeriod({sourceFrameIndices: frames, loopCount}: Mp4Timeline) {
  const count = frames.length / loopCount;
  return Number.isInteger(count) && frames.every((v,i) => v === frames[i % count])
    ? count : frames.length;
}

export interface Mp4Timeline {
  sourceFrameIndices: number[];
  loopCount: number;
  logicalDurationMs: number;
  encodedDurationMs: number;
}

export function calculateMp4Bitrate(
  width: number,
  height: number,
  size: Mp4ExportSize,
  frameRate: number = MP4_FRAME_RATE,
): number {
  const limits = MP4_BITRATE_LIMITS[size];
  const target = Math.round(width * height * Math.max(frameRate, MP4_FRAME_RATE) * MP4_BITRATE_FACTOR);
  return Math.min(limits.max, Math.max(limits.min, target));
}

export function createMp4Timeline(
  frames: Pick<AnimationFramePayload, 'delay'>[],
): Mp4Timeline {
  if (!frames.length || frames.some((frame) => !Number.isFinite(frame.delay) || frame.delay <= 0)) {
    throw new Error('MP4 requires frames with positive durations.');
  }

  // Smooth loops already have one sample per motion step. A fixed 25 fps
  // resample would drop some steps at the lab's 800 ms cadence.
  if (frames.length === SMOOTH_COUNT) {
    const duration = Math.round(frames.reduce((total, frame) => total + frame.delay, 0));
    const loopCount = Math.max(1, Math.ceil(2000 / duration));
    const length = loopCount * SMOOTH_COUNT;
    return {
      sourceFrameIndices: Array.from({ length }, (_, i) => i % SMOOTH_COUNT),
      loopCount, logicalDurationMs: duration * loopCount, encodedDurationMs: duration * loopCount,
    };
  }

  const loopDurationMs = frames.reduce((total, frame) => total + frame.delay, 0);
  const loopCount = loopDurationMs > 4000
    ? 1
    : Math.max(1, Math.ceil(2000 / loopDurationMs));
  const logicalDurationMs = loopDurationMs * loopCount;
  const encodedFrameCount = Math.max(1, Math.round(logicalDurationMs / MP4_FRAME_DURATION_MS));
  const boundaries: number[] = [];
  let boundary = 0;
  for (const frame of frames) {
    boundary += frame.delay;
    boundaries.push(boundary);
  }

  const sourceFrameIndices = Array.from({ length: encodedFrameCount }, (_, index) => {
    const loopTimestamp = (index * MP4_FRAME_DURATION_MS) % loopDurationMs;
    const sourceIndex = boundaries.findIndex((value) => loopTimestamp < value);
    return sourceIndex === -1 ? frames.length - 1 : sourceIndex;
  });

  return {
    sourceFrameIndices,
    loopCount,
    logicalDurationMs,
    encodedDurationMs: encodedFrameCount * MP4_FRAME_DURATION_MS,
  };
}

export function estimateMp4FileBytes(bitrate: number, durationMs: number): number {
  return Math.max(4096, Math.ceil((bitrate * durationMs) / 8000 * 1.03));
}
