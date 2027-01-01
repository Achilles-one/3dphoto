# Wiggy

<img src="public/favicon.svg" width="80" alt="Wiggy" />

Wiggy turns stereo photographs into looping GIFs, MP4 videos and Android Motion Photos. Open one MPO or a combined stereo image, add two separate views, or edit a sample. Align the views, adjust motion and crop the result locally in your browser. You can also save individual views or export an MPO as a side-by-side PNG.

## Local development

Requirements: Node.js 22.12 or newer and npm.

```bash
npm ci
npm run dev
```

The application is a Vue 3 and Vite static site. No backend is required for local photo processing.

## Documentation

Start with [`docs/STATUS.md`](docs/STATUS.md) for the current project state.

- Product scope and user flow: [`docs/PRD.md`](docs/PRD.md)
- Interaction rules: [`docs/UI.md`](docs/UI.md)
- Page specifications: [`docs/pages/`](docs/pages/)
- Development loop: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)
- Architecture boundaries: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Quality gates: [`docs/QUALITY.md`](docs/QUALITY.md)
- Design baseline: [`docs/design/`](docs/design/)
- Achilles Cat main-site handoff: [`docs/ACHILLES_CAT_MAIN_SITE_HANDOFF.md`](docs/ACHILLES_CAT_MAIN_SITE_HANDOFF.md)
- Release history: [`docs/RELEASES.md`](docs/RELEASES.md)

## Test and release checks

```bash
npm test
npm run test:mp4
npm run release:check
```

See [`docs/QUALITY.md`](docs/QUALITY.md) for the authoritative quality gates,
[`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) for the real-file and device
matrix, and [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for release and rollback.
