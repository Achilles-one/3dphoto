import { renderSequence } from './smoothKernel.js';

self.onmessage = ({ data: { pair, analysis, steps } }) => {
    renderSequence(pair, analysis, steps, image => self.postMessage(image, [image.data.buffer]));
};
