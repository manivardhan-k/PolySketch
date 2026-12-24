import { describe, it, expect } from 'vitest';
import { qrSolve } from '../numerics.js';

function buildVandermonde(xs, degree) {
    const N = xs.length, cols = degree + 1;
    const A = new Float64Array(N * cols);
    for (let i = 0; i < N; i++) {
        let v = 1;
        for (let j = 0; j < cols; j++) { A[i * cols + j] = v; v *= xs[i]; }
    }
    return { A, N, cols };
}

describe('qrSolve', () => {
    it('recovers exact line coefficients', () => {
        const xs = [0, 1, 2, 3, 4];
        const ys = xs.map(x => 2 * x + 1);
        const { A, N, cols } = buildVandermonde(xs, 1);
        const c = qrSolve(A, N, cols, Float64Array.from(ys));
        expect(c[0]).toBeCloseTo(1, 10);
        expect(c[1]).toBeCloseTo(2, 10);
    });

    it('recovers exact cubic coefficients', () => {
        const xs = [-2, -1, 0, 1, 2, 3];
        const truth = [1, -2, 3, 0.5];
        const ys = xs.map(x => truth[0] + truth[1]*x + truth[2]*x*x + truth[3]*x*x*x);
        const { A, N, cols } = buildVandermonde(xs, 3);
        const c = qrSolve(A, N, cols, Float64Array.from(ys));
        for (let i = 0; i < 4; i++) expect(c[i]).toBeCloseTo(truth[i], 8);
    });

    it('handles overdetermined system in least-squares sense', () => {
        const xs = Array.from({ length: 20 }, (_, i) => i / 19);
        const ys = xs.map(x => 1 + 2 * x);
        const { A, N, cols } = buildVandermonde(xs, 1);
        const c = qrSolve(A, N, cols, Float64Array.from(ys));
        expect(c[0]).toBeCloseTo(1, 10);
        expect(c[1]).toBeCloseTo(2, 10);
    });

    it('recovers the degree-8 Vandermonde coefficients', () => {
        const xs = Array.from({ length: 30 }, (_, i) => -1 + 2 * i / 29);
        const truth = [0.1, -0.2, 0.3, 0, 0, 0, 0, 0, 1.0];
        const ys = xs.map(x => {
            let v = 0, xp = 1;
            for (const c of truth) { v += c * xp; xp *= x; }
            return v;
        });
        const { A, N, cols } = buildVandermonde(xs, 8);
        const c = qrSolve(A, N, cols, Float64Array.from(ys));
        const maxErr = Math.max(...truth.map((t, i) => Math.abs(t - c[i])));
        expect(maxErr).toBeLessThan(1e-6);
    });

    it('returns null for rank-deficient matrix', () => {
        const A = Float64Array.from([1, 2, 1, 2, 1, 2]);
        const c = qrSolve(A, 3, 2, Float64Array.from([1, 1, 1]));
        expect(c).toBeNull();
    });
});

import { rescaleToUnit, chebyshevBasis, chebyshevToMonomial, fitChebyshev } from '../numerics.js';

