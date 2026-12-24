/**
 * math.js — Draw2Function pure computation layer
 *
 * Reads the numerics flags. No DOM access or side effects beyond the stroke
 * passed into each function. Safe to import anywhere and unit-test in isolation.
 *
 * Dependency order: math.js ← renderer.js ← ui.js ← app.js
 */

import { state } from './state.js';
import {
    qrSolve, ridgeSolve, fitConicFitzgibbon, conicCanonicalForm, polyRoots,
    selectDegreeBIC, chebyshevToMonomial,
} from './numerics.js';

// ─── Polynomial Evaluation ────────────────────────────────────────────────────

/**
 * Evaluate a polynomial at parameter value `t` using Horner's method.
 * coeffs[i] is the coefficient of t^i  (coeffs[0] = constant term).
 *
 * @param {number[]} coeffs
 * @param {number}   t
 * @returns {number}
 */
export function evaluatePolynomial(coeffs, t) {
    let val = 0;
    for (let i = coeffs.length - 1; i >= 0; i--) {
        val = val * t + coeffs[i];
    }
    return val;
}

// ─── Least-Squares Solver ─────────────────────────────────────────────────────

/**
 * Build the N × (degree+1) Vandermonde design matrix A in row-major order.
 * Row i = [1, t_i, t_i², …, t_i^degree].
 *
 * @returns {{ A: Float64Array, N: number, cols: number }}
 */
export function buildDesignMatrix(samples, degree) {
    const N = samples.length;
    const cols = degree + 1;
    const A = new Float64Array(N * cols);
    for (let i = 0; i < N; i++) {
        let tp = 1;
        const t = samples[i].t;
        for (let j = 0; j < cols; j++) {
            A[i * cols + j] = tp;
            tp *= t;
        }
    }
    return { A, N, cols };
}

/**
 * Solve least squares with QR by default. Ridge and the original normal
 * equations are available through the debug flags.
 *
 * Returns an array of `cols` coefficients, or null if the matrix is singular.
 */
export function solveLeastSquares(A, N, cols, b) {
    const bArr = b instanceof Float64Array ? b : Float64Array.from(b);
    if (state.numericsFlags?.useRidge) {
        const lambda = state.numericsFlags.ridgeLambda ?? 1e-4;
        return ridgeSolve(A, N, cols, bArr, lambda);
    }
    if (state.numericsFlags?.useQR) {
        return qrSolve(A, N, cols, bArr);
    }
    return solveNormalEquations(A, N, cols, b);
}

function solveNormalEquations(A, N, cols, b) {
    const ATA = new Float64Array(cols * cols);
    const ATb = new Float64Array(cols);

    for (let j = 0; j < cols; j++) {
        for (let k = 0; k < cols; k++) {
            let s = 0;
            for (let i = 0; i < N; i++) s += A[i * cols + j] * A[i * cols + k];
            ATA[j * cols + k] = s;
        }
        let s = 0;
        for (let i = 0; i < N; i++) s += A[i * cols + j] * b[i];
        ATb[j] = s;
    }

    const aug = Array.from({ length: cols }, (_, j) => {
        const row = new Float64Array(cols + 1);
        for (let k = 0; k < cols; k++) row[k] = ATA[j * cols + k];
        row[cols] = ATb[j];
        return row;
    });

    for (let col = 0; col < cols; col++) {
        let maxVal = Math.abs(aug[col][col]), maxRow = col;
        for (let r = col + 1; r < cols; r++) {
            if (Math.abs(aug[r][col]) > maxVal) { maxVal = Math.abs(aug[r][col]); maxRow = r; }
        }
        if (maxRow !== col) [aug[col], aug[maxRow]] = [aug[maxRow], aug[col]];
        if (Math.abs(aug[col][col]) < 1e-12) return null;

        const piv = aug[col][col];
        for (let k = col; k <= cols; k++) aug[col][k] /= piv;
        for (let r = 0; r < cols; r++) {
            if (r === col) continue;
            const f = aug[r][col];
            for (let k = col; k <= cols; k++) aug[r][k] -= f * aug[col][k];
        }
    }

    return Array.from({ length: cols }, (_, j) => aug[j][cols]);
}

/**
 * Compute the combined 2-D RMSE (world units) between samples and
 * the parametric curve (ax, ay) evaluated at each sample's `t` value.
 *
 * @param {{ x:number, y:number, t:number }[]} samples
 * @param {number[]} ax
 * @param {number[]} ay
 * @returns {number}
 */
export function computeFitRMSE(samples, ax, ay) {
    let sum = 0;
    for (const s of samples) {
        const ex = evaluatePolynomial(ax, s.t) - s.x;
        const ey = evaluatePolynomial(ay, s.t) - s.y;
        sum += ex * ex + ey * ey;
    }
    return Math.sqrt(sum / samples.length);
}

// ─── Step 2.1: Stroke Normalization ──────────────────────────────────────────

/**
 * Minimum world-space distance between consecutive normalizedPoints.
 */
export const MIN_NORMALIZED_DIST = 0.1; // world units

/**
 * Normalize a completed stroke: produce `stroke.normalizedPoints`, a
 * cleaned world-space copy of `stroke.points` with near-duplicates removed.
 *
 * @param {object} stroke  Mutated: `normalizedPoints` is added.
 */
export function normalizeStroke(stroke) {
    const src = stroke.points;
    if (!src || src.length === 0) {
        stroke.normalizedPoints = [];
        return;
    }

    const valid = src.filter(p => isFinite(p.x) && isFinite(p.y));

    if (valid.length === 0) {
        console.warn('[Draw2Function] normalizeStroke: all source points were non-finite — stroke discarded.');
        stroke.normalizedPoints = [];
        return;
    }

    const minD2 = MIN_NORMALIZED_DIST * MIN_NORMALIZED_DIST;
    const out = [valid[0]];

    for (let i = 1; i < valid.length; i++) {
        const prev = out[out.length - 1];
        const dx = valid[i].x - prev.x;
        const dy = valid[i].y - prev.y;
        const isLast = i === valid.length - 1;
        if (dx * dx + dy * dy >= minD2 || isLast) {
            out.push(valid[i]);
        }
    }

    stroke.normalizedPoints = out;
}

// ─── Step 2.2: Arc-Length Resampling ─────────────────────────────────────────

export const RESAMPLE_SPACING = 0.25; // world units

/**
 * Resample a normalised stroke by arc length, producing `stroke.samples`.
 *
 * @param {object} stroke  Mutated in-place: `stroke.samples` is set.
 */
export function resampleStroke(stroke) {
    const pts = stroke.normalizedPoints;
    if (!pts || pts.length < 2) {
        stroke.samples = pts
            ? pts.map((p, i) => ({ x: p.x, y: p.y, t: i === 0 ? 0 : 1 }))
            : [];
        return;
    }

    const arcLen = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
        const dx = pts[i].x - pts[i - 1].x;
        const dy = pts[i].y - pts[i - 1].y;
        arcLen[i] = arcLen[i - 1] + Math.sqrt(dx * dx + dy * dy);
    }
    const totalLen = arcLen[arcLen.length - 1];

    if (!isFinite(totalLen) || totalLen <= 0) {
        console.warn('[Draw2Function] resampleStroke: degenerate arc length (' + totalLen + ') — emitting endpoint samples only.');
        stroke.samples = [
            { x: pts[0].x, y: pts[0].y, t: 0 },
            { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, t: 1 },
        ];
        return;
    }

    const N = Math.max(1, Math.floor(totalLen / RESAMPLE_SPACING));
    const samples = [];

    let seg = 0;
    for (let i = 0; i <= N; i++) {
        const d = Math.min(i * RESAMPLE_SPACING, totalLen);

        while (seg < pts.length - 2 && arcLen[seg + 1] < d) seg++;

        const segStart = arcLen[seg];
        const segEnd = arcLen[seg + 1];
        const span = segEnd - segStart;

        let x, y;
        if (span < 1e-12) {
            x = pts[seg].x;
            y = pts[seg].y;
        } else {
            const frac = (d - segStart) / span;
            x = pts[seg].x + frac * (pts[seg + 1].x - pts[seg].x);
            y = pts[seg].y + frac * (pts[seg + 1].y - pts[seg].y);
        }

        samples.push({ x, y, t: d / totalLen });
    }

    samples[0] = { x: pts[0].x, y: pts[0].y, t: 0 };
    samples[samples.length - 1] = { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, t: 1 };

    stroke.samples = samples;
}

