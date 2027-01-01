import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';

const SYNTHETIC_WIDTH = 2880;
const SYNTHETIC_HEIGHT = 1600;
const SYNTHETIC_SOURCE_SHIFT_X = -36;
const SYNTHETIC_SOURCE_SHIFT_Y = -18;
const SYNTHETIC_PREVIEW_ALIGNMENT_X = -15;
const SYNTHETIC_PREVIEW_ALIGNMENT_Y = -8;

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(bytes: Uint8Array) {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ (crcTable[(value ^ byte) & 0xff] ?? 0);
  return (value ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.byteLength);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
  return Buffer.concat([length, typeBytes, data, checksum]);
}

function createSyntheticSbsPng() {
  const stride = SYNTHETIC_WIDTH * 4 + 1;
  const pixels = Buffer.alloc(stride * SYNTHETIC_HEIGHT);
  for (let y = 0; y < SYNTHETIC_HEIGHT; y += 1) {
    const row = y * stride;
    for (let x = 0; x < SYNTHETIC_WIDTH; x += 1) {
      const offset = row + 1 + x * 4;
      const isRight = x >= SYNTHETIC_WIDTH / 2;
      const localX = x % (SYNTHETIC_WIDTH / 2);
      const sourceX = localX + (isRight ? SYNTHETIC_SOURCE_SHIFT_X : 0);
      const sourceY = y + (isRight ? SYNTHETIC_SOURCE_SHIFT_Y : 0);
      const cellX = Math.floor(sourceX / 12);
      const cellY = Math.floor(sourceY / 12);
      let hash = Math.imul(cellX, 0x1f123bb5) ^ Math.imul(cellY, 0x5f356495);
      hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
      hash = Math.imul(hash ^ (hash >>> 12), 0x297a2d39);
      const value = (hash ^ (hash >>> 15)) & 255;
      pixels[offset] = value;
      pixels[offset + 1] = (value * 3 + 41) & 255;
      pixels[offset + 2] = 255 - value;
      pixels[offset + 3] = 255;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(SYNTHETIC_WIDTH, 0);
  header.writeUInt32BE(SYNTHETIC_HEIGHT, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function uploadSyntheticSbs(page: Page) {
  await page.getByRole('button', { name: /开始创作/ }).click();
  await page.locator('.import-stage > input[type=file]').setInputFiles({
    name: 'synthetic-sbs.png',
    mimeType: 'image/png',
    buffer: createSyntheticSbsPng(),
  });
  await expect(page.getByRole('button', { name: '调整对齐' })).toBeEnabled();
}

async function openMp4Dialog(page: Page, options: { speed: number; intermediate: boolean }) {
  await uploadSyntheticSbs(page);
  await page.getByRole('button', { name: options.intermediate ? '叠化' : '经典', exact: true }).click();
  const speed = page.getByRole('spinbutton', { name: '每帧间隔' });
  await speed.fill(String(options.speed));
  await speed.press('Tab');
  await page.getByRole('button', { name: /导出/ }).click();
  const mp4 = page.locator('input[name="export-format"][value="mp4"]');
  await expect(mp4).toBeEnabled();
  await mp4.check();
  // Keep the original dimension contract independent of automatic alignment.
  await page.locator('.framing summary').click();
  await page.locator('input[value="full-frame"]').check();
}

async function inspectMp4(path: string | Buffer) {
  const bytes = typeof path === 'string' ? await readFile(path) : path;
  const input = new Input({ source: new BlobSource(new Blob([bytes])), formats: ALL_FORMATS });
  try {
    const videoTracks = await input.getVideoTracks();
    const audioTracks = await input.getAudioTracks();
    const video = videoTracks[0];
    expect(video).toBeDefined();
    if (!video) throw new Error('Generated MP4 has no video track.');

    const sink = new EncodedPacketSink(video);
    const durations: number[] = [];
    let packet = await sink.getFirstPacket();
    while (packet) {
      durations.push(packet.duration);
      packet = await sink.getNextPacket(packet);
    }

    return {
      audioTrackCount: audioTracks.length,
      codec: await video.getCodec(),
      codecString: await video.getCodecParameterString(),
      duration: await input.computeDuration(),
      frameDurations: durations,
      height: await video.getDisplayHeight(),
      videoTrackCount: videoTracks.length,
      width: await video.getDisplayWidth(),
    };
  } finally {
    input.dispose();
  }
}

function verifyWithFfprobe(path: string) {
  const result = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path], {
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    if (process.env.REQUIRE_FFPROBE === '1') {
      throw result.error ?? new Error(result.stderr || 'ffprobe failed.');
    }
    return;
  }

  const streams = (JSON.parse(result.stdout) as {
    streams: Array<{ codec_type?: string; codec_name?: string; pix_fmt?: string; avg_frame_rate?: string }>;
  }).streams;
  const videos = streams.filter((stream) => stream.codec_type === 'video');
  expect(videos).toHaveLength(1);
  expect(streams.filter((stream) => stream.codec_type === 'audio')).toHaveLength(0);
  expect(videos[0]?.codec_name).toBe('h264');
  expect(videos[0]?.pix_fmt).toBe('yuv420p');
  expect(videos[0]?.avg_frame_rate).toBe('25/1');
}

async function exportAndVerify(
  page: Page,
  size: '1080' | '1440' | '2160',
  expected: { width: number; height: number; frames: number; duration: number },
) {
  const sizeOption = page.locator(`input[name="mp4-size"][value="${size}"]`);
  await expect(sizeOption).toBeEnabled();
  await sizeOption.check();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 MP4' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/-wiggle\.mp4$/);
  const path = await download.path();
  expect(path).not.toBeNull();
  if (!path) throw new Error('The MP4 download path is unavailable.');

  const metadata = await inspectMp4(path);
  expect(metadata.videoTrackCount).toBe(1);
  expect(metadata.audioTrackCount).toBe(0);
  expect(metadata.codec).toBe('avc');
  expect(metadata.codecString).toMatch(/^avc[13]\./);
  expect(metadata.width).toBe(expected.width);
  expect(metadata.height).toBe(expected.height);
  expect(metadata.width % 2).toBe(0);
  expect(metadata.height % 2).toBe(0);
  expect(Math.max(metadata.width, metadata.height)).toBeLessThanOrEqual(Number(size));
  expect(metadata.frameDurations).toHaveLength(expected.frames);
  for (const duration of metadata.frameDurations) expect(duration).toBeCloseTo(0.04, 6);
  expect(metadata.duration).toBeCloseTo(expected.duration, 6);
  verifyWithFfprobe(path);
}

async function newConfiguredPage(context: BrowserContext) {
  const page = await context.newPage();
  await page.goto('/');
  return page;
}

test('exports a 1080 two-frame H.264 MP4 at 25fps @production', async ({ page }) => {
  await page.goto('/');
  await openMp4Dialog(page, { speed: 200, intermediate: false });
  await exportAndVerify(page, '1080', { width: 972, height: 1080, frames: 50, duration: 2 });
});

test('aligns a known translated subject under the production CSP', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route(/\/assets\/alignmentWorker-[^/]+\.js$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'content-security-policy': "script-src 'self' 'wasm-unsafe-eval'",
      },
    });
  });

  await page.goto('/');
  await uploadSyntheticSbs(page);
  await page.getByRole('button', { name: '调整对齐' }).click();
  await expect(page.locator('.auto-alignment-status')).toHaveText('已自动对齐，可继续微调', { timeout: 15_000 });
  const alignmentX = Number(await page.getByRole('spinbutton', { name: '水平偏移' }).inputValue());
  const alignmentY = Number(await page.getByRole('spinbutton', { name: '垂直偏移' }).inputValue());
  expect(alignmentX).toBeGreaterThanOrEqual(SYNTHETIC_PREVIEW_ALIGNMENT_X - 2);
  expect(alignmentX).toBeLessThanOrEqual(SYNTHETIC_PREVIEW_ALIGNMENT_X + 2);
  expect(alignmentY).toBeGreaterThanOrEqual(SYNTHETIC_PREVIEW_ALIGNMENT_Y - 2);
  expect(alignmentY).toBeLessThanOrEqual(SYNTHETIC_PREVIEW_ALIGNMENT_Y + 2);
  expect(pageErrors.join('\n')).not.toMatch(/WebAssembly\.instantiate|Content Security Policy/i);
});