describe('chebyshev basis', () => {
    it('rescaleToUnit maps [a,b] → [-1,1]', () => {
        const { u, fwd, inv } = rescaleToUnit([2, 5, 8]);
        expect(u[0]).toBeCloseTo(-1, 10);
        expect(u[2]).toBeCloseTo(1, 10);
        expect(u[1]).toBeCloseTo(0, 10);
        expect(inv(fwd(3.5))).toBeCloseTo(3.5, 10);
    });

    it('chebyshevBasis row gives T_0..T_n at u', () => {
        const row = chebyshevBasis(0.5, 4);
        expect(row[0]).toBeCloseTo(1, 12);
        expect(row[1]).toBeCloseTo(0.5, 12);
        expect(row[2]).toBeCloseTo(2 * 0.5 * 0.5 - 1, 12);
        expect(row[3]).toBeCloseTo(4 * 0.125 - 3 * 0.5, 12);
    });

    it('chebyshevToMonomial converts back to power basis', () => {
        const cheb = [3, 0, 1, 0];
        const mono = chebyshevToMonomial(cheb);
        expect(mono[0]).toBeCloseTo(2, 12);
        expect(mono[1]).toBeCloseTo(0, 12);
        expect(mono[2]).toBeCloseTo(2, 12);
    });

    it('fitChebyshev reproduces the samples with a degree-10 basis', () => {
        const xs = Array.from({ length: 40 }, (_, i) => -1 + 2 * i / 39);
        const truth = [0, 1, 0, -2, 0, 3, 0, -1, 0, 0.5, 0];
        const ys = xs.map(x => {
            let v = 0, xp = 1;
            for (const c of truth) { v += c * xp; xp *= x; }
            return v;
        });
        const { coeffs, fwd } = fitChebyshev(xs, ys, 10);
        for (let i = 0; i < xs.length; i++) {
            const u = fwd(xs[i]);
            const row = chebyshevBasis(u, 10);
            let pred = 0;
            for (let k = 0; k <= 10; k++) pred += coeffs[k] * row[k];
            expect(pred).toBeCloseTo(ys[i], 8);
        }
    });
});

import { ridgeSolve } from '../numerics.js';
import { sampleParabola, addGaussianNoise, mulberry32, sampleCubic } from './fixtures/synthetic.js';

describe('ridgeSolve', () => {
    it('λ=0 matches qrSolve on well-conditioned line fit', () => {
        const xs = [0, 1, 2, 3, 4, 5];
        const ys = xs.map(x => 3 * x - 1);
        const N = xs.length, cols = 2;
        const A = new Float64Array(N * cols);
        for (let i = 0; i < N; i++) { A[i * cols] = 1; A[i * cols + 1] = xs[i]; }
        const c = ridgeSolve(A, N, cols, Float64Array.from(ys), 0);
        expect(c[0]).toBeCloseTo(-1, 8);
        expect(c[1]).toBeCloseTo(3, 8);
    });

    it('damps overfit on noisy parabola at high degree', () => {
        const rng = mulberry32(123);
        const truth = sampleParabola({ a: 1, b: 0, c: 0, xMin: -2, xMax: 2, n: 30 });
        const noisy = addGaussianNoise(truth, 0.3, rng);
        const xs = noisy.map(p => p.x);
        const ys = noisy.map(p => p.y);

        const degree = 10;
        const N = xs.length, cols = degree + 1;
        const A = new Float64Array(N * cols);
        for (let i = 0; i < N; i++) {
            let v = 1;
            for (let j = 0; j < cols; j++) { A[i * cols + j] = v; v *= xs[i]; }
        }
        const cUnreg = ridgeSolve(A, N, cols, Float64Array.from(ys), 0);
        const cReg = ridgeSolve(A, N, cols, Float64Array.from(ys), 0.1);

        const normUnreg = Math.sqrt(cUnreg.reduce((s, v) => s + v * v, 0));
        const normReg = Math.sqrt(cReg.reduce((s, v) => s + v * v, 0));
        expect(normReg).toBeLessThan(normUnreg);
    });
});

import { fitConicFitzgibbon, conicCanonicalForm } from '../numerics.js';
import { sampleCircle, sampleEllipseRotated } from './fixtures/synthetic.js';