// ─── Step 2.3: CSV Exact Sample Builder ──────────────────────────────────────

/**
 * Build stroke.samples directly from the original CSV points without any
 * arc-length resampling. Preserves exact CSV coordinates as knots.
 *
 * @param {object} stroke — mutated in-place: stroke.samples is set.
 */
export function buildCSVSamples(stroke) {
    const src = stroke.points;
    const valid = src.filter(p => isFinite(p.x) && isFinite(p.y));

    if (valid.length === 0) {
        stroke.samples = [];
        return;
    }
    if (valid.length === 1) {
        stroke.samples = [{ x: valid[0].x, y: valid[0].y, t: 0 }];
        return;
    }

    const arcLen = new Float64Array(valid.length);
    for (let i = 1; i < valid.length; i++) {
        const dx = valid[i].x - valid[i - 1].x;
        const dy = valid[i].y - valid[i - 1].y;
        arcLen[i] = arcLen[i - 1] + Math.sqrt(dx * dx + dy * dy);
    }
    const totalLen = arcLen[arcLen.length - 1];

    if (!isFinite(totalLen) || totalLen <= 0) {
        stroke.samples = valid.map((p, i) => ({
            x: p.x,
            y: p.y,
            t: i / (valid.length - 1),
        }));
        stroke.samples[0].t = 0;
        stroke.samples[stroke.samples.length - 1].t = 1;
        return;
    }

    const samples = valid.map((p, i) => ({
        x: p.x,
        y: p.y,
        t: arcLen[i] / totalLen,
    }));

    samples[0].t = 0;
    samples[samples.length - 1].t = 1;

    stroke.samples = samples;

    console.log(
        `[Draw2Function] buildCSVSamples: ${samples.length} exact points` +
        `  arc length=${totalLen.toFixed(1)} world units`
    );
}

// ─── Step 3.1b: Centripetal Catmull-Rom Spline ───────────────────────────────

export const CR_ALPHA = 0.5; // 0 = uniform · 0.5 = centripetal · 1 = chordal

/**
 * Evaluate one Catmull-Rom segment via the Barry–Goldman nested-lerp algorithm.
 */
export function evalCatmullRomSeg(p0, p1, p2, p3, t0, t1, t2, t3, t) {
    function lp(a, b, ta, tb, tc) {
        const d = tb - ta;
        if (Math.abs(d) < 1e-12) return { x: a.x, y: a.y };
        const f = (tc - ta) / d;
        return { x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y) };
    }
    const A1 = lp(p0, p1, t0, t1, t), A2 = lp(p1, p2, t1, t2, t), A3 = lp(p2, p3, t2, t3, t);
    const B1 = lp(A1, A2, t0, t2, t), B2 = lp(A2, A3, t1, t3, t);
    return lp(B1, B2, t1, t2, t);
}

/**
 * Fit exact cubic polynomial coefficients from 4 samples at u = 0, 1/3, 2/3, 1.
 */
export function cubicCoeffsFrom4Samples(vals) {
    const us = [0, 1 / 3, 2 / 3, 1];
    const N = 4, cols = 4;
    const A = new Float64Array(N * cols);
    for (let i = 0; i < N; i++) {
        let up = 1;
        for (let j = 0; j < cols; j++) { A[i * cols + j] = up; up *= us[i]; }
    }
    return solveLeastSquares(A, N, cols, vals) || [0, 0, 0, 0];
}

/**
 * Build a centripetal Catmull-Rom spline through the stroke's knots.
 *
 * Sets stroke.spline = {
 *   controlPoints : [{x,y}, …],
 *   tvals         : number[],
 *   segments      : [{ tStart, tEnd, ax [4], ay [4] }]
 * }
 *
 * @param {object} stroke  Mutated in-place.
 */
export function buildCatmullRomSpline(stroke) {
    const pts = stroke.isCSV
        ? stroke.points.filter(p => isFinite(p.x) && isFinite(p.y))
        : (stroke.normalizedPoints || []);

    if (pts.length === 0) { stroke.spline = null; return; }
    if (pts.length === 1) {
        stroke.spline = { controlPoints: pts, tvals: [0], segments: [] };
        return;
    }

    // Centripetal parameter values
    const tvals = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
        const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y;
        tvals[i] = tvals[i - 1] + Math.pow(dx * dx + dy * dy, CR_ALPHA / 2);
    }
    const tMax = tvals[pts.length - 1];
    if (tMax > 1e-12) for (let i = 0; i < pts.length; i++) tvals[i] /= tMax;

    // Phantom endpoints
    const dt0 = tvals[1] - tvals[0] || 0.01;
    const dtN = tvals[pts.length - 1] - tvals[pts.length - 2] || 0.01;
    const ep0 = { x: 2 * pts[0].x - pts[1].x, y: 2 * pts[0].y - pts[1].y };
    const epN = { x: 2 * pts[pts.length - 1].x - pts[pts.length - 2].x, y: 2 * pts[pts.length - 1].y - pts[pts.length - 2].y };

    const extPts = [ep0, ...pts, epN];
    const extT = [tvals[0] - dt0, ...Array.from(tvals), tvals[pts.length - 1] + dtN];

    const US = [0, 1 / 3, 2 / 3, 1];
    const segments = [];

    for (let i = 1; i < extPts.length - 2; i++) {
        const p0 = extPts[i - 1], p1 = extPts[i], p2 = extPts[i + 1], p3 = extPts[i + 2];
        const t0 = extT[i - 1], t1 = extT[i], t2 = extT[i + 1], t3 = extT[i + 2];
        const span = t2 - t1;
        if (span < 1e-12) continue;

        const xs = US.map(u => evalCatmullRomSeg(p0, p1, p2, p3, t0, t1, t2, t3, t1 + u * span).x);
        const ys = US.map(u => evalCatmullRomSeg(p0, p1, p2, p3, t0, t1, t2, t3, t1 + u * span).y);

        segments.push({
            tStart: t1, tEnd: t2,
            ax: cubicCoeffsFrom4Samples(xs),
            ay: cubicCoeffsFrom4Samples(ys),
        });
    }

    stroke.spline = { controlPoints: pts, tvals: Array.from(tvals), segments };
    console.log(
        `[Draw2Function] Catmull-Rom (${stroke.isCSV ? 'CSV' : 'drawn'}):` +
        ` ${pts.length} knots → ${segments.length} cubic segments`
    );
}

/**
 * Sample ~80 evenly-spaced world points from a stroke's spline.
 * Falls back to stroke.points if no spline exists.
 *
 * @param {object} stroke
 * @returns {{x:number, y:number}[]}
 */
export function getWorldPoints(stroke) {
    if (stroke.snapped && stroke.snappedPoints && stroke.snappedPoints.length > 0) {
        return stroke.snappedPoints.filter(p => isFinite(p.x) && isFinite(p.y));
    }

    const TARGET = 80;
    const spline = stroke.spline;

    if (!spline || spline.segments.length === 0) {
        return stroke.points.filter(p => isFinite(p.x) && isFinite(p.y));
    }

    const pts = [];
    const totalSegs = spline.segments.length;
    const stepsPerSeg = Math.max(4, Math.ceil(TARGET / totalSegs));

    for (const seg of spline.segments) {
        for (let i = 0; i <= stepsPerSeg; i++) {
            const u = i / stepsPerSeg;
            pts.push({
                x: evaluatePolynomial(seg.ax, u),
                y: evaluatePolynomial(seg.ay, u),
            });
        }
    }
    return pts;
}

