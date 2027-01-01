import type { StereoSplitResult, StereoView } from '@/types/stereo';
import type { GifExportRenderPlan } from './exportFraming';
import { getStereoSourceRects } from './exportSource';
import { closeDecodedImage, decodeImageFile } from './imageLoader';

export interface PairOriginals {
  files: [File, File];
  width: number;
  height: number;
  decodePixels: number;
  correction?: {a: number; b: number; scale: number};
}

export type EyeChoice = 'left' | 'right' | 'both';
export type StillFormat = 'jpg' | 'png';

// Decode only the requested eye, draw directly into the final canvas, and
// release the decoder before encoding or moving on to the next eye.
export async function renderEye(
  pair: StereoSplitResult, packed: File | null, originals: PairOriginals | undefined,
  plan: GifExportRenderPlan, swapped: boolean, first: boolean,
): Promise<StereoView> {
  const left = first !== swapped;
  const input = originals ? originals.files[left ? 0 : 1] : packed;
  const decoded = input ? await decodeImageFile(input) : null;
  const { width, height } = plan.dimensions;
  const rect = first ? plan.first : plan.second;
  const canvas = document.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No canvas for eye export');
    ctx.imageSmoothingQuality = 'high';
    if (decoded && originals) {
      // Match makePairView's centered fill and the original similarity transform.
      const {width:w, height:h, correction} = originals;
      const fit = Math.max(w / decoded.width, h / decoded.height);
      ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
      ctx.scale(rect.width / w, rect.height / h);
      if (correction) {
        const {scale,a,b} = correction;
        ctx.scale(scale,scale);
        if (!left) ctx.transform(a,b,-b,a,0,0);
      }
      const dw = decoded.width * fit, dh = decoded.height * fit;
      ctx.drawImage(decoded.source,-dw/2,-dh/2,dw,dh);
    } else if (decoded) {
      const eye = getStereoSourceRects(decoded.width,decoded.height,pair.layout)[left ? 0 : 1];
      ctx.drawImage(decoded.source,eye.x,eye.y,eye.width,eye.height,rect.x,rect.y,rect.width,rect.height);
    } else {
      ctx.drawImage((left ? pair.leftView : pair.rightView).canvas,rect.x,rect.y,rect.width,rect.height);
    }
    return {canvas,width,height,dataUrl:''};
  } finally {
    closeDecodedImage(decoded);
  }
}

export async function encodeStill(canvas: HTMLCanvasElement, format: StillFormat) {
  const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
  try {
    return await new Promise<Blob>((resolve,reject) => {
      canvas.toBlob(blob => blob?.type === mime ? resolve(blob) : reject(new Error('Photo encoding failed')), mime, 0.98);
    });
  } finally {
    canvas.width = canvas.height = 1;
  }
}
