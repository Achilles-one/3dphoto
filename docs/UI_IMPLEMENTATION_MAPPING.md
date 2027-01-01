# 设计到代码映射

本文件是 AI 持续开发时的短桥梁，不替代 `UI.md`、页面规格或设计系统。

| 设计概念 | 代码入口 | 代码职责 | 规范来源 |
|---|---|---|---|
| Wiggy 品牌 | `index.html`、`public/favicon.svg`、`SiteHeader.vue` | 标签标题、01 号猫眼图标与品牌回首页 | `pages/LAB.md` |
| 首页与添加照片 | `App.vue`、`UploadPanel.vue`、`StereoShowcase.vue` | 静态封面、动态示例、单张与双张导入、换图返回 | `pages/LAB.md` |
| 平滑视角 | `PreviewCanvas.vue`、`wiggleRenderer.ts` | 手动查看 13 个视角，暂停与恢复 | `pages/LAB.md` |
| 对齐预览 | `AlignmentPreviewPanel.vue`、`PreviewCanvas.vue` | 预览渲染、布局与对齐控制 | `PRD.md`、`pages/LAB.md` |
| Wiggle 预览 | `PreviewCanvas.vue`、`ControlPanel.vue` | Wiggle 渲染与参数控制 | `UI.md`、`design/DESIGN_CONCEPTS.md` |
| 删除流程 | `App.vue`、`appState.ts`、`resourceCleanup.ts` | 状态重置与资源清理 | `ARCHITECTURE.md`、`PRD.md` |
| 导出弹框 | `GifExportDialog.vue`、`exportEngine.ts`、`mp4Encoding.ts`、`mp4Policy.ts`、`exportFraming.ts`、`gifWorker.ts`、`mp4Worker.ts`、`streamMp4.ts`、`motionPhoto.ts`、`stillExport.ts` | 导出策略、编码与任务生命周期 | `PRD.md`、`QUALITY.md` |
| 视觉语言 | `src/styles/base.css`、`src/styles/layout.css`、`public/fonts` | token、字体与响应式呈现 | `design/DESIGN_SYSTEM.md` |

新增页面或组件时，只添加稳定的代码入口和验收来源；过程截图、探索稿和生成素材放入 `archive/` 或 `design/generations/`。