/**
 * Verify the interpolation invariant for a CSV stroke.
 * Logs errors for any knot where spline(t_i) deviates from knot_i by > 1e-4.
 *
 * @param {object} stroke  A CSV stroke with stroke.spline already built.
 */
export function assertSplineInterpolates(stroke) {
    const spline = stroke.spline;
    if (!spline || spline.segments.length === 0) {
        console.warn('[Draw2Function] assertSplineInterpolates: no spline segments — skipping check.');
        return;
    }

    const knots = spline.controlPoints;
    const tvals = spline.tvals;
    const TOL = 1e-4;
    let failures = 0;

    for (let i = 0; i < knots.length; i++) {
        const t = tvals[i];

        let seg = spline.segments.find(s => t >= s.tStart - 1e-9 && t <= s.tEnd + 1e-9);
        if (!seg) {
            seg = t < 0.5 ? spline.segments[0] : spline.segments[spline.segments.length - 1];
        }
        if (!seg) continue;

        const span = seg.tEnd - seg.tStart;
        const u = span > 1e-12 ? (t - seg.tStart) / span : 0;

        const cx = evaluatePolynomial(seg.ax, Math.max(0, Math.min(1, u)));
        const cy = evaluatePolynomial(seg.ay, Math.max(0, Math.min(1, u)));

        const err = Math.hypot(cx - knots[i].x, cy - knots[i].y);

        if (err > TOL) {
            console.error(
                `[Draw2Function] INTERPOLATION INVARIANT VIOLATED at knot ${i}` +
                ` (t=${t.toFixed(4)}):` +
                ` expected (${knots[i].x.toFixed(5)}, ${knots[i].y.toFixed(5)})` +
                ` got (${cx.toFixed(5)}, ${cy.toFixed(5)})` +
                ` err=${err.toExponential(3)}`
            );
            failures++;
        }
    }

    if (failures === 0) {
        console.log(
            `[Draw2Function] assertSplineInterpolates: ✓ all ${knots.length} knots satisfied` +
            ` (tol=${TOL}) — CSV rendering uses interpolation, never regression.`
        );
    } else {
        console.error(
            `[Draw2Function] assertSplineInterpolates: ${failures}/${knots.length} knots FAILED.`
        );
    }
}

// ─── Step 3.3: Curve Classification ──────────────────────────────────────────

export const CLOSED_LOOP_DIST = 1.0;
export const MIN_POINTS_LOOP = 10;
export const MAX_DX_SIGN_CHANGES = 1;

/**
 * Classify a stroke as 'closed', 'function', or 'parametric'.
 * Sets stroke.curveType.
 *
 * @param {object} stroke  Mutated in-place.
 */
export function classifyCurve(stroke) {
    const samples = stroke.samples;
    if (!samples || samples.length < 3) {
        stroke.curveType = 'parametric';
        return;
    }

    const p0 = samples[0];
    const pN = samples[samples.length - 1];
    const endDist = Math.hypot(pN.x - p0.x, pN.y - p0.y);

    const xVals = samples.map(p => p.x);
    const yVals = samples.map(p => p.y);
    const bbox = Math.max(
        Math.max(...xVals) - Math.min(...xVals),
        Math.max(...yVals) - Math.min(...yVals),
        1
    );
    const closedThresh = Math.max(0.5, 0.04 * bbox);
    if (endDist < closedThresh) {
        stroke.curveType = 'closed';
        return;
    }

    let lastSign = 0;
    let signChanges = 0;

    for (let i = 1; i < samples.length; i++) {
        const dx = samples[i].x - samples[i - 1].x;
        const sign = Math.sign(dx);
        if (sign !== 0 && lastSign !== 0 && sign !== lastSign) {
            signChanges++;
            if (signChanges > MAX_DX_SIGN_CHANGES) break;
        }
        if (sign !== 0) lastSign = sign;
    }

    stroke.curveType = signChanges <= MAX_DX_SIGN_CHANGES ? 'function' : 'parametric';
}

// ─── Deprecated: Parametric Polynomial Fitting ───────────────────────────────

export const POLY_MAX_DEGREE_DRAWN = 3;
export const POLY_MAX_DEGREE_CSV = 6;
export const RMSE_THRESHOLD_DRAWN = 0.15;
export const RMSE_THRESHOLD_CSV = 0.005;

/**
 * DEPRECATED — DO NOT USE FOR CSV STROKES.
 * Global least-squares polynomial regression (not interpolation).
 * Retained for potential use on hand-drawn strokes only.
 */
export function fitParametricPolynomial(stroke) {
    const samples = stroke.samples;
    const zeroCols = (d) => new Array(d + 1).fill(0);

    if (!samples || samples.length < 2) {
        stroke.parametricFit = { degree: 1, ax: zeroCols(1), ay: zeroCols(1), rmse: Infinity };
        return;
    }

    const isCSV = !!stroke.isCSV;
    const maxDegree = isCSV ? POLY_MAX_DEGREE_CSV : POLY_MAX_DEGREE_DRAWN;
    const threshold = isCSV ? RMSE_THRESHOLD_CSV : RMSE_THRESHOLD_DRAWN;
    const maxFeasible = Math.min(maxDegree, samples.length - 1);

    let bestFit = null;

    for (let degree = 1; degree <= maxFeasible; degree++) {
        const cols = degree + 1;
        const { A, N } = buildDesignMatrix(samples, degree);
        const xVals = samples.map(s => s.x);
        const yVals = samples.map(s => s.y);

        const ax = solveLeastSquares(A, N, cols, xVals);
        const ay = solveLeastSquares(A, N, cols, yVals);
        if (!ax || !ay) continue;

        const rmse = computeFitRMSE(samples, ax, ay);
        bestFit = { degree, ax, ay, rmse };
        if (isFinite(rmse) && rmse <= threshold) break;
    }

    if (!bestFit) {
        stroke.parametricFit = { degree: 1, ax: zeroCols(1), ay: zeroCols(1), rmse: Infinity };
        console.warn('[Draw2Function] fitParametricPolynomial: solver returned null for all degrees.');
        return;
    }

    stroke.parametricFit = bestFit;

    const tag = isCSV ? 'CSV' : 'drawn';
    console.log(
        `[Draw2Function] fit (${tag}): degree=${bestFit.degree}` +
        `  rmse=${bestFit.rmse.toFixed(6)} world units`
    );
}

// ─── Step 3.2: Equation String Formatting ────────────────────────────────────

export const COEFF_EPSILON = 0.0005;
export const COEFF_DECIMALS = 2;
export const SUPERSCRIPTS = ['', '', '\u00b2', '\u00b3', '\u2074', '\u2075', '\u2076', '\u2077', '\u2078'];

/**
 * Format a number for explicit equation display: rounded to tenths (1 decimal place).
 * Whole numbers show without decimal (e.g. 2 not 2.0).
 */
export function fmtN(v) {
    if (Math.abs(v) < 0.005) return '0';
    const rounded = Math.round(v * 100) / 100;
    return parseFloat(rounded.toFixed(2)).toString();
}

/**
 * Convert a rendered equation string back to a typable form.
 * Reverses unicode substitutions (·, −, ², ³, etc.).
 */
