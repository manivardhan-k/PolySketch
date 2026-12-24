/**
 * numerics.js — pure linear-algebra primitives for PolySketch.
 *
 * Float64Array I/O. No DOM, no state, no side effects.
 * Used by math.js for fitting and finding intercepts.
 */

const EPS = 1e-12;

/**
 * Solve A·c = b in least-squares sense via Householder QR with back-substitution.
 *
 * Householder reflections avoid squaring the condition number of the input.
 *
 * @param {Float64Array} A    row-major, N × cols
 * @param {number}       N
 * @param {number}       cols
 * @param {Float64Array} b    length N
 * @returns {number[] | null} cols-length coefficient vector, or null if rank-deficient
 */
export function qrSolve(A, N, cols, b) {
    if (N < cols) return null;

    const R = new Float64Array(A);
    const y = new Float64Array(b);

    for (let k = 0; k < cols; k++) {
        let normSq = 0;
        for (let i = k; i < N; i++) normSq += R[i * cols + k] ** 2;
        const norm = Math.sqrt(normSq);
        if (!Number.isFinite(norm) || norm < EPS) return null;

        const sign = R[k * cols + k] >= 0 ? 1 : -1;
        const alpha = -sign * norm;

        const v = new Float64Array(N - k);
        v[0] = R[k * cols + k] - alpha;
        for (let i = 1; i < N - k; i++) v[i] = R[(k + i) * cols + k];

        let vNormSq = 0;
        for (let i = 0; i < v.length; i++) vNormSq += v[i] * v[i];
        // The column norm was already checked. Skipping this reflection on a
        // small, full-rank system leaves nonzero entries below the diagonal.
        if (!Number.isFinite(vNormSq) || vNormSq === 0) return null;

        for (let j = k; j < cols; j++) {
            let dot = 0;
            for (let i = 0; i < v.length; i++) dot += v[i] * R[(k + i) * cols + j];
            const factor = (2 * dot) / vNormSq;
            for (let i = 0; i < v.length; i++) {
                R[(k + i) * cols + j] -= factor * v[i];
            }
        }

        let dotY = 0;
        for (let i = 0; i < v.length; i++) dotY += v[i] * y[k + i];
        const factorY = (2 * dotY) / vNormSq;
        for (let i = 0; i < v.length; i++) y[k + i] -= factorY * v[i];
    }

    const c = new Array(cols);
    for (let i = cols - 1; i >= 0; i--) {
        let s = y[i];
        for (let j = i + 1; j < cols; j++) s -= R[i * cols + j] * c[j];
        const diag = R[i * cols + i];
        if (Math.abs(diag) < EPS) return null;
        c[i] = s / diag;
    }
    return c;
}

/**
 * Map array of x values from [min, max] → [-1, 1].
 * Returns rescaled u array plus forward/inverse maps for evaluation.
 */
export function rescaleToUnit(xs) {
    let lo = Infinity, hi = -Infinity;
    for (const x of xs) { if (x < lo) lo = x; if (x > hi) hi = x; }
    const span = hi - lo;
    if (span < EPS) {
        return { u: xs.map(() => 0), fwd: () => 0, inv: () => lo };
    }
    const fwd = (x) => (2 * (x - lo)) / span - 1;
    const inv = (u) => lo + ((u + 1) * span) / 2;
    return { u: xs.map(fwd), fwd, inv, lo, hi };
}

/**
 * Evaluate Chebyshev T_0..T_degree at u via three-term recurrence.
 * T_0 = 1, T_1 = u, T_{n+1} = 2u·T_n - T_{n-1}.
 */
export function chebyshevBasis(u, degree) {
    const row = new Float64Array(degree + 1);
    if (degree < 0) return row;
    row[0] = 1;
    if (degree >= 1) row[1] = u;
    for (let k = 2; k <= degree; k++) {
        row[k] = 2 * u * row[k - 1] - row[k - 2];
    }
    return row;
}

/**
 * Convert Chebyshev coefficients to monomial coefficients.
 * Builds T_k as monomial vectors and accumulates: P(x) = Σ c_k · T_k(x).
 */
export function chebyshevToMonomial(chebCoeffs) {
    const n = chebCoeffs.length;
    const T = Array.from({ length: n }, () => new Float64Array(n));
    if (n >= 1) T[0][0] = 1;
    if (n >= 2) T[1][1] = 1;
    for (let k = 2; k < n; k++) {
        for (let i = 0; i < n - 1; i++) T[k][i + 1] = 2 * T[k - 1][i];
        for (let i = 0; i < n; i++) T[k][i] -= T[k - 2][i];
    }
    const mono = new Array(n).fill(0);
    for (let k = 0; k < n; k++) {
        for (let i = 0; i < n; i++) mono[i] += chebCoeffs[k] * T[k][i];
    }
    return mono;
}