test('exports a real 1440 four-frame MP4 with cumulative timing', async ({ page }) => {
  await page.goto('/');
  await openMp4Dialog(page, { speed: 333, intermediate: true });
  await exportAndVerify(page, '1440', { width: 1296, height: 1440, frames: 67, duration: 2.68 });
});

test('disables MP4 while preserving GIF when WebCodecs H.264 is unavailable', async ({ context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(globalThis, 'VideoEncoder', { configurable: true, value: undefined });
  });
  const page = await newConfiguredPage(context);
  await uploadSyntheticSbs(page);
  await page.getByRole('button', { name: /导出/ }).click();
  await expect(page.locator('input[name="export-format"][value="mp4"]')).toBeDisabled();
  await expect(page.locator('input[name="export-format"][value="gif"]')).toBeEnabled();
});

test('disables only 1440 when the encoder supports only the 1080 configuration', async ({ context }) => {
  await context.addInitScript(() => {
    const original = VideoEncoder.isConfigSupported.bind(VideoEncoder);
    Object.defineProperty(VideoEncoder, 'isConfigSupported', {
      configurable: true,
      value: (config: VideoEncoderConfig) => Math.max(config.width, config.height) > 1080
        ? Promise.resolve({ supported: false, config })
        : original(config),
    });
  });
  const page = await newConfiguredPage(context);
  await openMp4Dialog(page, { speed: 200, intermediate: false });
  await expect(page.locator('input[name="mp4-size"][value="1080"]')).toBeEnabled();
  await expect(page.locator('input[name="mp4-size"][value="1440"]')).toBeDisabled();
});