export function eqToTypable(eq, orientation) {
    if (!eq) return '';
    const indep = orientation === 'yx' ? 'y' : 'x';
    return eq
        .replace(/\u00b7/g, '*')
        .replace(/\u2212/g, '-')
        .replace(/\u00b2/g, '^2')
        .replace(/\u00b3/g, '^3')
        .replace(/\u2074/g, '^4')
        .replace(/\u2075/g, '^5')
        .replace(/\u2076/g, '^6')
        .replace(/\u2077/g, '^7')
        .replace(/\u2078/g, '^8')
        .replace(/(sin|cos)\((-?[\d.]+)°\)/g, '$1($2*pi/180)')
        .replace(/\*t/g, '*' + indep)
        .replace(/\bt\b/g, indep)
        .replace(/x\(u\)|y\(u\)/g, '')
        .trim();
}

/**
 * Convert a parametric coefficient array into a readable polynomial string.
 * e.g. [1.5, -0.3, 0, 0.12] → "1.5 - 0.3·t + 0.12·t³"
 */
export function formatPolynomial(varName, coeffs) {
    const terms = [];

    for (let i = 0; i < coeffs.length; i++) {
        const c = coeffs[i];
        if (Math.abs(c) < COEFF_EPSILON) continue;

        const absC = Math.abs(c);
        const sign = c < 0 ? '-' : '+';
        const numStr = parseFloat(absC.toFixed(COEFF_DECIMALS)).toString();

        let term;
        if (i === 0) {
            term = numStr;
        } else if (i === 1) {
            term = numStr + '\u00b7t';
        } else {
            term = numStr + '\u00b7t' + (SUPERSCRIPTS[i] || ('^' + i));
        }
        terms.push({ sign, term, isFirst: terms.length === 0 });
    }

    if (terms.length === 0) return varName + ' = 0';

    let out = varName + ' = ';
    terms.forEach(({ sign, term, isFirst }) => {
        if (isFirst) {
            out += (sign === '-' ? '-' : '') + term;
        } else {
            out += ' ' + sign + ' ' + term;
        }
    });
    return out;
}

/**
 * Generate human-readable equation strings from stroke.spline.
 * Sets stroke.equationStrings = { explicit, x, y, note }.
 */
export function generateEquationStrings(stroke) {
    if (stroke.explicitForm) {
        const spline = stroke.spline;
        let note = '';
        if (spline && spline.segments.length > 0) {
            const midIdx = Math.floor(spline.segments.length / 2);
            const seg = spline.segments[midIdx];
            const ayFlipped = seg.ay.map(c => -c);
            note = formatPolynomial('x(t)', seg.ax) + '\n' + formatPolynomial('y(t)', ayFlipped);
        }
        stroke.equationStrings = { explicit: stroke.explicitForm.eq, x: null, y: null, note };
        return;
    }

    const spline = stroke.spline;
    if (!spline || spline.segments.length === 0) {
        stroke.equationStrings = null;
        return;
    }

    const midIdx = Math.floor(spline.segments.length / 2);
    const seg = spline.segments[midIdx];
    const ayFlipped = seg.ay.map(c => -c);

    const note = spline.segments.length === 1
        ? 't \u2208 [0, 1]'
        : `seg ${midIdx + 1}\u202f/\u202f${spline.segments.length}  \u00b7  t \u2208 [0, 1]`;

    stroke.equationStrings = {
        x: formatPolynomial('x(t)', seg.ax),
        y: formatPolynomial('y(t)', ayFlipped),
        note,
    };
}

// ─── Step 3.2 / B–D: Explicit Form Recognition ───────────────────────────────

const POLYNOMIAL_TYPES = ['line', 'parabola', 'cubic', 'quartic', 'quintic', 'degree-6', 'degree-7', 'degree-8'];

function polynomialDegree(type) {
    return POLYNOMIAL_TYPES.indexOf(type.replace(/-x$/, '')) + 1;
}

/**
 * Attempt to classify a stroke into a named explicit mathematical form.
 * Sets stroke.explicitForm = { type, eq, rmse } or null.
 *
 * Recognition order: horizontal → vertical → line → circle/ellipse → polynomial
 *
 * @param {object} stroke
 */
