import { Quality, canEncodeVideo } from 'mediabunny';

import type { GifExportProgress, GifExportTask } from './exportEngine.ts';
import {
  createAnimationFrames,
  exportSmooth,
  ExportCanceledError,
} from './exportEngine.ts';
import type { Mp4ExportSize, WiggleSettings } from '@/types/app';
import type {
  AnimationFramePayload,
  Mp4WorkerRequest,
  Mp4WorkerResponse,
} from '@/types/export';
import type { StereoSplitResult } from '@/types/stereo';
import { SMOOTH_COUNT } from './frameSequence.ts';
import { calculateMp4Bitrate, streamConfig, streamMp4 } from './mp4Policy.ts';

export {
  calculateMp4Bitrate,
  createMp4Timeline,
  estimateMp4FileBytes,
  MP4_BITRATE_FACTOR,
  MP4_BITRATE_LIMITS,
  MP4_FRAME_DURATION_MS,
  MP4_FRAME_RATE,
} from './mp4Policy.ts';

export async function canEncodeMp4(
  width: number,
  height: number,
  size: Mp4ExportSize,
  frameRate?: number,
): Promise<boolean> {
  if (
    typeof Worker === 'undefined' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof VideoEncoder === 'undefined'
  ) {
    return false;
  }

  try {
    if (streamMp4(width,height)) {
      const config = streamConfig(width,height,calculateMp4Bitrate(width,height,size,frameRate),frameRate ?? 25);
      if (!(await VideoEncoder.isConfigSupported(config)).supported) return false;
      // A supported configuration may still fail to initialize on the device.
      let encoded = false;
      const encoder = new VideoEncoder({output: c => { encoded = c.type==='key'; },error: () => { encoded=false; }});
      const canvas = new OffscreenCanvas(width,height);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        encoder.configure(config);
        canvas.getContext('2d',{willReadFrequently:true,alpha:false})!.fillRect(0,0,width,height);
        const frame = new VideoFrame(canvas,{timestamp:0,duration:Math.round(1e6/config.framerate!)});
        try { encoder.encode(frame,{keyFrame:true}); } finally { frame.close(); }
        await Promise.race([encoder.flush(),new Promise<void>(resolve=>{timer=setTimeout(resolve,5000);})]);
        return encoded;
      } finally {
        clearTimeout(timer);
        if (encoder.state!=='closed') encoder.close();
        canvas.width=1;
      }
    }
    return await canEncodeVideo('avc', {
      width,
      height,
      quality: new Quality({
        bitrate: calculateMp4Bitrate(width, height, size, frameRate),
        bitrateMode: 'variable',
      }),
      latencyMode: 'quality',
    });
  } catch {
    return false;
  }
}

function encodeMp4InWorker(
  frames: AnimationFramePayload[],
  bitrate: number,
  onProgress?: (progress: GifExportProgress) => void,
  live = false,
  cover?: Blob,
  stream?: Mp4WorkerRequest['stream'],
): GifExportTask {
  let worker: Worker | null = new Worker(new URL('../workers/mp4Worker.ts', import.meta.url), {
    type: 'module',
  });
  let settled = false;
  let rejectTask: ((reason?: unknown) => void) | null = null;

  const promise = new Promise<Blob>((resolve, reject) => {
    rejectTask = reject;
    const activeWorker = worker;
    if (!activeWorker) {
      reject(new Error('MP4 worker could not be created.'));
      return;
    }

    const finish = () => {
      activeWorker.terminate();
      worker = null;
      settled = true;
    };

    activeWorker.onmessage = (event: MessageEvent<Mp4WorkerResponse>) => {
      if (event.data.type === 'progress') {
        onProgress?.({
          stage: 'encoding',
          progress: event.data.completed / event.data.total,
        });
        return;
      }

      finish();
      if (event.data.type === 'canceled') {
        reject(new ExportCanceledError());
        return;
      }
      if (event.data.type === 'failure') {
        reject(new Error(event.data.message));
        return;
      }

      onProgress?.({ stage: 'ready', progress: 1 });
      resolve(new Blob([event.data.buffer], { type: live ? 'image/jpeg' : 'video/mp4' }));
    };

    activeWorker.onerror = (event) => {
      finish();
      reject(new Error(event.message || 'MP4 worker failed.'));
    };

    const request: Mp4WorkerRequest = { type: 'encode', frames, bitrate, live, cover, stream };
    activeWorker.postMessage(
      request,
      [...new Set(frames.map((frame) => frame.data.buffer as ArrayBuffer))],
    );
  });

  return {
    promise,
    cancel: () => {
      if (!settled && worker) {
        worker.terminate();
        worker = null;
        settled = true;
        rejectTask?.(new ExportCanceledError());
      }
    },
  };
}

export function exportMp4(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  size: Mp4ExportSize,
  onProgress?: (progress: GifExportProgress) => void,
  live = false,
  maxBytes = 64 * 1024 * 1024,
  cover?: Blob,
): GifExportTask {
  try {
    const dimensions = {
      width: stereoSplit.leftView.width,
      height: stereoSplit.leftView.height,
    };

    const bitrate = calculateMp4Bitrate(dimensions.width, dimensions.height, size,
      settings.smooth ? SMOOTH_COUNT * 1000 / (settings.smoothCycleMs ?? 800) : undefined);
    if (streamMp4(dimensions.width,dimensions.height)) {
      const eyes = createAnimationFrames(stereoSplit,{...settings, intermediateFrames:false},dimensions,onProgress);
      return encodeMp4InWorker(eyes,bitrate,onProgress,live,cover,{
        smooth: !!settings.smooth, blend: settings.intermediateFrames !== false,
        cycleMs: settings.smoothCycleMs ?? 800, maxBytes,
      });
    }
    if (settings.smooth) {
      return exportSmooth(stereoSplit, settings, dimensions, false,
        frames => encodeMp4InWorker(frames, bitrate, onProgress, live, cover), onProgress);
    }
    const frames = createAnimationFrames(stereoSplit, settings, dimensions, onProgress);
    return encodeMp4InWorker(frames, bitrate, onProgress, live, cover);
  } catch (error) {
    return {
      promise: Promise.reject(error),
      cancel: () => undefined,
    };
  }
}