/**
 * Solve (AᵀA + λI) c = Aᵀb via QR on augmented system.
 * Stable form: stack [A; √λ·I] over [b; 0] and solve as ordinary least-squares.
 *
 * λ = 0 reproduces qrSolve; λ > 0 damps coefficient norm (Tikhonov / ridge).
 */
export function ridgeSolve(A, N, cols, b, lambda) {
    if (lambda <= 0) return qrSolve(A, N, cols, b);

    const sqrtL = Math.sqrt(lambda);
    const augN = N + cols;
    const augA = new Float64Array(augN * cols);
    const augB = new Float64Array(augN);

    for (let i = 0; i < N; i++) {
        for (let j = 0; j < cols; j++) augA[i * cols + j] = A[i * cols + j];
        augB[i] = b[i];
    }
    for (let j = 0; j < cols; j++) {
        augA[(N + j) * cols + j] = sqrtL;
        augB[N + j] = 0;
    }

    return qrSolve(augA, augN, cols, augB);
}

/**
 * Fit polynomial in Chebyshev basis on rescaled domain.
 * Returns { coeffs, fwd, inv } — coeffs in Chebyshev basis on [-1,1].
 * Combine with chebyshevToMonomial only if the original-x monomial form is needed.
 */
export function fitChebyshev(xs, ys, degree) {
    const { u, fwd, inv, lo, hi } = rescaleToUnit(xs);
    const N = xs.length;
    const cols = degree + 1;
    const A = new Float64Array(N * cols);
    for (let i = 0; i < N; i++) {
        const row = chebyshevBasis(u[i], degree);
        for (let j = 0; j < cols; j++) A[i * cols + j] = row[j];
    }
    const coeffs = qrSolve(A, N, cols, Float64Array.from(ys));
    return { coeffs, fwd, inv, lo, hi };
}

/**
 * Find all roots of a polynomial via QR algorithm on its companion matrix.
 * Returns array of { re, im } complex roots. Real roots have im ≈ 0.
 *
 * coeffs[i] = coefficient of x^i. Leading coefficient must be non-zero.
 *
 * If the shifted QR iteration fails to converge within 200·n steps, unconverged
 * roots are padded with { re: NaN, im: NaN }. Callers MUST filter
 * isFinite(r.re) before using results.
 */
export function polyRoots(coeffs) {
    let n = coeffs.length - 1;
    while (n > 0 && Math.abs(coeffs[n]) < EPS) n--;
    if (n <= 0) return [];

    const lead = coeffs[n];
    const a = new Array(n);
    for (let i = 0; i < n; i++) a[i] = -coeffs[i] / lead;

    const C = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 1; i < n; i++) C[i][i - 1] = 1;
    for (let i = 0; i < n; i++) C[i][n - 1] = a[i];

    return qrEigenvalues(C, 200, 1e-12);
}

/**
 * Shifted QR iteration on a real n×n matrix.
 * Returns eigenvalues as { re, im } pairs. Workhorse for polyRoots.
 */
function qrEigenvalues(matrix, maxIter, tol) {
    const n = matrix.length;
    const H = matrix.map(row => row.slice());

    hessenbergReduce(H);

    const eigs = [];
    let p = n;
    let stepsSinceDeflation = 0;

    for (let iter = 0; iter < maxIter * n && p > 0; iter++) {
        if (p === 1) {
            eigs.push({ re: H[0][0], im: 0 });
            break;
        }

        const sub = Math.abs(H[p - 1][p - 2]);
        const diag = Math.abs(H[p - 1][p - 1]) + Math.abs(H[p - 2][p - 2]);
        if (sub < tol * Math.max(diag, 1)) {
            eigs.push({ re: H[p - 1][p - 1], im: 0 });
            p--;
            stepsSinceDeflation = 0;
            continue;
        }

        if (p >= 2) {
            const sub2 = p > 2 ? Math.abs(H[p - 2][p - 3]) : 0;
            const diag2 = Math.abs(H[p - 2][p - 2]) + Math.abs(H[p - 3]?.[p - 3] ?? 0);
            if (sub2 < tol * Math.max(diag2, 1)) {
                const a = H[p - 2][p - 2], b = H[p - 2][p - 1];
                const c = H[p - 1][p - 2], d = H[p - 1][p - 1];
                const tr = a + d, det = a * d - b * c;
                const disc = tr * tr / 4 - det;
                if (disc >= 0) {
                    const sq = Math.sqrt(disc);
                    eigs.push({ re: tr / 2 + sq, im: 0 });
                    eigs.push({ re: tr / 2 - sq, im: 0 });
                } else {
                    const sq = Math.sqrt(-disc);
                    eigs.push({ re: tr / 2, im: sq });
                    eigs.push({ re: tr / 2, im: -sq });
                }
                p -= 2;
                stepsSinceDeflation = 0;
                continue;
            }
        }

        // For x^n − 1 the companion matrix is a permutation. A zero shift
        // cycles forever. Occasionally use a subdiagonal-sized shift to
        // break symmetry if no eigenvalue has separated.
        stepsSinceDeflation++;
        qrStep(H, p, stepsSinceDeflation % 12 === 0);
    }

    while (eigs.length < n) eigs.push({ re: NaN, im: NaN });
    return eigs;
}

