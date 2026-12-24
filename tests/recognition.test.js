import { describe, it, expect, beforeEach } from 'vitest';
import { state } from '../state.js';
import { solveLeastSquares, recognizeExplicitForm, classifyCurve, normalizeStroke, resampleStroke, buildCatmullRomSpline, buildSnappedPoints, computeKeyPoints } from '../math.js';
import { sampleEllipseRotated, sampleParabola, addGaussianNoise, mulberry32, sampleCircle } from './fixtures/synthetic.js';
import { polyRoots } from '../numerics.js';

beforeEach(() => {
    state.numericsFlags = {
        useQR: true,
        useRidge: false,
        useBIC: false,
        useFitzgibbon: true,
        useCompanionRoots: true,
        ridgeLambda: 1e-4,
    };
});

describe('solveLeastSquares routing', () => {

    it('produces same result as QR on well-conditioned line fit', () => {
        const xs = [0, 1, 2, 3, 4, 5];
        const ys = xs.map(x => 3 * x - 1);
        const N = xs.length, cols = 2;
        const A = new Float64Array(N * cols);
        for (let i = 0; i < N; i++) { A[i * cols] = 1; A[i * cols + 1] = xs[i]; }

        state.numericsFlags.useQR = false;
        const cNormal = solveLeastSquares(A, N, cols, ys);

        state.numericsFlags.useQR = true;
        const cQR = solveLeastSquares(A, N, cols, ys);

        expect(cNormal[0]).toBeCloseTo(cQR[0], 8);
        expect(cNormal[1]).toBeCloseTo(cQR[1], 8);
    });

    it('QR recovers a degree-10 fit on a bounded interval', () => {
        const xs = Array.from({ length: 25 }, (_, i) => -1 + 2 * i / 24);
        const truth = Array.from({ length: 11 }, (_, i) => i % 2 === 0 ? 0.1 : 0.05);
        const ys = xs.map(x => {
            let v = 0, xp = 1;
            for (const c of truth) { v += c * xp; xp *= x; }
            return v;
        });
        const N = xs.length, cols = 11;
        const A = new Float64Array(N * cols);
        for (let i = 0; i < N; i++) {
            let v = 1;
            for (let j = 0; j < cols; j++) { A[i * cols + j] = v; v *= xs[i]; }
        }

        state.numericsFlags.useQR = true;
        const c = solveLeastSquares(A, N, cols, ys);
        expect(c).not.toBeNull();
        const maxErr = Math.max(...truth.map((t, i) => Math.abs(t - c[i])));
        expect(maxErr).toBeLessThan(1e-4);
    });
});

function makeStroke(pts) {
    const s = { points: pts.slice(), color: '#000', width: 2 };
    normalizeStroke(s);
    resampleStroke(s);
    buildCatmullRomSpline(s);
    classifyCurve(s);
    return s;
}

describe('rotated ellipse recognition', () => {
    it('Fitzgibbon path recognises 45° rotated ellipse', () => {
        const pts = sampleEllipseRotated({ cx: 0, cy: 0, a: 5, b: 2, theta: Math.PI / 4, n: 80 });
        const stroke = makeStroke(pts);

        state.numericsFlags.useFitzgibbon = false;
        recognizeExplicitForm(stroke);
        expect(stroke.explicitForm?.type).not.toBe('ellipse');

        state.numericsFlags.useFitzgibbon = true;
        stroke.explicitForm = null;
        recognizeExplicitForm(stroke);
        expect(stroke.explicitForm).not.toBeNull();
        expect(stroke.explicitForm.type).toBe('ellipse');
    });
});

describe('polynomial root finding', () => {
    it('companion-matrix recovers all real roots of a known cubic', () => {
        const roots = polyRoots([-6, 11, -6, 1]);
        const real = roots.filter(r => Math.abs(r.im) < 1e-6).map(r => r.re).sort();
        expect(real[0]).toBeCloseTo(1, 6);
        expect(real[1]).toBeCloseTo(2, 6);
        expect(real[2]).toBeCloseTo(3, 6);
    });
});