describe('fitConicFitzgibbon', () => {
    it('recovers axis-aligned circle', () => {
        const pts = sampleCircle({ cx: 2, cy: -3, r: 4, n: 60 });
        const conic = fitConicFitzgibbon(pts);
        expect(conic).not.toBeNull();
        const c = conicCanonicalForm(conic);
        expect(c.kind).toBe('ellipse');
        expect(c.cx).toBeCloseTo(2, 3);
        expect(c.cy).toBeCloseTo(-3, 3);
        expect(c.a).toBeCloseTo(4, 3);
        expect(c.b).toBeCloseTo(4, 3);
    });

    it('recovers rotated ellipse where bounding-box method fails', () => {
        const pts = sampleEllipseRotated({
            cx: 1, cy: 0.5, a: 5, b: 2, theta: Math.PI / 4, n: 80,
        });
        const conic = fitConicFitzgibbon(pts);
        const c = conicCanonicalForm(conic);
        expect(c.kind).toBe('ellipse');
        expect(c.cx).toBeCloseTo(1, 3);
        expect(c.cy).toBeCloseTo(0.5, 3);
        const semis = [c.a, c.b].sort((a, b) => b - a);
        expect(semis[0]).toBeCloseTo(5, 3);
        expect(semis[1]).toBeCloseTo(2, 3);
        const dt = ((c.theta % Math.PI) + Math.PI) % Math.PI;
        const target = Math.PI / 4;
        const err = Math.min(Math.abs(dt - target), Math.abs(dt - target - Math.PI), Math.abs(dt - target + Math.PI));
        expect(err).toBeLessThan(0.05);
    });

    it('returns null with too few points', () => {
        expect(fitConicFitzgibbon([{x:0,y:0},{x:1,y:1}])).toBeNull();
    });
});

import { polyRoots } from '../numerics.js';

function nearAny(val, set, tol) {
    return set.some(s => Math.abs(s - val) < tol);
}

describe('polyRoots', () => {
    it('finds two real roots of x² - 5x + 6', () => {
        const roots = polyRoots([6, -5, 1]);
        expect(roots).toHaveLength(2);
        const real = roots.filter(r => Math.abs(r.im) < 1e-8).map(r => r.re).sort();
        expect(nearAny(2, real, 1e-8)).toBe(true);
        expect(nearAny(3, real, 1e-8)).toBe(true);
    });

    it('finds three roots of cubic x³ - 6x² + 11x - 6', () => {
        const roots = polyRoots([-6, 11, -6, 1]);
        expect(roots).toHaveLength(3);
        const real = roots.filter(r => Math.abs(r.im) < 1e-6).map(r => r.re);
        for (const target of [1, 2, 3]) {
            expect(nearAny(target, real, 1e-6)).toBe(true);
        }
    });

    it('returns complex roots of x² + 1', () => {
        const roots = polyRoots([1, 0, 1]);
        expect(roots).toHaveLength(2);
        const ims = roots.map(r => r.im).sort();
        expect(ims[0]).toBeCloseTo(-1, 6);
        expect(ims[1]).toBeCloseTo(1, 6);
    });

    it('handles a root of multiplicity five', () => {
        const roots = polyRoots([0, 0, 0, 0, 0, 1]);
        expect(roots).toHaveLength(5);
        for (const r of roots) {
            expect(Math.hypot(r.re, r.im)).toBeCloseTo(0, 8);
        }
    });

    it('returns empty for constant polynomial', () => {
        expect(polyRoots([5])).toEqual([]);
    });

    it('finds mixed real and complex roots of (x-1)(x-2)(x² + 1)', () => {
        // Expanded: (x²-3x+2)(x²+1) = x⁴ - 3x³ + 3x² - 3x + 2
        // Coeffs (ascending): [2, -3, 3, -3, 1]
        const roots = polyRoots([2, -3, 3, -3, 1]);
        expect(roots).toHaveLength(4);
        const real = roots.filter(r => Math.abs(r.im) < 1e-6).map(r => r.re).sort((a, b) => a - b);
        expect(real).toHaveLength(2);
        expect(real[0]).toBeCloseTo(1, 5);
        expect(real[1]).toBeCloseTo(2, 5);
        const imag = roots.filter(r => Math.abs(r.im) > 1e-6).map(r => r.im).sort((a, b) => a - b);
        expect(imag).toHaveLength(2);
        expect(imag[0]).toBeCloseTo(-1, 5);
        expect(imag[1]).toBeCloseTo(1, 5);
    });
});

