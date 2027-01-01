export function bandRenderer(pair: ImageData[], analysis: ImageData[], rows: number): (t: number) => ImageData;
export function renderSequence(pair: ImageData[], analysis: ImageData[], steps: number, send: (frame: ImageData) => void): void;