describe('ellipse key points lie on the fitted curve', () => {
    function ellipseResidual(p, conic) {
        const { cx, cy, a, b, theta } = conic;
        const dx = p.x - cx, dy = p.y - cy;
        const ct = Math.cos(-theta), st = Math.sin(-theta);
        const xr = ct * dx - st * dy, yr = st * dx + ct * dy;
        return Math.abs((xr / a) ** 2 + (yr / b) ** 2 - 1);
    }

    it('axis-aligned circle: leftmost/rightmost/topmost/bottommost lie on circle', () => {
        const pts = sampleCircle({ cx: 1, cy: 2, r: 4, n: 80 });
        const stroke = makeStroke(pts);
        recognizeExplicitForm(stroke);
        buildSnappedPoints(stroke);
        const w2s = (x, y) => ({ x: x * 50 + 500, y: y * 50 + 500 });
        const keyPts = computeKeyPoints(stroke, w2s, 1000, 1000);
        const conic = stroke.explicitForm.conic;
        const onCurve = keyPts.filter(kp => ['leftmost', 'rightmost', 'topmost', 'bottommost'].includes(kp.label));
        expect(onCurve.length).toBe(4);
        for (const kp of onCurve) {
            expect(ellipseResidual(kp, conic)).toBeLessThan(1e-3);
        }
    });

    it('45° rotated ellipse: leftmost/rightmost/topmost/bottommost lie on curve', () => {
        const pts = sampleEllipseRotated({ cx: 0, cy: 0, a: 5, b: 2, theta: Math.PI / 4, n: 80 });
        const stroke = makeStroke(pts);
        recognizeExplicitForm(stroke);
        buildSnappedPoints(stroke);
        const w2s = (x, y) => ({ x: x * 50 + 500, y: y * 50 + 500 });
        const keyPts = computeKeyPoints(stroke, w2s, 1000, 1000);
        const conic = stroke.explicitForm.conic;
        const onCurve = keyPts.filter(kp => ['leftmost', 'rightmost', 'topmost', 'bottommost', 'center'].includes(kp.label));
        expect(onCurve.length).toBeGreaterThanOrEqual(4);
        for (const kp of onCurve) {
            if (kp.label === 'center') {
                expect(Math.hypot(kp.x - conic.cx, kp.y - conic.cy)).toBeLessThan(1e-3);
            } else {
                expect(ellipseResidual(kp, conic)).toBeLessThan(1e-2);
            }
        }
    });
});

describe('BIC degree selection in recognizeExplicitForm', () => {
    it('does not promote noisy parabola to cubic under BIC', () => {
        const rng = mulberry32(31);
        const truth = sampleParabola({ a: 1, b: 0, c: 0, xMin: -2, xMax: 2, n: 40 });
        const noisy = addGaussianNoise(truth, 0.15, rng);
        const stroke = makeStroke(noisy);

        state.numericsFlags.useBIC = true;
        recognizeExplicitForm(stroke);
        expect(stroke.explicitForm).not.toBeNull();
        expect(stroke.explicitForm.type).toBe('parabola');
    });
});

describe('intercepts on the fitted curve', () => {
    function getXs(fn, min, max) {
        const points = Array.from({length: 31}, (_, i) => {
            const x = min + (max - min) * i / 30;
            return {x, y: -fn(x)};
        });
        const stroke = {points, isManualPoints: true};
        recognizeExplicitForm(stroke);
        buildSnappedPoints(stroke);
        return computeKeyPoints(stroke, (x, y) => ({x: 500 + 40*x, y: 500 + 40*y}), 1000, 1000)
            .filter(k => k.label === 'x-intercept').map(k => k.x).sort((a, b) => a - b);
    }

    it('keeps both roots of a fitted quartic', () => {
        const xs = getXs(x => x ** 4 - 1, -2, 2);
        expect(xs).toHaveLength(2);
        expect(xs[0]).toBeCloseTo(-1, 6);
        expect(xs[1]).toBeCloseTo(1, 6);
    });

    it('keeps a tangent intercept between samples', () => {
        const xs = getXs(x => (x - 0.375) ** 2, -2, 2);
        expect(xs).toHaveLength(1);
        expect(xs[0]).toBeCloseTo(0.375, 6);
    });

    it('keeps a boundary intercept and counts a double root only once', () => {
        const xs = getXs(x => (x + 2) * (x - 1) ** 2, -2, 2);
        expect(xs).toHaveLength(2);
        expect(xs[0]).toBeCloseTo(-2, 6);
        expect(xs[1]).toBeCloseTo(1, 6);
    });
});