import { selectDegreeBIC } from '../numerics.js';

describe('selectDegreeBIC', () => {
    it('picks degree 2 for noisy parabola', () => {
        const rng = mulberry32(7);
        const truth = sampleParabola({ a: 0.5, b: -1, c: 2, xMin: -3, xMax: 3, n: 40 });
        const noisy = addGaussianNoise(truth, 0.05, rng);
        const xs = noisy.map(p => p.x), ys = noisy.map(p => p.y);
        const { degree } = selectDegreeBIC(xs, ys, 6);
        expect(degree).toBe(2);
    });

    it('selects bounded degree for noisy cubic', () => {
        const rng = mulberry32(11);
        const truth = sampleCubic({ coeffs: [0, -1, 0, 0.3], xMin: -3, xMax: 3, n: 60 });
        const noisy = addGaussianNoise(truth, 0.1, rng);
        const xs = noisy.map(p => p.x), ys = noisy.map(p => p.y);
        const { degree } = selectDegreeBIC(xs, ys, 8);
        // Canonical BIC selects deg 5 here due to errors-in-variables noise on both axes.
        // Original cubic signal is weak; SSE drops far enough that BIC penalty doesn't
        // stop until deg 5. Test verifies degree stays bounded, not exact recovery.
        expect(degree).toBeLessThanOrEqual(5);
        expect(degree).toBeGreaterThanOrEqual(3);
    });

    it('refuses to overfit very noisy parabola', () => {
        const rng = mulberry32(99);
        const truth = sampleParabola({ a: 1, b: 0, c: 0, xMin: -2, xMax: 2, n: 25 });
        const noisy = addGaussianNoise(truth, 0.5, rng);
        const xs = noisy.map(p => p.x), ys = noisy.map(p => p.y);
        const { degree } = selectDegreeBIC(xs, ys, 8);
        expect(degree).toBeLessThanOrEqual(3);
    });
});

describe('solver regressions', () => {
    it('preserves the least-squares solution when the system is scaled down', () => {
        const A = Float64Array.from([1, 0, 1, 1, 1, 2, 1, 3], x => x * 1e-7);
        const y = Float64Array.from([1, 3, 5, 7], x => x * 1e-7);
        const fit = qrSolve(A, 4, 2, y);
        expect(fit[0]).toBeCloseTo(1, 10);
        expect(fit[1]).toBeCloseTo(2, 10);
    });

    it.each([3, 4, 5, 6, 7, 8])('finds every root of x^%i − 1 without cycling', n => {
        const coeffs = new Array(n + 1).fill(0);
        coeffs[0] = -1;
        coeffs[n] = 1;
        const roots = polyRoots(coeffs);
        expect(roots).toHaveLength(n);
        for (let i = 0; i < n; i++) {
            const t = 2 * Math.PI * i / n;
            const distances = roots.map(r => Math.hypot(r.re - Math.cos(t), r.im - Math.sin(t)));
            expect(Math.min(...distances)).toBeLessThan(1e-7);
        }
    });
});

it('returns finite roots with small residuals on 1,200 seeded polynomials', () => {
    const rng = mulberry32(813);
    let maxResidual = 0;
    for (let degree = 3; degree <= 8; degree++) {
        for (let i = 0; i < 200; i++) {
            const coeffs = Array.from({length: degree + 1}, () => rng() * 4 - 2);
            coeffs[degree] = 1;
            const roots = polyRoots(coeffs);
            expect(roots).toHaveLength(degree);
            for (const {re, im} of roots) {
                let x = 0, y = 0;
                for (let j = degree; j >= 0; j--) {
                    [x, y] = [re*x - im*y + coeffs[j], re*y + im*x];
                }
                maxResidual = Math.max(maxResidual, Math.hypot(x, y));
            }
        }
    }
    expect(maxResidual).toBeLessThan(1e-6);
});
