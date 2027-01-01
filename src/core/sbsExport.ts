import type { WiggleSettings } from '@/types/app';
import type { StereoSplitResult } from '@/types/stereo';

import {
  ExportCanceledError,
  type GifExportProgress,
  type GifExportTask,
} from './exportEngine.ts';
import {
  estimateSbsEncodingMemoryBytes,
  MemoryBudgetExceededError,
  STANDARD_MEMORY_BUDGET,
} from './memoryBudget.ts';
import { getOrderedViews } from './renderGeometry.ts';
import { getSbsCropPlan } from './exportFraming.ts';

export class SbsDimensionsMismatchError extends Error {
  constructor() {
    super('SBS export requires matching view dimensions.');
    this.name = 'SbsDimensionsMismatchError';
  }
}

export function getSbsOutputDimensions(stereoSplit: StereoSplitResult, settings?: WiggleSettings) {
  const { leftView, rightView } = stereoSplit;
  if (leftView.width !== rightView.width || leftView.height !== rightView.height) {
    return null;
  }

  if (settings?.exportCrop) {
    const {width,height} = getSbsCropPlan(stereoSplit, settings).dimensions;
    return {width: width*2, height};
  }
  return {
    width: leftView.width + rightView.width,
    height: leftView.height,
  };
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('SBS PNG encoding failed.'));
        return;
      }

      resolve(blob);
    }, 'image/png');
  });
}

export function exportSbs(
  stereoSplit: StereoSplitResult,
  settings: WiggleSettings,
  onProgress?: (progress: GifExportProgress) => void,
  maxMemoryBytes = STANDARD_MEMORY_BUDGET.maxWorkingMemoryBytes,
): GifExportTask {
  const [firstView, secondView] = getOrderedViews(stereoSplit, settings);

  const output = getSbsOutputDimensions(stereoSplit, settings);
  if (!output) {
    return {
      promise: Promise.reject(new SbsDimensionsMismatchError()),
      cancel: () => undefined,
    };
  }

  if (estimateSbsEncodingMemoryBytes(stereoSplit, output) > maxMemoryBytes) {
    return {
      promise: Promise.reject(new MemoryBudgetExceededError()),
      cancel: () => undefined,
    };
  }

  let canceled = false;
  const promise = (async () => {
    const canvas = document.createElement('canvas');

    try {
      onProgress?.({ stage: 'preparing', progress: 0 });
      const context = canvas.getContext('2d');

      if (!context) {
        throw new Error('Canvas 2D context is unavailable.');
      }

      canvas.width = output.width;
      canvas.height = output.height;
      if (settings.exportCrop) {
        const plan = getSbsCropPlan(stereoSplit, settings);
        const {width,height} = plan.dimensions;
        context.imageSmoothingQuality = 'high';
        for (const [i,view] of [firstView,secondView].entries()) {
          const rect = i === 0 ? plan.first : plan.second;
          // Explicit source rectangles prevent either eye crossing the seam.
          const sx = view.width / rect.width, sy = view.height / rect.height;
          context.drawImage(view.canvas, -rect.x*sx, -rect.y*sy, width*sx, height*sy,
            i*width, 0, width, height);
        }
      } else {
        context.imageSmoothingEnabled = false;
        context.drawImage(firstView.canvas, 0, 0, firstView.width, firstView.height);
        context.drawImage(secondView.canvas, firstView.width, 0, secondView.width, secondView.height);
      }
      onProgress?.({ stage: 'encoding', progress: 0.7 });
      const blob = await canvasToBlob(canvas);

      if (canceled) {
        throw new ExportCanceledError();
      }

      onProgress?.({ stage: 'ready', progress: 1 });
      return blob;
    } finally {
      canvas.width = 1;
      canvas.height = 1;
    }
  })();

  return {
    promise,
    cancel: () => {
      canceled = true;
    },
  };
}
