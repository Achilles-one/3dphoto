import { BufferTarget, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from 'mediabunny';
import { SMOOTH_COUNT, SMOOTH_STEPS, smoothIndex } from '@/core/frameSequence';
import { BAND_ROWS, createMp4Timeline, encodedPeriod, streamConfig } from '@/core/mp4Policy';
import { motionPhoto } from '@/core/motionPhoto';
import type { Mp4WorkerRequest } from '@/types/export';
import { bandRenderer } from './smoothKernel.js';

// Canvas-backed frames can be encoded as full-range YUV on Edge. Convert
// sRGB samples to studio-range BT.709 with one chroma pair per 2x2 block.
export function writeI420(rgba: Uint8ClampedArray, width: number, height: number, out: Uint8Array) {
  let u = width * height, v = u + u / 4;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < 4; j++) {
        const pixel = (y + (j >> 1)) * width + x + (j & 1);
        const i = pixel * 4;
        const red = rgba[i]!, green = rgba[i+1]!, blue = rgba[i+2]!;
        out[pixel] = 16 + Math.round(.182586 * red + .614231 * green + .062007 * blue);
        r += red; g += green; b += blue;
      }
      out[u++] = 128 + Math.round((-.100644 * r - .338572 * g + .439216 * b) / 4);
      out[v++] = 128 + Math.round((.439216 * r - .398942 * g - .040274 * b) / 4);
    }
  }
}

export const videoColorSpace: VideoColorSpaceInit = {
  matrix: 'bt709', primaries: 'bt709', transfer: 'iec61966-2-1', fullRange: false,
};

export async function encodeStream(
  request: Mp4WorkerRequest, options: NonNullable<Mp4WorkerRequest['stream']>,
  progress: (completed:number,total:number) => void,
) {
  const {width,height,delay} = request.frames[0]!;
  const eyes = request.frames.map(frame => new ImageData(
    new Uint8ClampedArray(frame.data.buffer as ArrayBuffer,frame.data.byteOffset,frame.data.length),
    width,height,
  ));
  const steps = options.smooth ? SMOOTH_COUNT : options.blend ? 4 : 2;
  const timeline = createMp4Timeline(Array.from({length:steps}, () => ({
    delay:options.smooth ? options.cycleMs / steps : delay,
  })));
  const indices = timeline.sourceFrameIndices;
  const period = encodedPeriod(timeline);
  const fps = indices.length * 1000 / timeline.encodedDurationMs;
  const canvas = new OffscreenCanvas(width,height);
  const ctx = canvas.getContext('2d',{willReadFrequently:true,alpha:false})!;
  let interpolate: ReturnType<typeof bandRenderer> | undefined;
  if (options.smooth) {
    const scale = 640 / Math.max(width,height);
    const small = new OffscreenCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
    const analysis = small.getContext('2d',{willReadFrequently:true})!;
    analysis.imageSmoothingQuality='high';
    const samples = eyes.map(eye => {
      ctx.putImageData(eye,0,0);
      analysis.drawImage(canvas,0,0,small.width,small.height);
      return analysis.getImageData(0,0,small.width,small.height);
    });
    interpolate = bandRenderer(eyes,samples,BAND_ROWS);
  }
  let blend: ImageData | undefined;
  const pixels = new Uint8Array(width * height * 3 / 2);
  function view(index:number) {
    if (interpolate) {
      const n = smoothIndex(index);
      return n===0 ? eyes[0]! : n===SMOOTH_STEPS ? eyes[1]! : interpolate(n/SMOOTH_STEPS);
    }
    if (!options.blend || index % 2 === 0) {
      return eyes[index===0 ? 0 : 1]!;
    }
    if (!blend) {
      blend = new ImageData(width,height);
      const a=eyes[0]!.data, b=eyes[1]!.data;
      for (let i=0;i<a.length;i++) blend.data[i]=(a[i]!+b[i]!+1)>>1;
    }
    return blend;
  }

  const packets: EncodedPacket[] = [];
  let metadata: EncodedVideoChunkMetadata | undefined;
  let failure: DOMException | undefined;
  let bytes = 0;
  const encoder = new VideoEncoder({
    error: error => { failure=error; },
    output(chunk,meta) {
      if (!packets.length) metadata=meta;
      bytes += chunk.byteLength;
      packets.push(EncodedPacket.fromEncodedChunk(chunk));
    },
  });
  const repeats = indices.length / period;
  const target = new BufferTarget();
  const output = new Output({format:new Mp4OutputFormat(),target});
  const source = new EncodedVideoPacketSource('avc');
  output.addVideoTrack(source,{frameRate:fps});
  let cover = request.cover;
  try {
    encoder.configure(streamConfig(width,height,request.bitrate,fps));
    for(let i=0;i<period;i++){
      if (indices[i] !== indices[i-1]) writeI420(view(indices[i]!).data, width, height, pixels);
      if (!cover && i===0 && request.live) {
        ctx.putImageData(eyes[0]!,0,0);
        cover = await canvas.convertToBlob({type:'image/jpeg',quality:0.96});
        if (cover.type!=='image/jpeg') throw new Error('JPEG unavailable');
      }
      if (failure) throw failure;
      const frame = new VideoFrame(pixels,{format:'I420',codedWidth:width,codedHeight:height,colorSpace:videoColorSpace,timestamp:Math.round(i*1e6/fps),duration:Math.round(1e6/fps)});
      try { encoder.encode(frame,{keyFrame:i===0}); } finally { frame.close(); }
      // Bound the number of full-size frames held by the codec.
      if (encoder.encodeQueueSize>1) await encoder.flush();
      if (bytes*repeats>options.maxBytes) throw new Error('Video exceeds export limit');
      progress(i+1,period+1);
    }
    await encoder.flush();
    if (failure) throw failure;
    if (packets.length!==period || packets[0]?.type!=='key' ||
        packets.some((packet,i)=>Math.abs(packet.timestamp-i/fps)>0.000002)) {
      throw new Error('Encoder dropped or reordered frames');
    }
    if (bytes*repeats>options.maxBytes) throw new Error('Video exceeds export limit');
    await output.start();
    for(let i=0;i<indices.length;i++){
      const packet=packets[i%period]!;
      await source.add(packet.clone({timestamp:i/fps,duration:1/fps}),i===0 ? metadata : undefined);
    }
    source.close();
    await output.finalize();
    const video=target.buffer;
    if (!video || video.byteLength>options.maxBytes) throw new Error('Invalid video size');
    if (!cover) return video;
    // Every initial-view frame has the same real eye as the cover.
    let anchor=0;
    indices.forEach((v,i)=>{
      if (v===0 && indices[i-1]!==0 && Math.abs(i-indices.length/2)<Math.abs(anchor-indices.length/2)) anchor=i;
    });
    return await motionPhoto(cover,video,'B',Math.round(anchor*1e6/fps)).arrayBuffer();
  } finally {
    if (encoder.state!=='closed') encoder.close();
    if (output.state==='started') await output.cancel().catch(()=>undefined);
  }
}