export function recognizeExplicitForm(stroke) {
    stroke.explicitForm = null;

    // For exact point inputs (manual or CSV), use the original points directly —
    // no spline sampling, which would destroy the exact polynomial relationship.
    // For drawn strokes, use arc-length resampled samples (not 80-point spline oversampling)
    // to avoid spline artifacts distorting the fit.
    const exactInput = !!(stroke.isManualPoints || stroke.isCSV);
    const pts = exactInput
        ? stroke.points.filter(p => isFinite(p.x) && isFinite(p.y))
        : (stroke.samples || []).filter(p => isFinite(p.x) && isFinite(p.y));
    if (pts.length < 2) return;

    const xMin = Math.min(...pts.map(p => p.x));
    const xMax = Math.max(...pts.map(p => p.x));
    const yMin = Math.min(...pts.map(p => p.y));
    const yMax = Math.max(...pts.map(p => p.y));
    const xRange = xMax - xMin;
    const yRange = yMax - yMin;
    // Adaptive thresholds: tighter for lines, looser for poly (drawn strokes are noisy)
    const dataScale = Math.max(xRange, yRange, 0.5);
    const LINE_THRESH = Math.min(0.5, Math.max(0.05, 0.02 * dataScale));
    // Drawn strokes: 8% of data range (hand jitter), exact inputs stay tight
    const POLY_THRESH = exactInput
        ? LINE_THRESH
        : Math.min(2.0, Math.max(0.2, 0.08 * dataScale));

    // ── Step B: Line detection ────────────────────────────────────────────────
    {
        const n = pts.length;
        let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0;
        for (const p of pts) { sumX += p.x; sumY += p.y; sumXX += p.x * p.x; sumXY += p.x * p.y; }
        const denom = n * sumXX - sumX * sumX;

        if (xRange < 0.15 * yRange) {
            const c = pts.reduce((s, p) => s + p.x, 0) / n;
            const rmse = Math.sqrt(pts.reduce((s, p) => s + (p.x - c) ** 2, 0) / n);
            if (rmse < LINE_THRESH) {
                stroke.explicitForm = { type: 'vertical', eq: `x = ${fmtN(c)}`, rmse };
                return;
            }
        }

        if (Math.abs(denom) > 1e-10) {
            const m = (n * sumXY - sumX * sumY) / denom;
            const b = (sumY - m * sumX) / n;
            const rmse = Math.sqrt(pts.reduce((s, p) => s + (p.y - (m * p.x + b)) ** 2, 0) / n);

            if (rmse < LINE_THRESH) {
                if (Math.abs(m) < 0.005) {
                    const c = sumY / n;
                    stroke.explicitForm = { type: 'horizontal', eq: `y = ${fmtN(-c)}`, rmse };
                    return;
                }
                const mDisp = -m;
                const bDisp = -b;
                let eq = `y = ${fmtN(mDisp)}\u00b7x`;
                if (Math.abs(bDisp) >= 0.005) eq += ` ${bDisp >= 0 ? '+' : '\u2212'} ${fmtN(Math.abs(bDisp))}`;
                stroke.explicitForm = { type: 'line', eq, rmse };
                return;
            }
        }
    }

    // ── Step C: Circle & Ellipse detection ───────────────────────────────────
    if (stroke.curveType === 'closed') {
        if (state.numericsFlags?.useFitzgibbon) {
            const conic = fitConicFitzgibbon(pts);
            if (conic) {
                const c = conicCanonicalForm(conic);
                if (c.kind === 'ellipse' && isFinite(c.a) && isFinite(c.b) && c.a > 0.1 && c.b > 0.1) {
                    let totalSqErr = 0;
                    for (const p of pts) {
                        const dx = p.x - c.cx, dy = p.y - c.cy;
                        const ct = Math.cos(-c.theta), st = Math.sin(-c.theta);
                        const xr = ct * dx - st * dy, yr = st * dx + ct * dy;
                        totalSqErr += ((xr / c.a) ** 2 + (yr / c.b) ** 2 - 1) ** 2;
                    }
                    const rmse = Math.sqrt(totalSqErr / pts.length);
                    if (rmse < 0.15) {
                        const isCircle = Math.abs(c.a - c.b) / Math.max(c.a, c.b) < 0.10;
                        // Use the same radius for the displayed and snapped circle.
                        if (isCircle) c.a = c.b = (c.a + c.b) / 2;
                        const cxDisp = c.cx, cyDisp = -c.cy;
                        const xPart = Math.abs(cxDisp) < 0.005 ? 'x'
                            : cxDisp > 0 ? `(x − ${fmtN(cxDisp)})` : `(x + ${fmtN(-cxDisp)})`;
                        const yPart = Math.abs(cyDisp) < 0.005 ? 'y'
                            : cyDisp > 0 ? `(y − ${fmtN(cyDisp)})` : `(y + ${fmtN(-cyDisp)})`;
                        const a2F = fmtN(c.a * c.a), b2F = fmtN(c.b * c.b);
                        // An ellipse is unchanged by 180° rotation. World y points down.
                        const angle = Math.atan2(-Math.sin(c.theta), Math.cos(c.theta));
                        const degrees = ((angle * 180 / Math.PI + 270) % 180) - 90;
                        const t = fmtN(degrees);
                        let eq;
                        if (isCircle) eq = `${xPart}² + ${yPart}² = ${a2F}`;
                        else if (Math.abs(degrees) < 0.05) eq = `${xPart}² / ${a2F} + ${yPart}² / ${b2F} = 1`;
                        else if (Math.abs(degrees) > 89.95) eq = `${xPart}² / ${b2F} + ${yPart}² / ${a2F} = 1`;
                        else eq = `(${xPart}·cos(${t}°) + ${yPart}·sin(${t}°))² / ${a2F} + (−${xPart}·sin(${t}°) + ${yPart}·cos(${t}°))² / ${b2F} = 1`;
                        stroke.explicitForm = { type: isCircle ? 'circle' : 'ellipse', eq, rmse, conic: c };
                        return;
                    }
                }
            }
        }

        // Legacy bbox-heuristic path (axis-aligned only)
        {
            const xMin = Math.min(...pts.map(p => p.x));
            const xMax = Math.max(...pts.map(p => p.x));
            const yMin = Math.min(...pts.map(p => p.y));
            const yMax = Math.max(...pts.map(p => p.y));

            const h = (xMin + xMax) / 2;
            const k = (yMin + yMax) / 2;
            const a = (xMax - xMin) / 2;
            const b = (yMax - yMin) / 2;

            if (a > 0.1 && b > 0.1) {
                // Algebraic distance RMSE (dimensionless, normalized by semi-axes)
                const rmse = Math.sqrt(
                    pts.reduce((s, p) => {
                        const ex = (p.x - h) / a;
                        const ey = (p.y - k) / b;
                        return s + (ex * ex + ey * ey - 1) ** 2;
                    }, 0) / pts.length
                );

                if (rmse < 0.12) {
                    const kDisp = -k; // screen y → math y
                    const hPart = Math.abs(h) < 0.0005 ? 'x' : h > 0 ? `(x − ${fmtN(h)})` : `(x + ${fmtN(-h)})`;
                    const kPart = Math.abs(kDisp) < 0.0005 ? 'y' : kDisp > 0 ? `(y − ${fmtN(kDisp)})` : `(y + ${fmtN(-kDisp)})`;

                    if (Math.abs(a - b) / Math.max(a, b) < 0.15) {
                        const r = (a + b) / 2;
                        stroke.explicitForm = {
                            type: 'circle',
                            eq: `${hPart}² + ${kPart}² = ${fmtN(r * r)}`,
                            rmse,
                        };
                    } else {
                        stroke.explicitForm = {
                            type: 'ellipse',
                            eq: `${hPart}² / ${fmtN(a * a)} + ${kPart}² / ${fmtN(b * b)} = 1`,
                            rmse,
                        };
                    }
                    return;
                }
            }
        }
    }

    // ── Step D: Polynomial explicit fit ──────────────────────────────────────
    if (stroke.curveType === 'function' || stroke.curveType === 'parametric' || exactInput) {
        function tryPolyFit(orientation) {
            const independent = pts.map(p => orientation === 'xy' ? p.x : p.y);
            const dependent = pts.map(p => orientation === 'xy' ? p.y : p.x);
            const n = pts.length;

            // For exact inputs: try degree = n-1 first (exact interpolation).
            // For drawn strokes: max degree 3 with RMSE threshold.
            const maxDeg = exactInput ? Math.min(n - 1, 8) : 3;

            if (state.numericsFlags?.useBIC) {
                const bic = selectDegreeBIC(independent, dependent, maxDeg);
                if (!bic.coeffs) return null;
                const monoCoeffs = chebyshevToMonomial(bic.coeffs);
                const remap = remapChebyshevToMonomialOnX(monoCoeffs, bic.fwd);
                const rmse = Math.sqrt(bic.sse / n);
                return { deg: bic.degree, coeffs: remap, rmse, bicSelected: true };
            }

            const fits = [];
            for (let deg = 1; deg <= maxDeg; deg++) {
                const cols = deg + 1;
                const A = new Float64Array(n * cols);
                for (let i = 0; i < n; i++) {
                    let v = 1;
                    for (let j = 0; j < cols; j++) { A[i * cols + j] = v; v *= independent[i]; }
                }
                const coeffs = solveLeastSquares(A, n, cols, dependent);
                if (!coeffs) continue;

                const rmse = Math.sqrt(
                    dependent.reduce((s, d, i) => {
                        const pred = evaluatePolynomial(coeffs, independent[i]);
                        return s + (pred - d) ** 2;
                    }, 0) / n
                );
                fits.push({ deg, coeffs, rmse });

                if (exactInput && rmse < 1e-6) break;
            }

            if (fits.length === 0) return null;

            if (exactInput) {
                // For exact inputs: pick lowest degree that achieves machine precision
                return fits.find(f => f.rmse < 1e-6) || fits[fits.length - 1];
            }

            // For drawn strokes: prefer lowest degree unless a higher degree reduces
            // RMSE by more than 60% (a very substantial improvement).
            // This keeps hand-drawn parabolas from being promoted to cubic.
            let best = fits[0];
            for (let i = 1; i < fits.length; i++) {
                const improvement = (best.rmse - fits[i].rmse) / best.rmse;
                if (improvement > 0.60) best = fits[i];
            }
            return best.rmse <= POLY_THRESH ? best : null;
        }

        const fitXY = tryPolyFit('xy');
        // For exact inputs: only try yx if xy fails or is clearly worse.
        // This prevents the ambiguous case where both give RMSE≈0 and floating-point
        // noise picks the wrong orientation.
        const xyGood = fitXY && (exactInput ? fitXY.rmse < 1e-6 : (fitXY.bicSelected || fitXY.rmse <= POLY_THRESH));
        const fitYX = xyGood ? null : tryPolyFit('yx');

        const fit = (fitXY && (!fitYX || fitXY.rmse <= fitYX.rmse))
            ? { ...fitXY, orientation: 'xy' }
            : fitYX ? { ...fitYX, orientation: 'yx' } : null;

        // For exact inputs, accept any fit (RMSE should be ~0). For drawn, use threshold.
        // BIC has its own complexity penalty — bypass RMSE gate when it selected the fit.
        const fitThresh = (exactInput || fit?.bicSelected) ? Infinity : POLY_THRESH;
        if (fit && fit.rmse <= fitThresh) {
            const coeffs = fit.coeffs;
            const deg = fit.deg;
            const SUP = ['', '', '\u00b2', '\u00b3', '\u2074', '\u2075', '\u2076', '\u2077', '\u2078'];

            function buildPolyEq(depVar, indepVar, cs, negateCoeffs, negateInput) {
                const display = cs.map((c, i) => {
                    let v = negateCoeffs ? -c : c;
                    if (negateInput && i % 2 === 1) v = -v;
                    return v;
                });

                const terms = [];
                for (let i = deg; i >= 0; i--) {
                    const c = display[i];
                    if (Math.abs(c) < 0.005 && i > 0) continue;
                    const abs = Math.abs(c);
                    const sign = c < 0 ? '\u2212' : '+';
                    const num = fmtN(abs);
                    let term;
                    if (i === 0) term = num;
                    else if (i === 1) term = `${num}\u00b7${indepVar}`;
                    else term = `${num}\u00b7${indepVar}${SUP[i]}`;
                    terms.push({ sign, term, first: terms.length === 0 });
                }

                let eq = `${depVar} = `;
                terms.forEach(({ sign, term, first }) => {
                    eq += first ? (sign === '\u2212' ? '\u2212' : '') + term : ` ${sign} ${term}`;
                });
                return eq;
            }

            const xy = fit.orientation === 'xy';
            const type = POLYNOMIAL_TYPES[deg - 1] + (!xy && deg > 1 ? '-x' : '');
            const eq = xy ? buildPolyEq('y', 'x', coeffs, true, false)
                : buildPolyEq('x', 'y', coeffs, false, true);

            if (deg > 1 || !stroke.explicitForm) {
                stroke.explicitForm = { type, eq, rmse: fit.rmse };
                return;
            }
        }
    }
}

