import { describe, it, expect } from 'vitest';
import {
    sampleLine, sampleParabola, sampleCircle, sampleEllipseRotated,
    sampleCubic, addGaussianNoise, mulberry32,
} from './synthetic.js';

describe('synthetic fixtures', () => {
    it('sampleLine returns N collinear points', () => {
        const pts = sampleLine({ m: 2, b: 1, xMin: 0, xMax: 10, n: 50 });
        expect(pts).toHaveLength(50);
        for (const p of pts) expect(p.y).toBeCloseTo(2 * p.x + 1, 10);
    });

    it('sampleCircle returns points within ε of radius', () => {
        const pts = sampleCircle({ cx: 3, cy: -1, r: 5, n: 100 });
        for (const p of pts) {
            const d = Math.hypot(p.x - 3, p.y + 1);
            expect(d).toBeCloseTo(5, 10);
        }
    });

    it('sampleEllipseRotated handles rotation', () => {
        const pts = sampleEllipseRotated({ cx: 0, cy: 0, a: 4, b: 2, theta: Math.PI / 6, n: 50 });
        expect(pts).toHaveLength(50);
    });

    it('addGaussianNoise is reproducible with seeded RNG', () => {
        const base = sampleLine({ m: 1, b: 0, xMin: 0, xMax: 1, n: 10 });
        const a = addGaussianNoise(base, 0.1, mulberry32(42));
        const b = addGaussianNoise(base, 0.1, mulberry32(42));
        for (let i = 0; i < a.length; i++) {
            expect(a[i].x).toBeCloseTo(b[i].x, 10);
            expect(a[i].y).toBeCloseTo(b[i].y, 10);
        }
    });
});
