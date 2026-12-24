export function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function gaussian(rng) {
    const u1 = Math.max(rng(), 1e-12);
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function addGaussianNoise(pts, sigma, rng = Math.random) {
    return pts.map(p => ({
        x: p.x + sigma * gaussian(rng),
        y: p.y + sigma * gaussian(rng),
    }));
}

export function sampleLine({ m, b, xMin, xMax, n }) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const x = xMin + (i / (n - 1)) * (xMax - xMin);
        out.push({ x, y: m * x + b });
    }
    return out;
}

export function sampleParabola({ a, b, c, xMin, xMax, n }) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const x = xMin + (i / (n - 1)) * (xMax - xMin);
        out.push({ x, y: a * x * x + b * x + c });
    }
    return out;
}

export function sampleCubic({ coeffs, xMin, xMax, n }) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const x = xMin + (i / (n - 1)) * (xMax - xMin);
        let y = 0, xp = 1;
        for (const c of coeffs) { y += c * xp; xp *= x; }
        out.push({ x, y });
    }
    return out;
}

export function sampleCircle({ cx, cy, r, n }) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const t = (i / n) * Math.PI * 2;
        out.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) });
    }
    return out;
}

export function sampleEllipseRotated({ cx, cy, a, b, theta, n }) {
    const ct = Math.cos(theta), st = Math.sin(theta);
    const out = [];
    for (let i = 0; i < n; i++) {
        const t = (i / n) * Math.PI * 2;
        const xr = a * Math.cos(t), yr = b * Math.sin(t);
        out.push({ x: cx + ct * xr - st * yr, y: cy + st * xr + ct * yr });
    }
    return out;
}