function hessenbergReduce(H) {
    const n = H.length;
    for (let k = 0; k < n - 2; k++) {
        let normSq = 0;
        for (let i = k + 1; i < n; i++) normSq += H[i][k] ** 2;
        const norm = Math.sqrt(normSq);
        if (norm < EPS) continue;

        const sign = H[k + 1][k] >= 0 ? 1 : -1;
        const alpha = -sign * norm;
        const v = new Array(n - k - 1).fill(0);
        v[0] = H[k + 1][k] - alpha;
        for (let i = 1; i < v.length; i++) v[i] = H[k + 1 + i][k];

        let vNormSq = 0;
        for (const x of v) vNormSq += x * x;
        if (vNormSq === 0) continue;

        for (let j = k; j < n; j++) {
            let dot = 0;
            for (let i = 0; i < v.length; i++) dot += v[i] * H[k + 1 + i][j];
            const f = (2 * dot) / vNormSq;
            for (let i = 0; i < v.length; i++) H[k + 1 + i][j] -= f * v[i];
        }
        for (let i = 0; i < n; i++) {
            let dot = 0;
            for (let j = 0; j < v.length; j++) dot += v[j] * H[i][k + 1 + j];
            const f = (2 * dot) / vNormSq;
            for (let j = 0; j < v.length; j++) H[i][k + 1 + j] -= f * v[j];
        }
    }
}

// Francis double shift. The trailing 2×2 block supplies both shifts, so a
// complex conjugate pair can separate while all arithmetic stays real.
function qrStep(H, p, exceptional) {
    const d = H[p - 1][p - 1], c = H[p - 1][p - 2];
    const a = H[p - 2][p - 2], b = H[p - 2][p - 1];
    const shift = d + 0.75 * Math.abs(c);
    const sum = exceptional ? 2 * shift : a + d;
    const product = exceptional ? shift * shift : a * d - b * c;

    // Work on the trailing unreduced block only.
    let lo = p - 3;
    while (lo > 0 && Math.abs(H[lo][lo - 1]) > EPS) lo--;
    const x = H[lo][lo], y = H[lo + 1][lo];
    // First column of H² − sum·H + product·I.
    const v = [x * (x - sum) + H[lo][lo + 1] * y + product,
               y * (x + H[lo + 1][lo + 1] - sum), y * H[lo + 2][lo + 1]];

    // Chase the bulge down using Householder reflections on both sides.
    for (let k = lo; k < p - 1; k++) {
        const count = Math.min(3, p - k);
        if (k > lo) {
            for (let i = 0; i < count; i++) v[i] = H[k + i][k - 1];
        }
        const norm = Math.hypot(v[0], v[1], count === 3 ? v[2] : 0);
        if (!norm) continue;
        v[0] += v[0] >= 0 ? norm : -norm;
        const scale = Math.hypot(v[0], v[1], count === 3 ? v[2] : 0);
        for (let i = 0; i < count; i++) v[i] /= scale;
        for (let j = Math.max(k - 1, lo); j < p; j++) {
            let dot = 0;
            for (let i = 0; i < count; i++) dot += v[i] * H[k + i][j];
            for (let i = 0; i < count; i++) H[k + i][j] -= 2 * dot * v[i];
        }
        for (let i = lo; i < Math.min(p, k + count + 1); i++) {
            let dot = 0;
            for (let j = 0; j < count; j++) dot += H[i][k + j] * v[j];
            for (let j = 0; j < count; j++) H[i][k + j] -= 2 * dot * v[j];
        }
    }
}

