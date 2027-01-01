import { motionPhoto } from '@/core/motionPhoto';
import { encodeStream, writeI420, videoColorSpace } from './streamMp4';
import {
  BufferTarget,
  VideoSample,
  VideoSampleSource,
  Mp4OutputFormat,
  Output,
  Quality,
} from 'mediabunny';

import {
  createMp4Timeline,
} from '@/core/mp4Policy';
import type { Mp4WorkerRequest, Mp4WorkerResponse } from '@/types/export';

interface Mp4WorkerScope {
  onmessage: ((event: MessageEvent<Mp4WorkerRequest>) => void) | null;
  postMessage(message: Mp4WorkerResponse, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as Mp4WorkerScope;

workerScope.onmessage = (event) => {
  const request = event.data;
  if (!request.stream) return void encode(request);
  void encodeStream(request, request.stream, (completed,total) => {
    workerScope.postMessage({type:'progress',completed,total});
  }).then(buffer => workerScope.postMessage({type:'success',buffer},[buffer]))
    .catch(error => workerScope.postMessage({type:'failure',message:String(error)}));
};

async function encode(request: Mp4WorkerRequest) {
  let output: Output<Mp4OutputFormat, BufferTarget> | null = null;

  try {
    const firstFrame = request.frames[0];
    if (!firstFrame || request.frames.some(
      (frame) => frame.width !== firstFrame.width || frame.height !== firstFrame.height,
    )) {
      throw new Error('MP4 frames must have matching dimensions.');
    }

    const { width, height } = firstFrame;
    const pixels = new Uint8Array(width * height * 3 / 2);
    const target = new BufferTarget();
    output = new Output({
      format: new Mp4OutputFormat(),
      target,
    });
    const source = new VideoSampleSource({
      codec: 'avc',
      quality: new Quality({ bitrate: request.bitrate, bitrateMode: 'variable' }),
      latencyMode: 'quality',
      alpha: 'discard',
      keyFrameInterval: 2,
    });
    const timeline = createMp4Timeline(request.frames);
    const duration = timeline.encodedDurationMs / (1000 * timeline.sourceFrameIndices.length);
    output.addVideoTrack(source, { frameRate: 1 / duration });
    await output.start();
    let cover = request.cover;
    // Pick the return to the first view closest to the middle of the clip.
    let anchor = 0;
    if (request.live) {
      const indices = timeline.sourceFrameIndices;
      indices.forEach((frame, i) => {
        if (frame === 0 && indices[i - 1] !== 0 &&
            Math.abs(i - indices.length / 2) < Math.abs(anchor - indices.length / 2)) anchor = i;
      });
    }
    let renderedSourceIndex = -1;
    for (let index = 0; index < timeline.sourceFrameIndices.length; index += 1) {
      const sourceIndex = timeline.sourceFrameIndices[index] ?? 0;
      if (sourceIndex !== renderedSourceIndex) {
        const frame = request.frames[sourceIndex] ?? firstFrame;
        writeI420(frame.data, width, height, pixels);
        renderedSourceIndex = sourceIndex;
      }
      if (!cover && request.live && index === anchor) {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('JPEG canvas unavailable');
        const imageData = context.createImageData(width, height);
        imageData.data.set(firstFrame.data);
        context.putImageData(imageData, 0, 0);
        cover = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.96 });
        if (cover.type !== 'image/jpeg') throw new Error('JPEG encoding unavailable');
      }
      const sample = new VideoSample(pixels, {
        format: 'I420', codedWidth: width, codedHeight: height,
        timestamp: index * duration, duration,
        colorSpace: videoColorSpace,
      });
      try {
        await source.add(sample, { keyFrame: index === 0 });
      } finally {
        sample.close();
      }

      workerScope.postMessage({
        type: 'progress',
        completed: index + 1,
        total: timeline.sourceFrameIndices.length,
      });
    }

    source.close();
    await output.finalize();
    let buffer = target.buffer;
    if (!buffer) {
      throw new Error('MP4 output buffer is unavailable.');
    }

    if (request.live) {
      if (!cover) throw new Error('Missing motion photo cover');
      const timestampUs = Math.round(anchor * duration * 1e6);
      buffer = await motionPhoto(cover, buffer, 'B', timestampUs).arrayBuffer();
    }
    const response: Mp4WorkerResponse = { type: 'success', buffer };
    workerScope.postMessage(response, [buffer]);
  } catch (error) {
    if (output && output.state !== 'finalized' && output.state !== 'canceled') {
      await output.cancel().catch(() => undefined);
    }
    workerScope.postMessage({
      type: 'failure',
      message: error instanceof Error ? error.message : 'MP4 encoding failed.',
    });
  }
}