/// ─── Step 4.3: Snapped Point Generation ──────────────────────────────────────

/**
 * Re-fit a polynomial in world space (no display negation).
 * Returns raw coefficients for use in buildSnappedPoints.
 */
export function refitPoly(pts, orientation, deg) {
    const independent = pts.map(p => orientation === 'xy' ? p.x : p.y);
    const dependent = pts.map(p => orientation === 'xy' ? p.y : p.x);
    const n = pts.length;
    const cols = deg + 1;
    const A = new Float64Array(n * cols);
    for (let i = 0; i < n; i++) {
        let v = 1;
        for (let j = 0; j < cols; j++) { A[i * cols + j] = v; v *= independent[i]; }
    }
    return solveLeastSquares(A, n, cols, dependent);
}

/**
 * Given a stroke with explicitForm, generate stroke.snappedPoints —
 * a clean array of {x, y} world-space points sampled from the exact
 * mathematical curve. Sets stroke.snapped = true.
 *
 * @param {object} stroke
 */
export function buildSnappedPoints(stroke) {
    if (!stroke.explicitForm) return;

    const pts = getWorldPoints(stroke);
    if (!pts || pts.length < 2) return;

    const SAMPLES = 200;
    const type = stroke.explicitForm.type;
    const snapped = [];

    if (type === 'horizontal') {
        const c = pts.reduce((s, p) => s + p.y, 0) / pts.length;
        const xMin = Math.min(...pts.map(p => p.x));
        const xMax = Math.max(...pts.map(p => p.x));
        for (let i = 0; i <= SAMPLES; i++) {
            const x = xMin + (i / SAMPLES) * (xMax - xMin);
            snapped.push({ x, y: c });
        }

    } else if (type === 'vertical') {
        const c = pts.reduce((s, p) => s + p.x, 0) / pts.length;
        const yMin = Math.min(...pts.map(p => p.y));
        const yMax = Math.max(...pts.map(p => p.y));
        for (let i = 0; i <= SAMPLES; i++) {
            const y = yMin + (i / SAMPLES) * (yMax - yMin);
            snapped.push({ x: c, y });
        }

    } else if (polynomialDegree(type) && !type.endsWith('-x')) {
        // xy orientation: y = f(x)
        const srcPts = (stroke.isManualPoints || stroke.isCSV)
            ? stroke.points.filter(p => isFinite(p.x) && isFinite(p.y))
            : pts;
        const xMin = Math.min(...srcPts.map(p => p.x));
        const xMax = Math.max(...srcPts.map(p => p.x));
        const deg = polynomialDegree(type);
        const coeffs = refitPoly(srcPts, 'xy', deg);
        if (!coeffs) return;
        for (let i = 0; i <= SAMPLES; i++) {
            const x = xMin + (i / SAMPLES) * (xMax - xMin);
            snapped.push({ x, y: evaluatePolynomial(coeffs, x) });
        }

    } else if (polynomialDegree(type) && type.endsWith('-x')) {
        // yx orientation: x = f(y)
        const srcPts = (stroke.isManualPoints || stroke.isCSV)
            ? stroke.points.filter(p => isFinite(p.x) && isFinite(p.y))
            : pts;
        const yMin = Math.min(...srcPts.map(p => p.y));
        const yMax = Math.max(...srcPts.map(p => p.y));
        const deg = polynomialDegree(type);
        const coeffs = refitPoly(srcPts, 'yx', deg);
        if (!coeffs) return;
        for (let i = 0; i <= SAMPLES; i++) {
            const y = yMin + (i / SAMPLES) * (yMax - yMin);
            snapped.push({ x: evaluatePolynomial(coeffs, y), y });
        }

    } else if (type === 'circle' || type === 'ellipse') {
        const conic = stroke.explicitForm.conic;
        if (conic && isFinite(conic.theta)) {
            const ct = Math.cos(conic.theta), st = Math.sin(conic.theta);
            for (let i = 0; i <= SAMPLES; i++) {
                const ang = (i / SAMPLES) * Math.PI * 2;
                const xr = conic.a * Math.cos(ang), yr = conic.b * Math.sin(ang);
                snapped.push({ x: conic.cx + ct * xr - st * yr, y: conic.cy + st * xr + ct * yr });
            }
        } else {
            // Legacy axis-aligned path
            const xMin = Math.min(...pts.map(p => p.x));
            const xMax = Math.max(...pts.map(p => p.x));
            const yMin = Math.min(...pts.map(p => p.y));
            const yMax = Math.max(...pts.map(p => p.y));
            const h = (xMin + xMax) / 2, k = (yMin + yMax) / 2;
            const a = (xMax - xMin) / 2, b = (yMax - yMin) / 2;
            for (let i = 0; i <= SAMPLES; i++) {
                const angle = (i / SAMPLES) * Math.PI * 2;
                snapped.push({ x: h + a * Math.cos(angle), y: k + b * Math.sin(angle) });
            }
        }
    } else if (type === 'plotted') {
        // For plotted functions, the samples are already the exact mathematical points.
        for (const p of stroke.points) {
            snapped.push({ x: p.x, y: p.y });
        }
    }

    if (snapped.length > 0) {
        stroke.snappedPoints = snapped;
        stroke.snapped = true;
    }
}

// ─── Key Points ───────────────────────────────────────────────────────────────

/**
 * Compute key mathematical points for a recognized stroke.
 * Returns an array of { x, y, label } in world space.
 * Caller must supply viewport bounds (cssW, cssH) and worldToScreen for filtering.
 *
 * @param {object} stroke
 * @param {function} worldToScreen  (wx, wy) → { x, y }
 * @param {number}   W              canvas CSS width
 * @param {number}   H              canvas CSS height
 * @returns {{ x:number, y:number, label:string }[]}
 */