/**
 * Fitzgibbon, Pilu, Fisher (1999) direct ellipse fit.
 * Solves the generalized eigenvalue problem  S·a = λ·C·a  with constraint 4AC - B² = 1.
 * Returns { A, B, C, D, E, F } coefficients of  Ax² + Bxy + Cy² + Dx + Ey + F = 0.
 *
 * Always returns ellipse (specialised). For general conics use a separate path.
 */
export function fitConicFitzgibbon(pts) {
    if (!pts || pts.length < 6) return null;

    const N = pts.length;
    const D1 = Array.from({ length: N }, () => new Float64Array(3));
    const D2 = Array.from({ length: N }, () => new Float64Array(3));
    for (let i = 0; i < N; i++) {
        const x = pts[i].x, y = pts[i].y;
        D1[i][0] = x * x; D1[i][1] = x * y; D1[i][2] = y * y;
        D2[i][0] = x;     D2[i][1] = y;     D2[i][2] = 1;
    }

    const S1 = matMulATB(D1, D1);
    const S2 = matMulATB(D1, D2);
    const S3 = matMulATB(D2, D2);

    const S3inv = invert3(S3);
    if (!S3inv) return null;

    const T = matMulNeg(S3inv, transpose(S2));
    const M = matAdd(S1, matMul(S2, T));

    const C1inv = [[0, 0, 0.5], [0, -1, 0], [0.5, 0, 0]];
    const M2 = matMul(C1inv, M);

    const eigs = qrEigenvalues(M2, 200, 1e-12);

    let bestA1 = null;
    for (const e of eigs) {
        if (Math.abs(e.im) > 1e-6) continue;
        const a1 = nullVector3(matSubScalar(M2, e.re));
        if (!a1) continue;
        const cond = 4 * a1[0] * a1[2] - a1[1] * a1[1];
        if (cond > 0) { bestA1 = a1; break; }
    }
    if (!bestA1) return null;

    const a2 = matVec(T, bestA1);
    return { A: bestA1[0], B: bestA1[1], C: bestA1[2], D: a2[0], E: a2[1], F: a2[2] };
}

/**
 * Convert  Ax² + Bxy + Cy² + Dx + Ey + F = 0  to canonical ellipse parameters.
 * Returns { kind: 'ellipse', cx, cy, a, b, theta }.
 */
export function conicCanonicalForm(conic) {
    const { A, B, C, D, E, F } = conic;
    const disc = B * B - 4 * A * C;
    let kind = 'ellipse';
    if (Math.abs(disc) < 1e-10) kind = 'parabola';
    else if (disc > 0) kind = 'hyperbola';

    const det = 4 * A * C - B * B;
    const cx = (B * E - 2 * C * D) / det;
    const cy = (B * D - 2 * A * E) / det;

    const Fp = A * cx * cx + B * cx * cy + C * cy * cy + D * cx + E * cy + F;

    // det of 3×3 matrix M = [[A, B/2, D/2],[B/2, C, E/2],[D/2, E/2, F]]
    const det33 = A * (C * F - (E / 2) ** 2)
                - (B / 2) * ((B / 2) * F - (E / 2) * (D / 2))
                + (D / 2) * ((B / 2) * (E / 2) - C * (D / 2));
    // det of 2×2 quadratic part
    const det22 = A * C - (B / 2) ** 2;
    // eigenvalues of [[A, B/2],[B/2, C]]
    const tr2 = A + C;
    const inside = (A - C) ** 2 + B * B;
    const sqI = Math.sqrt(inside);
    const l1 = (tr2 + sqI) / 2;
    const l2 = (tr2 - sqI) / 2;
    // l1 >= l2; smaller eigenvalue → larger semi-axis
    const sA = Math.sqrt(-det33 / (l1 * det22));  // semi-axis aligned with l1 eigenvec
    const sB = Math.sqrt(-det33 / (l2 * det22));  // semi-axis aligned with l2 eigenvec
    // theta0 = angle of l1 eigenvector (direction where quadratic form is largest)
    const theta0 = 0.5 * Math.atan2(B, A - C);
    // Assign a = major (larger), b = minor; adjust theta to point along major axis
    const a = sA < sB ? sB : sA;
    const b = sA < sB ? sA : sB;
    const theta = sA < sB ? theta0 + Math.PI / 2 : theta0;

    return { kind, cx, cy, a, b, theta, Fp };
}

// ─── Tiny 3x3 matrix helpers ──────────────────────────────────────────────────

