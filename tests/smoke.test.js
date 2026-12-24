import { it, expect } from 'vitest';
import { sampleEllipseRotated, addGaussianNoise, mulberry32 } from './fixtures/synthetic.js';
import {
    normalizeStroke, resampleStroke, classifyCurve, recognizeExplicitForm,
    buildSnappedPoints, eqToTypable,
} from '../math.js';

it.each([0, 0.045])('recognizes 36 ellipse angles with noise σ = %f', sigma => {
    const rng = mulberry32(133);
    for (let deg = 0; deg < 180; deg += 5) {
        const theta = deg * Math.PI / 180;
        const points = sampleEllipseRotated({ cx: 1, cy: -1, a: 5, b: 2, theta, n: 120 });
        points.push(points[0]);
        const stroke = { points: sigma ? addGaussianNoise(points, sigma, rng) : points };
        normalizeStroke(stroke);
        resampleStroke(stroke);
        classifyCurve(stroke);
        recognizeExplicitForm(stroke);
        buildSnappedPoints(stroke);
        expect(stroke.explicitForm?.type).toBe('ellipse');
        const { conic, eq } = stroke.explicitForm;
        expect(Math.abs(Math.sin(conic.theta - theta))).toBeLessThan(0.03);
        expect(conic.a).toBeCloseTo(5, 1);
        expect(conic.b).toBeCloseTo(2, 1);
        expect(stroke.snappedPoints).toHaveLength(201);
        if (deg === 45) {
            expect(eq).toContain('°');
            expect(eqToTypable(eq)).toContain('*pi/180)');
            expect(eqToTypable(eq)).not.toContain('°');
        }
    }
});

it('keeps degree seven and eight terms editable', () => {
    expect(eqToTypable('y = x⁸ − x⁷')).toBe('y = x^8 - x^7');
});