export function computeKeyPoints(stroke, worldToScreen, W, H) {
    if (!stroke.explicitForm || !stroke.snapped) return [];

    const type = stroke.explicitForm.type;
    const pts = getWorldPoints(stroke);
    if (!pts || pts.length < 2) return [];

    function inViewport(wx, wy) {
        const s = worldToScreen(wx, wy);
        return s.x >= 0 && s.x <= W && s.y >= 0 && s.y <= H;
    }

    const results = [];

    function findIntercepts(coeffsXY, sideways = false) {
        const values = pts.map(p => sideways ? p.y : p.x);
        const xMinD = Math.min(...values), xMaxD = Math.max(...values);
        const tolerance = 1e-8 * Math.max(1, xMaxD - xMinD);
        function addRoot(value) {
            if (!Number.isFinite(value) || value < xMinD - tolerance || value > xMaxD + tolerance) return;
            const root = Math.max(xMinD, Math.min(xMaxD, value));
            results.push(sideways ? { x: 0, y: root, label: 'y-intercept' }
                : { x: root, y: 0, label: 'x-intercept' });
        }

        if (state.numericsFlags?.useCompanionRoots) {
            const roots = polyRoots(coeffsXY);
            for (const r of roots) {
                if (Math.abs(r.im) <= 1e-6) addRoot(r.re);
            }
            // Keep the legacy search as a fallback for an unconverged block.
            if (roots.every(r => Number.isFinite(r.re) && Number.isFinite(r.im))) return;
        }

        const deg = coeffsXY.length - 1;
        if (deg === 1) {
            addRoot(-coeffsXY[0] / coeffsXY[1]);
        } else if (deg === 2) {
            const [a0, a1, a2] = coeffsXY;
            const disc = a1 * a1 - 4 * a2 * a0;
            if (disc >= 0) {
                const sq = Math.sqrt(disc);
                addRoot((-a1 + sq) / (2 * a2));
                addRoot((-a1 - sq) / (2 * a2));
            }
        } else {
            const xMin = xMinD, xMax = xMaxD;
            const STEPS = 500;
            let prevY = evaluatePolynomial(coeffsXY, xMin);
            for (let i = 1; i <= STEPS; i++) {
                const x = xMin + (i / STEPS) * (xMax - xMin);
                const y = evaluatePolynomial(coeffsXY, x);
                if (isFinite(prevY) && isFinite(y) && Math.sign(prevY) !== Math.sign(y)) {
                    let lo = x - (xMax - xMin) / STEPS, hi = x;
                    for (let j = 0; j < 30; j++) {
                        const mid = (lo + hi) / 2;
                        const midY = evaluatePolynomial(coeffsXY, mid);
                        if (Math.sign(midY) === Math.sign(prevY)) lo = mid; else hi = mid;
                    }
                    addRoot((lo + hi) / 2);
                }
                prevY = y;
            }
        }
    }

    function addYIntercept(coeffsXY) {
        const worldY = coeffsXY[0];
        if (isFinite(worldY)) results.push({ x: 0, y: worldY, label: 'y-intercept' });
    }

    function findExtrema(coeffsXY) {
        const deg = coeffsXY.length - 1;
        if (deg < 2) return;
        const deriv = coeffsXY.slice(1).map((c, i) => c * (i + 1));
        const xMin = Math.min(...pts.map(p => p.x));
        const xMax = Math.max(...pts.map(p => p.x));

        if (deriv.length === 2) {
            const x = -deriv[0] / deriv[1];
            if (isFinite(x) && x >= xMin - 0.5 && x <= xMax + 0.5) {
                const y = evaluatePolynomial(coeffsXY, x);
                if (isFinite(y)) {
                    const label = deriv[1] > 0 ? 'maximum' : 'minimum';
                    results.push({ x, y, label });
                }
            }
        } else {
            const STEPS = 500;
            let prevD = evaluatePolynomial(deriv, xMin);
            for (let i = 1; i <= STEPS; i++) {
                const x = xMin + (i / STEPS) * (xMax - xMin);
                const d = evaluatePolynomial(deriv, x);
                if (isFinite(prevD) && isFinite(d) && Math.sign(prevD) !== Math.sign(d)) {
                    let lo = x - (xMax - xMin) / STEPS, hi = x;
                    for (let j = 0; j < 30; j++) {
                        const mid = (lo + hi) / 2;
                        const midD = evaluatePolynomial(deriv, mid);
                        if (Math.sign(midD) === Math.sign(prevD)) lo = mid; else hi = mid;
                    }
                    const xStar = (lo + hi) / 2;
                    const yStar = evaluatePolynomial(coeffsXY, xStar);
                    if (isFinite(yStar)) {
                        const secondDeriv = deriv.slice(1).map((c, i) => c * (i + 1));
                        const d2 = evaluatePolynomial(secondDeriv, xStar);
                        const label = d2 > 0 ? 'maximum' : 'minimum';
                        results.push({ x: xStar, y: yStar, label });
                    }
                }
                prevD = d;
            }
        }
    }

    if (type === 'horizontal') {
        const worldY = pts.reduce((s, p) => s + p.y, 0) / pts.length;
        const xMin = Math.min(...pts.map(p => p.x));
        const xMax = Math.max(...pts.map(p => p.x));
        if (xMin <= 0 && xMax >= 0) results.push({ x: 0, y: worldY, label: 'y-intercept' });
        if (Math.abs(worldY) < 0.05 && xMin <= 0 && xMax >= 0) results.push({ x: 0, y: 0, label: 'x-intercept' });

    } else if (type === 'vertical') {
        const worldX = pts.reduce((s, p) => s + p.x, 0) / pts.length;
        const yMin = Math.min(...pts.map(p => p.y));
        const yMax = Math.max(...pts.map(p => p.y));
        if (yMin <= 0 && yMax >= 0) results.push({ x: worldX, y: 0, label: 'x-intercept' });
        if (Math.abs(worldX) < 0.05 && yMin <= 0 && yMax >= 0) results.push({ x: 0, y: 0, label: 'y-intercept' });

    } else if (polynomialDegree(type) && !type.endsWith('-x')) {
        const deg = polynomialDegree(type);
        const coeffs = refitPoly(pts, 'xy', deg);
        if (!coeffs) return [];
        const xMin = Math.min(...pts.map(p => p.x));
        const xMax = Math.max(...pts.map(p => p.x));
        // A tangent root can fall between samples without a sign change.
        findIntercepts(coeffs);
        if (xMin <= 0 && xMax >= 0) addYIntercept(coeffs);
        if (deg >= 2) findExtrema(coeffs);

    } else if (polynomialDegree(type) && type.endsWith('-x')) {
        const deg = polynomialDegree(type);
        const coeffs = refitPoly(pts, 'yx', deg);
        if (!coeffs) return [];
        const yMin = Math.min(...pts.map(p => p.y));
        const yMax = Math.max(...pts.map(p => p.y));
        if (yMin <= 0 && yMax >= 0) {
            results.push({ x: coeffs[0], y: 0, label: 'x-intercept' });
        }
        findIntercepts(coeffs, true);
        if (deg >= 2) {
            const deriv = coeffs.slice(1).map((c, i) => c * (i + 1));
            const STEPS = 500;
            let prevD = evaluatePolynomial(deriv, yMin);
            for (let i = 1; i <= STEPS; i++) {
                const y = yMin + (i / STEPS) * (yMax - yMin);
                const d = evaluatePolynomial(deriv, y);
                if (isFinite(prevD) && isFinite(d) && Math.sign(prevD) !== Math.sign(d)) {
                    let lo = y - (yMax - yMin) / STEPS, hi = y;
                    for (let j = 0; j < 30; j++) {
                        const mid = (lo + hi) / 2;
                        const midD = evaluatePolynomial(deriv, mid);
                        if (Math.sign(midD) === Math.sign(prevD)) lo = mid; else hi = mid;
                    }
                    const yStar = (lo + hi) / 2;
                    const xStar = evaluatePolynomial(coeffs, yStar);
                    if (isFinite(xStar)) results.push({ x: xStar, y: yStar, label: 'vertex' });
                }
                prevD = d;
            }
        }

    } else if (type === 'circle' || type === 'ellipse') {
        let conic = null;
        if (state.numericsFlags?.useFitzgibbon) {
            const raw = fitConicFitzgibbon(pts);
            if (raw) conic = conicCanonicalForm(raw);
        }
        if (!conic && stroke.explicitForm?.conic) conic = stroke.explicitForm.conic;
        if (conic && conic.kind === 'ellipse' && isFinite(conic.theta) && isFinite(conic.a) && isFinite(conic.b)) {
            const { cx, cy, a, b, theta } = conic;
            const cosT = Math.cos(theta), sinT = Math.sin(theta);

            const evalP = (t) => ({
                x: cx + a * Math.cos(t) * cosT - b * Math.sin(t) * sinT,
                y: cy + a * Math.cos(t) * sinT + b * Math.sin(t) * cosT,
            });

            const tX = Math.atan2(-b * sinT, a * cosT);
            const pXa = evalP(tX), pXb = evalP(tX + Math.PI);
            const left = pXa.x < pXb.x ? pXa : pXb;
            const right = pXa.x < pXb.x ? pXb : pXa;

            const tY = Math.atan2(b * cosT, a * sinT);
            const pYa = evalP(tY), pYb = evalP(tY + Math.PI);
            const top = pYa.y < pYb.y ? pYa : pYb;
            const bot = pYa.y < pYb.y ? pYb : pYa;

            results.push({ x: left.x, y: left.y, label: 'leftmost' });
            results.push({ x: right.x, y: right.y, label: 'rightmost' });
            results.push({ x: top.x, y: top.y, label: 'topmost' });
            results.push({ x: bot.x, y: bot.y, label: 'bottommost' });
            results.push({ x: cx, y: cy, label: 'center' });

            const aQ = (cosT * cosT) / (a * a) + (sinT * sinT) / (b * b);
            const cQ = (sinT * sinT) / (a * a) + (cosT * cosT) / (b * b);
            const bQ = sinT * cosT * (1 / (a * a) - 1 / (b * b));

            const discX = (bQ * cy) ** 2 - aQ * (cQ * cy * cy - 1);
            if (discX >= 0) {
                const sq = Math.sqrt(discX);
                results.push({ x: cx + (bQ * cy + sq) / aQ, y: 0, label: 'x-intercept' });
                results.push({ x: cx + (bQ * cy - sq) / aQ, y: 0, label: 'x-intercept' });
            }
            const discY = (bQ * cx) ** 2 - cQ * (aQ * cx * cx - 1);
            if (discY >= 0) {
                const sq = Math.sqrt(discY);
                results.push({ x: 0, y: cy + (bQ * cx + sq) / cQ, label: 'y-intercept' });
                results.push({ x: 0, y: cy + (bQ * cx - sq) / cQ, label: 'y-intercept' });
            }
        } else {
            const xMin = Math.min(...pts.map(p => p.x));
            const xMax = Math.max(...pts.map(p => p.x));
            const yMin = Math.min(...pts.map(p => p.y));
            const yMax = Math.max(...pts.map(p => p.y));
            const h = (xMin + xMax) / 2;
            const k = (yMin + yMax) / 2;
            const a = (xMax - xMin) / 2;
            const b = (yMax - yMin) / 2;
            results.push({ x: h - a, y: k, label: 'leftmost' });
            results.push({ x: h + a, y: k, label: 'rightmost' });
            results.push({ x: h, y: k - b, label: 'topmost' });
            results.push({ x: h, y: k + b, label: 'bottommost' });
            results.push({ x: h, y: k, label: 'center' });
            const discX = 1 - ((0 - k) / b) ** 2;
            if (discX >= 0) {
                const dx = a * Math.sqrt(discX);
                results.push({ x: h - dx, y: 0, label: 'x-intercept' });
                results.push({ x: h + dx, y: 0, label: 'x-intercept' });
            }
            const discY = 1 - ((0 - h) / a) ** 2;
            if (discY >= 0) {
                const dy = b * Math.sqrt(discY);
                results.push({ x: 0, y: k - dy, label: 'y-intercept' });
                results.push({ x: 0, y: k + dy, label: 'y-intercept' });
            }
        }

    } else if (type === 'plotted') {
        const snPts = stroke.snappedPoints;
        if (snPts && snPts.length > 1) {
            let prevY = snPts[0].y;
            for (let i = 1; i < snPts.length; i++) {
                const cy = snPts[i].y;
                if (isFinite(prevY) && isFinite(cy) && Math.sign(prevY) !== Math.sign(cy)) {
                    const frac = Math.abs(prevY) / (Math.abs(prevY) + Math.abs(cy));
                    const xi = snPts[i - 1].x + frac * (snPts[i].x - snPts[i - 1].x);
                    results.push({ x: xi, y: 0, label: 'x-intercept' });
                }
                prevY = cy;
            }
            let prevX = snPts[0].x;
            for (let i = 1; i < snPts.length; i++) {
                const cx = snPts[i].x;
                if (isFinite(prevX) && isFinite(cx) && Math.sign(prevX) !== Math.sign(cx)) {
                    const frac = Math.abs(prevX) / (Math.abs(prevX) + Math.abs(cx));
                    const yi = snPts[i - 1].y + frac * (snPts[i].y - snPts[i - 1].y);
                    results.push({ x: 0, y: yi, label: 'y-intercept' });
                }
                prevX = cx;
            }
            for (let i = 1; i < snPts.length - 1; i++) {
                const dxPrev = snPts[i].x - snPts[i - 1].x;
                const dxNext = snPts[i + 1].x - snPts[i].x;
                const dyPrev = snPts[i].y - snPts[i - 1].y;
                const dyNext = snPts[i + 1].y - snPts[i].y;
                if (Math.abs(dxPrev) < 1e-9 || Math.abs(dxNext) < 1e-9) continue;
                const slopePrev = dyPrev / dxPrev;
                const slopeNext = dyNext / dxNext;
                if (Math.sign(slopePrev) !== Math.sign(slopeNext)) {
                    const label = slopePrev < 0 ? 'minimum' : 'maximum';
                    results.push({ x: snPts[i].x, y: snPts[i].y, label });
                }
            }
        }
    }

    // Deduplicate: remove points closer than 0.15 world units with the same label
    const deduped = [];
    for (const pt of results) {
        if (!isFinite(pt.x) || !isFinite(pt.y)) continue;
        if (!inViewport(pt.x, pt.y)) continue;
        const tooClose = deduped.some(q =>
            Math.hypot(pt.x - q.x, pt.y - q.y) < 0.15 && pt.label === q.label
        );
        if (!tooClose) deduped.push(pt);
    }

    return deduped;
}

/**
 * Convert monomial-on-rescaled-u coefficients back to monomial-on-original-x.
 * Substitute u = (2x - (lo+hi)) / (hi - lo) and re-expand.
 *
 * Used by tryPolyFit's Chebyshev/BIC path to convert solver output (in u-space)
 * back to the x-space coefficients the rest of math.js expects.
 */
function remapChebyshevToMonomialOnX(monoU, fwd) {
    const u0 = fwd(0), u1 = fwd(1);
    const m = u1 - u0;
    const b = u0;

    const n = monoU.length;
    const out = new Array(n).fill(0);
    const pow = Array.from({ length: n }, () => new Array(n).fill(0));
    pow[0][0] = 1;
    for (let k = 1; k < n; k++) {
        for (let i = 0; i < n - 1; i++) pow[k][i + 1] += pow[k - 1][i] * m;
        for (let i = 0; i < n; i++) pow[k][i] += pow[k - 1][i] * b;
    }
    for (let k = 0; k < n; k++) {
        for (let i = 0; i < n; i++) out[i] += monoU[k] * pow[k][i];
    }
    return out;
}