function matMulATB(A, B) {
    const r = A[0].length, c = B[0].length, n = A.length;
    const out = Array.from({ length: r }, () => new Array(c).fill(0));
    for (let i = 0; i < r; i++)
        for (let j = 0; j < c; j++) {
            let s = 0;
            for (let k = 0; k < n; k++) s += A[k][i] * B[k][j];
            out[i][j] = s;
        }
    return out;
}
function matMul(A, B) {
    const r = A.length, c = B[0].length, n = B.length;
    const out = Array.from({ length: r }, () => new Array(c).fill(0));
    for (let i = 0; i < r; i++)
        for (let j = 0; j < c; j++) {
            let s = 0;
            for (let k = 0; k < n; k++) s += A[i][k] * B[k][j];
            out[i][j] = s;
        }
    return out;
}
function matMulNeg(A, B) {
    const M = matMul(A, B);
    return M.map(row => row.map(v => -v));
}
function matAdd(A, B) {
    return A.map((row, i) => row.map((v, j) => v + B[i][j]));
}
function matSubScalar(A, s) {
    return A.map((row, i) => row.map((v, j) => i === j ? v - s : v));
}
function transpose(A) {
    const r = A.length, c = A[0].length;
    const out = Array.from({ length: c }, () => new Array(r));
    for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) out[j][i] = A[i][j];
    return out;
}
function matVec(A, v) {
    return A.map(row => row.reduce((s, x, j) => s + x * v[j], 0));
}
function invert3(M) {
    const [a,b,c] = M[0], [d,e,f] = M[1], [g,h,i] = M[2];
    const det = a*(e*i - f*h) - b*(d*i - f*g) + c*(d*h - e*g);
    if (Math.abs(det) < EPS) return null;
    const inv = 1 / det;
    return [
        [(e*i - f*h)*inv, (c*h - b*i)*inv, (b*f - c*e)*inv],
        [(f*g - d*i)*inv, (a*i - c*g)*inv, (c*d - a*f)*inv],
        [(d*h - e*g)*inv, (b*g - a*h)*inv, (a*e - b*d)*inv],
    ];
}
function nullVector3(M) {
    const r0 = M[0].slice(), r1 = M[1].slice(), r2 = M[2].slice();
    const rows = [r0, r1, r2];
    for (let col = 0; col < 2; col++) {
        let piv = col;
        for (let r = col + 1; r < 3; r++) if (Math.abs(rows[r][col]) > Math.abs(rows[piv][col])) piv = r;
        if (Math.abs(rows[piv][col]) < EPS) continue;
        [rows[col], rows[piv]] = [rows[piv], rows[col]];
        for (let r = 0; r < 3; r++) {
            if (r === col) continue;
            const f = rows[r][col] / rows[col][col];
            for (let k = col; k < 3; k++) rows[r][k] -= f * rows[col][k];
        }
    }
    const v = [0, 0, 1];
    if (Math.abs(rows[1][1]) > EPS) v[1] = -rows[1][2] / rows[1][1];
    if (Math.abs(rows[0][0]) > EPS) v[0] = -(rows[0][1] * v[1] + rows[0][2]) / rows[0][0];
    const norm = Math.hypot(v[0], v[1], v[2]);
    return norm < EPS ? null : v.map(x => x / norm);
}

/**
 * Select polynomial degree by Bayesian Information Criterion (Schwarz 1978).
 * BIC = N·log(σ²) + k·log(N), where σ² is residual variance and k = degree+1.
 *
 * Lower BIC wins. Canonical BIC assumes errors-in-y only — for hand-drawn
 * curves with noise on both axes, BIC may select higher degree than the
 * true generating polynomial. Treat the result as a statistically principled
 * upper bound rather than ground truth.
 *
 * Fits performed in Chebyshev basis on rescaled domain for numerical stability.
 */
export function selectDegreeBIC(xs, ys, maxDegree) {
    const N = xs.length;
    let best = null;

    for (let deg = 1; deg <= Math.min(maxDegree, N - 2); deg++) {
        const { coeffs, fwd } = fitChebyshev(xs, ys, deg);
        if (!coeffs) continue;

        let sse = 0;
        for (let i = 0; i < N; i++) {
            const u = fwd(xs[i]);
            const row = chebyshevBasis(u, deg);
            let pred = 0;
            for (let k = 0; k <= deg; k++) pred += coeffs[k] * row[k];
            const r = ys[i] - pred;
            sse += r * r;
        }
        const sigma2 = Math.max(sse / N, 1e-15);
        const k = deg + 1;
        const bic = N * Math.log(sigma2) + k * Math.log(N);

        if (!best || bic < best.bic) {
            best = { degree: deg, coeffs, bic, sse, fwd };
        }
    }
    return best || { degree: 1, coeffs: null, bic: Infinity, sse: Infinity };
}
