# Release notes

## 6.7 候选版（未发布）

Wiggy 使用独立子域名作为规范网址，更新中文分享信息，限制实验对齐入口。主域名临时跳转待生产验收后配置，详见 [迁移方案](DEPLOYMENT.md)。

## Beta v0.1.0 — current

The visible build identifier is injected during the Vite build. Hosted builds
prefer the deployment commit SHA; local builds use the short Git revision and
append `-dirty` when the working tree has uncommitted changes.

### Included

- Local JPG, PNG and MPO processing with split, alignment and wiggle previews.
- Full-resolution-aware GIF export with adaptive memory protection.
- Shared GIF palette and decoded-frame quality regression tests.
- Local H.264 MP4 export through WebCodecs and Mediabunny, with 1080/1440 longest-edge presets, 25fps timing, VBR quality targets, complete-loop duration, capability detection and cancellation.
- MPO to SBS PNG export when both view dimensions match.
- Stable user-facing diagnostic codes and prefilled GitHub feedback.
- Local automatic subject alignment with bounded analysis images, Worker-based ORB matching, confidence-gated subject disparity estimation, and manual-action cancellation.
- Automatic alignment now compares Vue-backed stereo state by its raw identity; every task settles within 30 seconds and shares one idempotent Worker/timer cleanup path.
- Automatic alignment now uses the committed OpenCV 5.0.0 CSP-safe ES module/Wasm build; only the hashed alignment Worker receives `'wasm-unsafe-eval'`, while the site remains free of `'unsafe-eval'`.

### Known issues

- Automatic layout detection can require manual layout selection.
- Automatic subject alignment is limited to horizontal and vertical translation;
  low-confidence cases remain in the manual adjustment flow.
- MP4 availability depends on runtime WebCodecs H.264 support; unsupported
  presets are disabled while GIF export remains available.

### Feedback destination

Feedback is filed at
[Achilles-one/3dphoto issues](https://github.com/Achilles-one/3dphoto/issues/new).
The generated issue body contains version, build, browser, input format, export
size and error code. It does not contain image pixels or file names.

### Rollback target

- Rollback build: `0.1.0+0da579d`
- Source revision: `0da579d`
- Use the previously deployed artifact built from that revision. Do not reuse
  an artifact marked `-dirty` as a rollback target.