test('cancels a pending MP4 worker without downloading and keeps the dialog open', async ({ page }) => {
  await page.goto('/');
  await openMp4Dialog(page, { speed: 200, intermediate: false });
  await page.route(/\/assets\/mp4Worker-[^/]+\.js$/, async (route) => {
    await route.fulfill({
      contentType: 'text/javascript',
      body: 'self.onmessage = () => {};',
    });
  });
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.getByRole('button', { name: '导出 MP4' }).click();
  await page.getByRole('button', { name: '取消导出' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: '导出 MP4' })).toBeEnabled();
  await page.waitForTimeout(500);
  expect(downloaded).toBe(false);
  await page.unroute(/\/assets\/mp4Worker-[^/]+\.js$/);
  await exportAndVerify(page, '1080', { width:972, height:1080, frames:50, duration:2 });
});

test('invalidates a pending MP4 export when the source is deleted', async ({ page }) => {
  await page.goto('/');
  await openMp4Dialog(page, { speed: 200, intermediate: false });
  await page.route(/\/assets\/mp4Worker-[^/]+\.js$/, async (route) => {
    await route.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {};' });
  });
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.getByRole('button', { name: '导出 MP4' }).click();
  await expect(page.getByRole('button', { name: '取消导出' })).toBeVisible();
  await page.evaluate(() => {
    // Force a source reset during export, even though the UI normally locks navigation.
    const home = document.querySelector<HTMLButtonElement>('button.signature')!;
    home.disabled = false;
    home.click();
  });
  await page.waitForTimeout(500);
  expect(downloaded).toBe(false);
  await expect(page.locator('.landing')).toBeVisible();
});

test('layout decoding cannot strand navigation after a concurrent drop', async ({ page }) => {
  await page.goto('/');
  await uploadSyntheticSbs(page);
  await page.getByRole('button', { name: '调整对齐' }).click();
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window);
    window.createImageBitmap = (async (file: Blob) => {
      window.createImageBitmap = decode;
      await new Promise<void>(resolve => window.addEventListener('resume-decode', () => resolve(), { once: true }));
      return decode(file);
    }) as typeof createImageBitmap;
  });
  await page.locator('.layout-toggle').click();
  await page.locator('.lab-workspace').evaluate(el => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['bad'], 'invalid.jpg', { type:'image/jpeg' }));
    el.dispatchEvent(new DragEvent('drop', { bubbles:true, dataTransfer }));
    window.dispatchEvent(new Event('resume-decode'));
  });
  await expect(page.locator('.import-stage')).toHaveCount(0);
  await expect(page.getByRole('button', { name:'开始创作', exact:true })).toBeEnabled();
});

