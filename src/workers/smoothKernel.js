// Confidence-filtered bidirectional block flow (Paralla lab C).
// A single worker owns one stereo pair. Motion is estimated at preview scale,
// then sampled in output coordinates so the image itself stays full resolution.
let W, H, N;
function size(w, h) { W = w; H = h; N = w * h; }
function gray(img) {
    const g = new Float32Array(img.width * img.height), d = img.data;
    for (let i = 0; i < g.length; i++)
        g[i] = .3 * d[4 * i] + .59 * d[4 * i + 1] + .11 * d[4 * i + 2];
    return g;
}
function match(a, b, vertical) {
    const fields = [0, 1].map(() => ({ x: new Float32Array(N), y: new Float32Array(N), cost: new Float32Array(N).fill(Infinity) }));
    const sum = new Float32Array((W + 1) * (H + 1)), stride = W + 1, r = 7;
    for (let dy = -vertical; dy <= vertical; dy++)
        for (let dx = -30; dx <= 30; dx++) {
            const move = dy * W + dx;
            for (let y = 0; y < H; y++) {
                let row = 0;
                for (let x = 0; x < W; x++) {
                    const p = y * W + x, k = p + y + stride + 1;
                    row += x + dx < 0 || x + dx >= W || y + dy < 0 || y + dy >= H ? 60 : Math.min(60, Math.abs(a[p] - b[p + move]));
                    sum[k] = sum[k - stride] + row;
                }
            }
            const penalty = 2 * Math.abs(dx) + 20 * Math.abs(dy);
            for (let y = r; y < H - r; y++)
                for (let x = r; x < W - r; x++) {
                    const p = y * W + x, q = p + move, k = (y - r) * stride + x - r;
                    if (x + dx < 0 || x + dx >= W || q < 0 || q >= N)
                        continue;
                    const cost = sum[k + 15 * stride + 15] - sum[k + 15] - sum[k + 15 * stride] + sum[k] + penalty;
                    const [f, g] = fields;
                    if (cost < f.cost[p]) {
                        f.cost[p] = cost;
                        f.x[p] = dx;
                        f.y[p] = dy;
                    }
                    if (cost < g.cost[q]) {
                        g.cost[q] = cost;
                        g.x[q] = -dx;
                        g.y[q] = -dy;
                    }
                }
        }
    return fields;
}
// Round-trip disagreement identifies unreliable correspondences. Replace outliers
// with the dominant nearby motion, retaining the full travel of reliable matches.
function refine(raw, images) {
    return raw.map((f, side) => {
        const back = raw[1 - side], src = images[side], dst = images[1 - side];
        const confidence = new Float32Array(N), vx = new Float32Array(N), vy = new Float32Array(N);
        for (let i = 0; i < N; i++) {
            const j = i + f.x[i] + W * f.y[i];
            if (!isFinite(f.cost[i]) || !isFinite(back.cost[j]))
                continue;
            const round = Math.abs(f.x[i] + back.x[j]) + Math.abs(f.y[i] + back.y[j]);
            const residual = Math.abs(src[i] - dst[j]);
            confidence[i] = 1 / (1 + round * round + residual * residual / 144 + f.cost[i] / 1800);
        }
        const bins = new Float32Array(61), samples = [];
        for (let dy = -12; dy <= 12; dy += 3)
            for (let dx = -12; dx <= 12; dx += 3)
                samples.push([dx, dy, 1 / (1 + (dx * dx + dy * dy) / 80)]);
        const ids = new Int32Array(samples.length), weights = new Float32Array(samples.length);
        for (let i = 0; i < N; i++) {
            const x = i % W, y = Math.floor(i / W);
            bins.fill(0);
            let count = 0, total = 0;
            for (let k = 0; k < samples.length; k++) {
                const s = samples[k], xx = x + s[0], yy = y + s[1];
                if (xx < 0 || xx >= W || yy < 0 || yy >= H)
                    continue;
                const j = yy * W + xx;
                if (!isFinite(f.cost[j]))
                    continue;
                const weight = s[2] * (.002 + confidence[j]);
                bins[f.x[j] + 30] += weight;
                total += weight;
                ids[count] = j;
                weights[count++] = weight;
            }
            let median = 0, remain = total * .5;
            while (median < 60 && (remain -= bins[median]) > 0)
                median++;
            let sx = 0, sy = 0, sw = 0;
            for (let k = 0; k < count; k++) {
                const j = ids[k], delta = f.x[j] + 30 - median;
                const w = weights[k] / (1 + delta * delta * .35);
                sx += w * f.x[j];
                sy += w * f.y[j];
                sw += w;
            }
            if (sw) {
                vx[i] = sx / sw;
                vy[i] = sy / sw;
            }
        }
        return { x: vx, y: vy };
    });
}
function interp(pair, fields, t, acc, tmp, base=0, out=new ImageData(W, H)) {
    const d = out.data.subarray(0, 4*N);
    acc.fill(0);
    for (let side = 0; side < 2; side++) {
        const f = fields[side], src = pair[side].data, u = side ? 1 - t : t;
        for (let i = 0; i < N; i++) {
            const x = i % W + u * f.x[i], y = (base + Math.floor(i / W) + u * f.y[i]) - base;
            if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1)
                continue;
            const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
            const w = 1 - u;
            for (let j = 0; j < 4; j++) {
                const k = 4 * ((iy + (j >> 1)) * W + ix + (j & 1)), weight = w * (j & 1 ? fx : 1 - fx) * (j & 2 ? fy : 1 - fy);
                acc[k] += weight * src[i * 4];
                acc[k + 1] += weight * src[i * 4 + 1];
                acc[k + 2] += weight * src[i * 4 + 2];
                acc[k + 3] += weight;
            }
        }
    }
    // Fill disocclusions from nearby projected samples, never unwarped source coordinates.
    for (let pass = 0; pass < 3; pass++) {
        tmp.set(acc);
        const src = tmp.subarray(0, 4*N);
        for (let k = 0; k < d.length; k += 4) {
            if (src[k + 3] > 0)
                continue;
            const x = k / 4 % W;
            for (let offset of [-4, 4, -4 * W, 4 * W]) {
                if ((offset === -4 && !x) || (offset === 4 && x === W - 1) || !(src[k + offset + 3] > 0))
                    continue;
                for (let j = 0; j < 4; j++)
                    acc[k + j] += src[k + offset + j];
            }
        }
    }
    for (let k = 0; k < d.length; k += 4) {
        for (let c = k; c < k + 3; c++)
            d[c] = acc[k + 3] ? acc[c] / acc[k + 3] : pair[+(t >= .5)].data[c];
        d[k + 3] = 255;
    }
    return out;
}
function expand(field, w, h, base=0, fullHeight=h, target) {
    const x = target?.x ?? new Float32Array(w*h), y = target?.y ?? new Float32Array(w*h);
    if (target) { x.fill(0); y.fill(0); }
    const sx = w / W, sy = fullHeight / H;
    for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++) {
            const u = Math.max(0, (i + .5) / sx - .5), v = Math.max(0, (base + j + .5) / sy - .5);
            const a = Math.floor(u), b = Math.floor(v), fx = u - a, fy = v - b;
            for (let q = 0; q < 4; q++) {
                const p = Math.min(b + (q >> 1), H - 1) * W + Math.min(a + (q & 1), W - 1);
                const k = (q & 1 ? fx : 1 - fx) * (q & 2 ? fy : 1 - fy);
                x[j * w + i] += field.x[p] * sx * k;
                y[j * w + i] += field.y[p] * sy * k;
            }
        }
    return { x, y };
}

