import type { StereoView, StereoSplitResult } from '@/types/stereo';
import { getAlignmentLimit } from './alignment.ts';

export type Point = { x: number; y: number };
export type AlignmentMethod = 'point' | 'pair' | 'drag';

// Read only the search window. A click on a large MPO must not copy both eyes.
function patch(view: StereoView, center: Point, rx: number, ry: number) {
  const left = Math.max(0, center.x - rx), top = Math.max(0, center.y - ry);
  const w = Math.min(view.width, center.x + rx + 1) - left;
  const h = Math.min(view.height, center.y + ry + 1) - top;
  const ctx = view.canvas.getContext('2d');
  if (!ctx || w < 1 || h < 1) return null;
  const pixels = ctx.getImageData(left, top, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = pixels[4*i]! * .3 + pixels[4*i+1]! * .59 + pixels[4*i+2]! * .11;
  }
  return { gray, left, top, w, h };
}

// Normalized correlation tolerates modest exposure differences between eyes.
function locate(from: StereoView, to: StereoView, p: Point, limit: number, vertical: number) {
  const r = Math.min(18, Math.max(8, Math.round(from.width / 60)));
  const band = Math.min(limit, Math.max(10, Math.round(from.height * .025)));
  const a = patch(from, p, r, r);
  const b = patch(to, { x: p.x, y: p.y - vertical }, limit + r, band + r);
  if (!a || !b || a.w !== 2*r+1 || a.h !== a.w) return null;
  const sample = [], offsets = [];
  const step = Math.max(1, Math.floor(r / 6));
  for (let j=0; j<a.h; j+=step) for (let i=0; i<a.w; i+=step) {
    sample.push(a.gray[j*a.w+i]!);
    offsets.push(j*b.w+i);
  }
  const n = sample.length, mean = sample.reduce((s,v) => s+v, 0)/n;
  const values = sample.map(v => v-mean);
  const energy = values.reduce((s,v) => s+v*v, 0);
  if (energy < 25*n) return null;
  const width = b.w-2*r, height = b.h-2*r;
  if (width <= 0 || height <= 0) return null;
  const scores = new Float32Array(width*height);
  let best = 0, bx = 0, by = 0;
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const start = y*b.w+x;
    let sum=0, squares=0, product=0;
    for (let i=0; i<n; i++) {
      const v=b.gray[start+offsets[i]!]!;
      sum+=v; squares+=v*v; product+=values[i]!*v;
    }
    const variance = squares - sum*sum/n;
    const score = variance < 16*n ? 0 : product/Math.sqrt(variance*energy);
    scores[y*width+x]=score;
    if (score>best) { best=score; bx=x; by=y; }
  }
  if (best < .78) return null;
  for (let i=0; i<scores.length; i++) {
    if (scores[i]! > best-.055 && Math.hypot(i%width-bx, Math.floor(i/width)-by)>4) return null;
  }
  return { x: b.left+bx+r, y: b.top+by+r };
}

export function matchSubject(pair: StereoSplitResult, point: Point, vertical: number) {
  const limit = getAlignmentLimit(pair);
  const right = locate(pair.leftView, pair.rightView, point, limit, vertical);
  if (!right || Math.abs(point.y-right.y)>limit) return null;
  const back = locate(pair.rightView, pair.leftView, right, limit, -vertical);
  if (!back || Math.hypot(back.x-point.x, back.y-point.y)>2) return null;
  return { x: point.x-right.x, y: point.y-right.y };
}