test('mobile alignment survives failed import, repeated replacements and English navigation', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  const noOverflow = async () => expect(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await noOverflow();
  // Hold only the original pair to check that both backing stores are released.
  const originalEyes = await page.evaluateHandle(() => {
    const eyes: HTMLCanvasElement[] = [];
    const encode = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      if (this.width === 600 && args[0] === 'image/jpeg') eyes.push(this);
      if (eyes.length === 2) HTMLCanvasElement.prototype.toDataURL = encode;
      return encode.apply(this, args);
    };
    return eyes;
  });
  await uploadSyntheticSbs(page);
  await page.getByRole('button', { name:'调整对齐' }).click();
  const canvas = page.locator('.alignment-canvas');
  const pixels = () => canvas.evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    return { width:c.width, height:c.height, values:Array.from(data.filter((_,i) => i % 512 === 0)) };
  });
  await expect.poll(async () => (await pixels()).width).toBeGreaterThan(100);
  const before = await pixels();
  expect(new Set(before.values).size).toBeGreaterThan(10);
  await page.getByRole('button', { name:'开始创作', exact:true }).click();
  await page.locator('.import-stage > input').setInputFiles({
    name:'broken.jpg', mimeType:'image/jpeg', buffer:Buffer.from('broken'),
  });
  await expect(page.getByText(/3DP-I002/)).toBeVisible();
  await page.getByRole('button', { name:/返回编辑/ }).click();
  await expect.poll(pixels).toEqual(before);
  await page.getByRole('button', { name:'EN', exact:true }).click();
  for (const i of [1,2,3]) {
    await page.getByRole('button', { name:'Start creating', exact:true }).click();
    await noOverflow();
    await page.locator('.import-stage > input').setInputFiles({
      name:'pair-' + i + '.png', mimeType:'image/png', buffer:createSyntheticSbsPng(),
    });
    await expect(page.locator('.transport')).toContainText('pair-' + i + '.png');
    await expect(page.locator('.rhythms')).toBeVisible();
    await noOverflow();
  }
  expect(await originalEyes.evaluate(eyes => eyes.map(c => [c.width,c.height]))).toEqual([[1,1],[1,1]]);
  await originalEyes.dispose();
  await page.locator('.signature').click();
  await expect(page.locator('.landing')).toBeVisible();
  await noOverflow();
});

test('manual smooth view still exports a complete motion photo', async ({ page }) => {
  await page.goto('/');
  await uploadSyntheticSbs(page);
  await page.getByRole('button', { name:'平滑', exact:true }).click();
  await page.getByRole('slider', { name:'视角' }).fill('6');
  await expect(page.locator('.transport')).toContainText('播放');
  await page.getByRole('button', { name:/导出/ }).click();
  await page.locator('input[value=live]').check();
  await page.locator('input[name=mp4-size][value="1080"]').check();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name:'导出 实况照片' }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/\.MP\.jpg$/);
  const bytes = await readFile(await file.path());
  const length = Number(bytes.toString('utf8',0,4096).match(/OpCamera:VideoLength="(\d+)"/)?.[1]);
  expect(length).toBeGreaterThan(0);
  expect(bytes.toString('ascii',bytes.length-length+4,bytes.length-length+8)).toBe('ftyp');
  const video = await inspectMp4(bytes.subarray(-length));
  expect(video.frameDurations).toHaveLength(72);
  expect(video.duration).toBeCloseTo(2.4, 4);
  expect(Math.max(video.width,video.height)).toBe(1080);
  await expect(page.getByRole('slider', { name:'视角' })).toHaveValue('6');
});

test('streams large video at source size without upscaling', async ({ page }) => {
  await page.goto('/');
  await openMp4Dialog(page, { speed:200, intermediate:false });
  await exportAndVerify(page, '2160', { width:1440, height:1600, frames:50, duration:2 });
});

test('failed encoding keeps the editor usable for a clean retry', async ({ page }) => {
  await page.goto('/');
  await openMp4Dialog(page, { speed:200, intermediate:false });
  const worker = /\/assets\/mp4Worker-[^/]+\.js$/;
  await page.route(worker, route => route.fulfill({
    contentType:'text/javascript',
    body:"self.onmessage=()=>postMessage({type:'failure',message:'test failure'})",
  }), { times:1 });
  await page.locator('.export-dialog .primary-action').click();
  await expect(page.getByText(/3DP-E001/)).toBeVisible();
  await page.locator('.mast .bright').click();
  await page.locator('.framing summary').click();
  await page.locator('input[value="full-frame"]').check();
  await exportAndVerify(page,'1080',{width:972,height:1080,frames:50,duration:2});
  await expect(page.getByText(/3DP-E001/)).toHaveCount(0, { timeout:1000 });
});