function analyze(analysis) {
    size(analysis[0].width, analysis[0].height);
    const images = analysis.map(gray);
    return refine(match(images[0], images[1], 2), images);
}

export function renderSequence(pair, analysis, steps, send) {
    const { width, height } = pair[0];
    let flow = analyze(analysis);
    if (W !== width || H !== height)
        flow = flow.map(f => expand(f, width, height));
    size(width, height);
    const acc = new Float32Array(4 * N), tmp = new Float32Array(4 * N);
    for (let n = 1; n < steps; n++)
        send(interp(pair, flow, n / steps, acc, tmp));
    send(pair[0]);
    send(pair[1]);
}

// Reuse a single output and a band of scratch space. Include the maximum
// vertical flow (2 analysis pixels), splat support and three gap-fill passes.
// Only the interior is copied, so rows at band boundaries see their neighbors.
export function bandRenderer(pair, analysis, rows) {
    const {width, height} = pair[0];
    const flow = analyze(analysis);
    const aw = W, ah = H;
    const pad = Math.ceil(2*height/ah) + 5;
    const capacity = width * Math.min(height, rows + 2*pad);
    const acc = new Float32Array(4*capacity), tmp = new Float32Array(4*capacity);
    const band = {data:new Uint8ClampedArray(4*capacity)};
    const vectors = flow.map(() => ({x:new Float32Array(capacity), y:new Float32Array(capacity)}));
    const result = new ImageData(width,height);
    return t => {
        for (let row=0; row<height; row+=rows) {
            const top = Math.max(0,row-pad), bottom = Math.min(height,row+rows+pad);
            size(aw,ah);
            flow.forEach((field,i) => expand(field,width,bottom-top,top,height,vectors[i]));
            size(width,bottom-top);
            const strip = pair.map(im => ({data:im.data.subarray(4*width*top,4*width*bottom)}));
            const data = interp(strip,vectors,t,acc,tmp,top,band).data;
            const first = 4*width*(row-top), length = 4*width*Math.min(rows,height-row);
            result.data.set(data.subarray(first,first+length),4*width*row);
        }
        return result;
    };
}
