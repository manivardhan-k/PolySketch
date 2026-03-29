/**
 * Draw2Function — app.js
 * Step 1.3: Partial Erase Fix, Initial Scale, Dynamic Grid, Brighter Axes
 *
 * Correctness pass (point collection & parametric form):
 *   FIX-1  normalizeStroke   — filter non-finite source points before processing
 *   FIX-2  resampleStroke    — guard against NaN/zero totalLen
 *   FIX-3  CSV reader        — replace character-based header heuristic with
 *                              parse-first approach; use isFinite(); warn on empty
 *   FIX-4  Drawing pointerdown — isFinite guard on seed world-point
 *   FIX-5  Drawing pointermove — isFinite guard before appending world-point
 */

// ─── State ──────────────────────────────────────────────────────────────────

/** @type {{ color: string, width: number, points: {x:number, y:number}[] }[]} */
let strokes = [];

/** @type {{ color: string, width: number, points: {x:number, y:number}[] } | null} */
let currentStroke = null;

let isDrawing = false;
let activeColor = '#7c3aed';
let brushWidth = 3;

// ─── Viewport State ──────────────────────────────────────────────────────────

let scale = 1;      // zoom multiplier (0.1 – 10)
let xOffset = 0;      // world origin offset in screen px
let yOffset = 0;

// ─── Mode State ──────────────────────────────────────────────────────────────

/** @type {'draw'|'erase'|'pan'} */
let mode = 'draw';

/** @type {'full'|'partial'} */
let eraseMode = 'full';

// Set to true after any meaningful canvas interaction; dismisses hint text permanently.
let hasInteracted = false;

let panStart = null; // { x, y } pointer screen pos at pan start
let panOffsetStart = null; // { x, y } xOffset/yOffset at pan start

// Pinch tracking
let activePointers = new Map(); // pointerId → {x,y}
let lastPinchDist = 0;

// ─── DOM References ──────────────────────────────────────────────────────────

const canvas = document.getElementById('drawing-canvas');
const ctx = canvas.getContext('2d');
const colorPicker = document.getElementById('color-picker');
const colorSwatch = document.getElementById('color-swatch');
const paletteDots = document.querySelectorAll('.palette-dot');
const brushSlider = document.getElementById('brush-size');
const undoBtn = document.getElementById('undo-btn');
const clearBtn = document.getElementById('clear-btn');
const strokeCount = document.getElementById('stroke-count');
const coordsDisplay = document.getElementById('coords-display');
const zoomDisplay = document.getElementById('zoom-display');
const canvasHint = document.getElementById('canvas-hint');

const resizeHandle = document.getElementById('resize-handle');
const leftPaneContainer = document.getElementById('left-pane-container');
const equationList = document.getElementById('equation-list');
const leftPane = document.getElementById('left-pane');
const paneResizer = document.getElementById('pane-resizer');
const toggleBtn = document.getElementById('toggle-left-pane');

const modeDrawBtn = document.getElementById('mode-draw');
const modeEraseBtn = document.getElementById('mode-erase');
const modePanBtn = document.getElementById('mode-pan');
const zoomInBtn = document.getElementById('zoom-in-btn');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomResetBtn = document.getElementById('zoom-reset-btn');
const eraseSubmodeEl = document.getElementById('erase-submode');
const eraseFullBtn = document.getElementById('erase-full');
const erasePartialBtn = document.getElementById('erase-partial');

const csvUploadBtn = document.getElementById('csv-upload-btn');
const csvFileInput = document.getElementById('csv-file-input');

// ─── Canvas Sizing ───────────────────────────────────────────────────────────

function resizeCanvas() {
	const wrapper = canvas.parentElement;
	const dpr = window.devicePixelRatio || 1;

	const w = wrapper.clientWidth;
	const h = wrapper.clientHeight;

	if (canvas.width === Math.floor(w * dpr) && canvas.height === Math.floor(h * dpr)) return;

	// Keep world origin centered when canvas resizes
	const prevW = canvas.width / dpr;
	const prevH = canvas.height / dpr;
	xOffset += (w - prevW) / 2;
	yOffset += (h - prevH) / 2;

	canvas.width = Math.floor(w * dpr);
	canvas.height = Math.floor(h * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

	redraw();
}

// ─── Coordinate Helpers ───────────────────────────────────────────────────────

/** Convert screen coords → world coords */
function screenToWorld(sx, sy) {
	return {
		x: (sx - xOffset) / scale,
		y: (sy - yOffset) / scale,
	};
}

/** Convert world coords → screen coords */
function worldToScreen(wx, wy) {
	return {
		x: wx * scale + xOffset,
		y: wy * scale + yOffset,
	};
}

/**
 * Get pointer position in screen coords relative to canvas.
 * @param {PointerEvent} e
 */
function getScreenPoint(e) {
	const rect = canvas.getBoundingClientRect();
	return {
		x: e.clientX - rect.left,
		y: e.clientY - rect.top,
	};
}

// ─── Axes ────────────────────────────────────────────────────────────────────

/**
 * Pick a "nice" integer tick interval for the given pixels-per-unit scale.
 * Only returns integers: 1, 2, 5, 10, 20, 50, 100, …
 * Targets 60–150 px between labels so they never crowd each other.
 */
function niceTickInterval(pixelsPerUnit) {
	// Steps within each decade. We never go below 1 (integer-only labels).
	const steps = [1, 2, 5];
	for (let exp = 0; exp <= 8; exp++) {
		for (const s of steps) {
			const interval = s * Math.pow(10, exp);
			const px = interval * pixelsPerUnit;
			if (px >= 60 && px <= 150) return interval;
		}
	}
	return 1;
}

/** Width of canvas in CSS pixels */
function cssW() { return canvas.width / (window.devicePixelRatio || 1); }
/** Height of canvas in CSS pixels */
function cssH() { return canvas.height / (window.devicePixelRatio || 1); }

const AXIS_COLOR = 'rgba(255,255,255,0.85)';  // bright white for axis lines
const TICK_COLOR = 'rgba(255,255,255,0.50)';  // slightly dimmer for ticks
const LABEL_COLOR = 'rgba(255,255,255,0.80)';  // near-white for labels
const GRID_COLOR = 'rgba(255,255,255,0.06)';  // very subtle grid fill
const TICK_SMALL = 4;   // half-length minor tick (px)
const TICK_BIG = 7;   // half-length major tick (px)


/**
 * Draw the background grid, aligned to the current tick interval and viewport.
 * Must be called before drawAxes() and strokes.
 */
function drawGrid() {
	const W = cssW();
	const H = cssH();

	const tickInterval = niceTickInterval(scale);

	const worldLeft = screenToWorld(0, 0).x;
	const worldRight = screenToWorld(W, 0).x;
	const worldTop = screenToWorld(0, 0).y;
	const worldBot = screenToWorld(0, H).y;

	ctx.save();
	ctx.strokeStyle = GRID_COLOR;
	ctx.lineWidth = 1;
	ctx.setLineDash([]);

	// Vertical grid lines (aligned to tick interval)
	const startX = Math.ceil(worldLeft / tickInterval) * tickInterval;
	for (let wx = startX; wx <= worldRight + tickInterval; wx += tickInterval) {
		const snapped = Math.round(wx / tickInterval) * tickInterval;
		const sx = worldToScreen(snapped, 0).x;
		if (sx < -1 || sx > W + 1) continue;
		ctx.beginPath();
		ctx.moveTo(sx, 0);
		ctx.lineTo(sx, H);
		ctx.stroke();
	}

	// Horizontal grid lines
	const startY = Math.ceil(worldTop / tickInterval) * tickInterval;
	for (let wy = startY; wy <= worldBot + tickInterval; wy += tickInterval) {
		const snapped = Math.round(wy / tickInterval) * tickInterval;
		const sy = worldToScreen(0, snapped).y;
		if (sy < -1 || sy > H + 1) continue;
		ctx.beginPath();
		ctx.moveTo(0, sy);
		ctx.lineTo(W, sy);
		ctx.stroke();
	}

	ctx.restore();
}

function drawAxes() {
	const W = cssW();
	const H = cssH();

	ctx.save();

	// Integer tick interval — every interval unit gets a tick AND a label
	const tickInterval = niceTickInterval(scale);
	// Longer tick mark every 5 ticks (visual hierarchy without hiding labels)
	const bigEvery = 5;

	const origin = worldToScreen(0, 0);

	// ── Axis lines (bright, 2px) ──
	ctx.lineWidth = 2;
	ctx.strokeStyle = AXIS_COLOR;
	ctx.setLineDash([]);

	ctx.beginPath();
	ctx.moveTo(0, origin.y);
	ctx.lineTo(W, origin.y);
	ctx.stroke();

	ctx.beginPath();
	ctx.moveTo(origin.x, 0);
	ctx.lineTo(origin.x, H);
	ctx.stroke();

	// ── Ticks & labels ──
	const monoFont = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace';
	ctx.font = `11px ${monoFont}`;

	// Visible world bounds (computed fresh every redraw)
	const worldLeft = (0 - xOffset) / scale;
	const worldRight = (W - xOffset) / scale;
	const worldTop = (0 - yOffset) / scale;
	const worldBot = (H - yOffset) / scale;

	// Helper: is this tick value a multiple of bigEvery ticks (for larger mark)?
	function isBigTick(v) {
		return Math.abs(Math.round(v / (tickInterval * bigEvery)) * (tickInterval * bigEvery) - v) < tickInterval * 0.01;
	}

	// ── X ticks (integer positions only) ──
	const startX = Math.ceil(worldLeft / tickInterval) * tickInterval;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'top';

	for (let wx = startX; wx <= worldRight + tickInterval * 0.5; wx += tickInterval) {
		const v = Math.round(wx / tickInterval) * tickInterval; // snap
		if (Math.abs(v) < tickInterval * 0.01) continue;        // skip origin

		const sx = v * scale + xOffset;
		if (sx < -2 || sx > W + 2) continue;

		const big = isBigTick(v);
		const half = big ? TICK_BIG : TICK_SMALL;

		ctx.lineWidth = big ? 2 : 1;
		ctx.strokeStyle = big ? AXIS_COLOR : TICK_COLOR;
		ctx.beginPath();
		ctx.moveTo(sx, origin.y - half);
		ctx.lineTo(sx, origin.y + half);
		ctx.stroke();

		// Label every tick
		ctx.fillStyle = LABEL_COLOR;
		ctx.fillText(formatTickLabel(v), sx, origin.y + half + 4);
	}

	// ── Y ticks (integer positions only, Y increases downward in screen space) ──
	const startY = Math.ceil(worldTop / tickInterval) * tickInterval;
	ctx.textAlign = 'right';
	ctx.textBaseline = 'middle';

	for (let wy = startY; wy <= worldBot + tickInterval * 0.5; wy += tickInterval) {
		const v = Math.round(wy / tickInterval) * tickInterval;
		if (Math.abs(v) < tickInterval * 0.01) continue;

		const sy = v * scale + yOffset;
		if (sy < -2 || sy > H + 2) continue;

		const big = isBigTick(v);
		const half = big ? TICK_BIG : TICK_SMALL;

		ctx.lineWidth = big ? 2 : 1;
		ctx.strokeStyle = big ? AXIS_COLOR : TICK_COLOR;
		ctx.beginPath();
		ctx.moveTo(origin.x - half, sy);
		ctx.lineTo(origin.x + half, sy);
		ctx.stroke();

		// Y label: negate so upward is positive (math convention)
		ctx.fillStyle = LABEL_COLOR;
		ctx.fillText(formatTickLabel(-v), origin.x - half - 5, sy);
	}

	// ── Origin tick cross & "0" label ──
	ctx.fillStyle = LABEL_COLOR;
	ctx.font = `11px ${monoFont}`;
	ctx.textAlign = 'right';
	ctx.textBaseline = 'top';
	ctx.fillText('0', origin.x - 5, origin.y + 4);

	// Origin dot
	ctx.fillStyle = AXIS_COLOR;
	ctx.beginPath();
	ctx.arc(origin.x, origin.y, 3.5, 0, Math.PI * 2);
	ctx.fill();

	ctx.restore();
}

/**
 * Format an integer axis label. Returns clean integers with k/M suffixes for
 * large values. Never shows decimals (niceTickInterval guarantees integer steps).
 */
function formatTickLabel(v) {
	const n = Math.round(v); // enforce integer
	if (n === 0) return '0';
	const abs = Math.abs(n);
	if (abs >= 1000000) return (n / 1000000) + 'M';
	if (abs >= 1000) return (n / 1000) + 'k';
	return String(n);
}


// ─── Drawing ────────────────────────────────────────────────────────────────────

/**
 * Render a single stroke. Points are in world space.
 */
function renderStroke(stroke) {
	ctx.save();

	ctx.translate(xOffset, yOffset);
	ctx.scale(scale, scale);

	ctx.lineWidth = stroke.width / scale;
	ctx.strokeStyle = stroke.color;
	ctx.fillStyle = stroke.color;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';

	if (stroke.points.length < 2) {
		ctx.beginPath();
		ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / (2 * scale), 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
		return;
	}

	ctx.beginPath();
	ctx.moveTo(stroke.points[0].x, stroke.points[0].y);

	for (let i = 1; i < stroke.points.length - 1; i++) {
		const midX = (stroke.points[i].x + stroke.points[i + 1].x) / 2;
		const midY = (stroke.points[i].y + stroke.points[i + 1].y) / 2;
		ctx.quadraticCurveTo(stroke.points[i].x, stroke.points[i].y, midX, midY);
	}

	const last = stroke.points[stroke.points.length - 1];
	ctx.lineTo(last.x, last.y);
	ctx.stroke();

	ctx.restore();
}

/**
 * Render a CSV stroke by evaluating its Catmull-Rom spline segment by segment.
 * This draws the true interpolating curve — guaranteed to pass through every
 * CSV knot — rather than the raw quadratic-Bézier approximation of renderStroke.
 *
 * Invariant: "CSV rendering uses interpolation, never regression."
 *
 * @param {object} stroke  A stroke with stroke.spline set by buildCatmullRomSpline.
 */
function renderSplineCurve(stroke) {
	const spline = stroke.spline;
	if (!spline || spline.segments.length === 0) {
		// Degenerate: fall back to raw-point rendering
		renderStroke(stroke);
		return;
	}

	ctx.save();
	ctx.translate(xOffset, yOffset);
	ctx.scale(scale, scale);
	ctx.lineWidth = stroke.width / scale;
	ctx.strokeStyle = stroke.color;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';

	// March through each cubic segment in 200 sub-steps (smooth at any zoom level)
	const STEPS = 200;
	ctx.beginPath();
	let first = true;
	for (const seg of spline.segments) {
		for (let i = 0; i <= STEPS; i++) {
			const u = i / STEPS;
			const x = evaluatePolynomial(seg.ax, u);
			const y = evaluatePolynomial(seg.ay, u);
			if (first) { ctx.moveTo(x, y); first = false; }
			else ctx.lineTo(x, y);
		}
	}
	ctx.stroke();
	ctx.restore();
}

/**
 * Render the original CSV input points as filled circles on top of the spline.
 * Provides the "raw dots" layer so the user can visually verify every CSV
 * coordinate (including (0,0)) lies exactly on the rendered curve.
 *
 * @param {object} stroke  A CSV stroke; stroke.points holds world-space coords.
 */
function renderCSVDots(stroke) {
	ctx.save();
	ctx.translate(xOffset, yOffset);
	ctx.scale(scale, scale);

	// Draw filled dot at each original CSV point
	const r = 4.5 / scale;  // 4.5 screen-px radius, zoom-independent
	ctx.fillStyle = stroke.color;
	for (const p of stroke.points) {
		if (!isFinite(p.x) || !isFinite(p.y)) continue;
		ctx.beginPath();
		ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
		ctx.fill();
	}

	// White ring outline so dots are visible against any curve colour
	ctx.strokeStyle = 'rgba(255,255,255,0.75)';
	ctx.lineWidth = 1.2 / scale;
	for (const p of stroke.points) {
		if (!isFinite(p.x) || !isFinite(p.y)) continue;
		ctx.beginPath();
		ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
		ctx.stroke();
	}

	ctx.restore();
}

/**
 * Clear and redraw everything in the correct order:
 * 1. Dynamic grid  2. Axes & labels  3. Strokes
 *
 * Rendering dispatch:
 *   CSV strokes  → renderSplineCurve (interpolating spline) + renderCSVDots
 *   Drawn strokes → renderStroke (raw quadratic-Bézier — approximate is fine)
 */
function redraw() {
	ctx.clearRect(0, 0, canvas.width, canvas.height);

	drawGrid();
	drawAxes();

	for (const stroke of strokes) {
		if (stroke.isCSV) {
			renderSplineCurve(stroke);
			renderCSVDots(stroke);
		} else {
			renderStroke(stroke);
		}
	}

	if (currentStroke) {
		renderStroke(currentStroke);
	}
}

// ─── Stroke Management ────────────────────────────────────────────────────────


function updateStrokeCount() {
	const n = strokes.length;
	strokeCount.textContent = n === 0 ? '0 strokes' : n === 1 ? '1 stroke' : `${n} strokes`;
}


// ─── Step 2.1: Stroke Normalization ──────────────────────────────────────────

/**
 * Minimum world-space distance between consecutive normalizedPoints.
 * Points closer than this are discarded (removes near-duplicates and
 * enforces consistent spacing independent of drawing speed).
 * 0.1 world units ≈ 4.5 screen px at the default scale of ~45 px/unit.
 */
const MIN_NORMALIZED_DIST = 0.1; // world units

/**
 * Normalize a completed stroke: produce `stroke.normalizedPoints`, a
 * cleaned world-space copy of `stroke.points` with near-duplicates and
 * redundant points removed.
 *
 * Rules:
 * • Original `points` array is NEVER mutated.
 * • Non-finite points (NaN / ±Infinity) are filtered out before processing.
 * • Iterate in order; accept a point only if it is at least
 *   MIN_NORMALIZED_DIST from the last accepted point.
 * • First and last points are always preserved.
 * • No averaging, reordering, or smoothing — pure discard.
 *
 * @param {object} stroke  A stroke object (mutated: `normalizedPoints` is added).
 */
function normalizeStroke(stroke) {
	const src = stroke.points;
	if (!src || src.length === 0) {
		stroke.normalizedPoints = [];
		return;
	}

	// FIX-1: Remove any non-finite points before the pipeline touches them.
	// A bad coordinate (NaN/Infinity) anywhere in the source array would
	// otherwise propagate silently through every downstream step.
	const valid = src.filter(p => isFinite(p.x) && isFinite(p.y));

	if (valid.length === 0) {
		console.warn('[Draw2Function] normalizeStroke: all source points were non-finite — stroke discarded.');
		stroke.normalizedPoints = [];
		return;
	}

	const minD2 = MIN_NORMALIZED_DIST * MIN_NORMALIZED_DIST;
	const out = [valid[0]]; // always keep first point

	for (let i = 1; i < valid.length - 1; i++) {
		const prev = out[out.length - 1];
		const dx = valid[i].x - prev.x;
		const dy = valid[i].y - prev.y;
		if (dx * dx + dy * dy >= minD2) {
			out.push(valid[i]);
		}
	}

	// Always keep the final endpoint (preserves stroke terminus exactly)
	if (valid.length > 1) {
		out.push(valid[valid.length - 1]);
	}

	stroke.normalizedPoints = out;
}


// ─── Step 2.2: Arc-Length Resampling ─────────────────────────────────────────

/**
 * Target arc-length spacing between consecutive samples (world units).
 * 0.25 world units ≈ 11 px at the default 45 px/unit scale.
 * Deliberately zoom-independent: samples represent geometry, not screen pixels.
 */
const RESAMPLE_SPACING = 0.25; // world units

/**
 * Resample a normalised stroke by arc length, producing `stroke.samples`.
 *
 * 1. Compute cumulative arc-length table over normalizedPoints.
 * 2. Walk target distances d = 0, RESAMPLE_SPACING, 2*RESAMPLE_SPACING, …
 * 3. For each d, locate the spanning segment by binary search, then
 *    linearly interpolate x and y.
 * 4. Assign t = d / totalLength, clamped to [0, 1].
 * 5. Force first sample = exact first point with t=0,
 *    last sample  = exact last  point with t=1.
 *
 * Rules:
 * • normalizedPoints is NEVER mutated.
 * • No smoothing, averaging, or stroke-topology changes.
 * • Output is independent of zoom / pan / scale.
 *
 * @param {object} stroke  Mutated in-place: `stroke.samples` is set.
 */
function resampleStroke(stroke) {
	const pts = stroke.normalizedPoints;
	if (!pts || pts.length < 2) {
		// Degenerate: emit at most the two endpoints we have
		stroke.samples = pts
			? pts.map((p, i) => ({ x: p.x, y: p.y, t: i === 0 ? 0 : 1 }))
			: [];
		return;
	}

	// ── 1. Cumulative arc-length table ──
	const arcLen = new Float64Array(pts.length);
	for (let i = 1; i < pts.length; i++) {
		const dx = pts[i].x - pts[i - 1].x;
		const dy = pts[i].y - pts[i - 1].y;
		arcLen[i] = arcLen[i - 1] + Math.sqrt(dx * dx + dy * dy);
	}
	const totalLen = arcLen[arcLen.length - 1];

	// FIX-2: Guard against a non-finite or zero total arc length.
	// This can happen if normalizedPoints somehow still contains bad coords,
	// or if the stroke is a single degenerate tap where all points coincide.
	// Emit a minimal 2-sample output so downstream steps receive valid arrays.
	if (!isFinite(totalLen) || totalLen <= 0) {
		console.warn('[Draw2Function] resampleStroke: degenerate arc length (' + totalLen + ') — emitting endpoint samples only.');
		stroke.samples = [
			{ x: pts[0].x, y: pts[0].y, t: 0 },
			{ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, t: 1 },
		];
		return;
	}

	// Ensure at least 2 samples even for very short strokes
	const N = Math.max(1, Math.floor(totalLen / RESAMPLE_SPACING));
	const samples = [];

	// ── 2. Walk target distances, interpolate ──
	let seg = 0; // current segment index (arcLen[seg] <= d <= arcLen[seg+1])

	for (let i = 0; i <= N; i++) {
		const d = Math.min(i * RESAMPLE_SPACING, totalLen);

		// Advance segment pointer (linear scan is fine; resampling is dense)
		while (seg < pts.length - 2 && arcLen[seg + 1] < d) seg++;

		const segStart = arcLen[seg];
		const segEnd = arcLen[seg + 1];
		const span = segEnd - segStart;

		let x, y;
		if (span < 1e-12) {
			// Zero-length segment (duplicate points) — use start point
			x = pts[seg].x;
			y = pts[seg].y;
		} else {
			const frac = (d - segStart) / span;
			x = pts[seg].x + frac * (pts[seg + 1].x - pts[seg].x);
			y = pts[seg].y + frac * (pts[seg + 1].y - pts[seg].y);
		}

		samples.push({ x, y, t: d / totalLen });
	}

	// ── 3. Force exact endpoints ──
	samples[0] = { x: pts[0].x, y: pts[0].y, t: 0 };
	samples[samples.length - 1] = { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, t: 1 };

	stroke.samples = samples;
}


// ─── Step 2.3: CSV Exact Sample Builder ──────────────────────────────────────

/**
 * Build stroke.samples directly from the original CSV points without any
 * arc-length resampling.
 *
 * Why this is necessary for CSV strokes
 * ──────────────────────────────────────
 * resampleStroke produces uniformly spaced interpolated positions that sit
 * BETWEEN the original CSV coordinates. When the polynomial fitter minimises
 * RMSE against those interpolated positions it does NOT guarantee the curve
 * passes through the original coordinates — so a parabola defined by exact
 * (x, y) pairs can miss its own defining points.
 *
 * This function assigns each original CSV point its exact arc-length t value
 * and places it verbatim into stroke.samples. The fitter then optimises
 * against the true CSV coordinates, and for a well-chosen degree (handled by
 * adaptive selection with RMSE_THRESHOLD_CSV = 0.005) the residuals collapse
 * to floating-point noise.
 *
 * Rules:
 *   • stroke.points is NEVER mutated.
 *   • Non-finite points are filtered (consistent with normalizeStroke).
 *   • t ∈ [0, 1], monotonically increasing by arc length.
 *   • t[0] = 0 and t[last] = 1 exactly.
 *   • If all points coincide (zero total length) t is distributed uniformly.
 *
 * @param {object} stroke — mutated in-place: stroke.samples is set.
 */
function buildCSVSamples(stroke) {
	const src = stroke.points;

	// Filter to valid finite points — mirrors normalizeStroke's safety check
	const valid = src.filter(p => isFinite(p.x) && isFinite(p.y));

	if (valid.length === 0) {
		stroke.samples = [];
		return;
	}
	if (valid.length === 1) {
		stroke.samples = [{ x: valid[0].x, y: valid[0].y, t: 0 }];
		return;
	}

	// Cumulative arc-length table over the original CSV points
	const arcLen = new Float64Array(valid.length);
	for (let i = 1; i < valid.length; i++) {
		const dx = valid[i].x - valid[i - 1].x;
		const dy = valid[i].y - valid[i - 1].y;
		arcLen[i] = arcLen[i - 1] + Math.sqrt(dx * dx + dy * dy);
	}
	const totalLen = arcLen[arcLen.length - 1];

	// Degenerate: all points coincide — distribute t uniformly so the fitter
	// at least receives a valid, non-NaN t array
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

	// Build samples: each original CSV point at its exact arc-length t value
	const samples = valid.map((p, i) => ({
		x: p.x,
		y: p.y,
		t: arcLen[i] / totalLen,
	}));

	// Force exact endpoint t values to eliminate any floating-point drift
	samples[0].t = 0;
	samples[samples.length - 1].t = 1;

	stroke.samples = samples;

	console.log(
		`[Draw2Function] buildCSVSamples: ${samples.length} exact points` +
		`  arc length=${totalLen.toFixed(4)} world units` +
		`  t[0]=${samples[0].t}  t[last]=${samples[samples.length - 1].t}`
	);
}


// ─── Step 3.1: Parametric Polynomial Fitting ─────────────────────────────────────

/**
 * Degree caps and RMSE thresholds for the adaptive polynomial fitter.
 *
 * Hand-drawn strokes
 * ──────────────────
 *   Max degree : 3 (cubic)
 *     Human gestures contain at most one inflection; cubic is an adequate cap.
 *     Going higher would fit noise, not intent.
 *   RMSE threshold : 0.15 world units  (≈ 6 px at default 40 px/unit scale)
 *     Generous because hand-jitter means we want the simplest model that
 *     captures the shape, not the wobble.
 *
 * CSV strokes
 * ───────────
 *   Max degree : 6 (sextic)
 *     Covers y = x², x³, sin/cos approximations, and multi-peak curves.
 *   RMSE threshold : 0.005 world units  (essentially exact for clean data)
 *     The resampled samples lie exactly on the input curve (piecewise linear
 *     interpolation between CSV points), so a well-chosen degree should
 *     reproduce the data to floating-point precision.
 *
 * Degree selection (both cases):
 *   Try degree 1 → compute RMSE → if RMSE ≤ threshold, accept and stop.
 *   Otherwise try degree 2, 3, …, maxDegree.
 *   If no degree meets the threshold, use the highest degree attempted
 *   (best available fit).
 */
const POLY_MAX_DEGREE_DRAWN = 3;     // cubic cap for hand-drawn strokes
const POLY_MAX_DEGREE_CSV = 6;     // sextic cap for CSV strokes
const RMSE_THRESHOLD_DRAWN = 0.15;  // world units — generous for human jitter
const RMSE_THRESHOLD_CSV = 0.005; // world units — tight for exact numeric data

/**
 * Evaluate a polynomial at parameter value `t` using Horner's method.
 * coeffs[i] is the coefficient of t^i  (coeffs[0] = constant term).
 * Horner is numerically more stable than direct power evaluation.
 *
 * @param {number[]} coeffs
 * @param {number}   t
 * @returns {number}
 */
function evaluatePolynomial(coeffs, t) {
	let val = 0;
	for (let i = coeffs.length - 1; i >= 0; i--) {
		val = val * t + coeffs[i];
	}
	return val;
}

/**
 * Compute the combined 2-D RMSE (world units) between a set of samples and
 * the parametric curve (ax, ay) evaluated at each sample's `t` value.
 *
 *   RMSE = sqrt( mean_i( (x_i − x̂(t_i))² + (y_i − ŷ(t_i))² ) )
 *
 * A value of 0 means the curve passes exactly through every sample.
 *
 * @param {{ x:number, y:number, t:number }[]} samples
 * @param {number[]} ax  — x(t) polynomial coefficients
 * @param {number[]} ay  — y(t) polynomial coefficients
 * @returns {number}
 */
function computeFitRMSE(samples, ax, ay) {
	let sum = 0;
	for (const s of samples) {
		const ex = evaluatePolynomial(ax, s.t) - s.x;
		const ey = evaluatePolynomial(ay, s.t) - s.y;
		sum += ex * ex + ey * ey;
	}
	return Math.sqrt(sum / samples.length);
}

// ─── Step 3.3: Curve Classification ───────────────────────────────────────────
const CLOSED_LOOP_DIST = 1.0;   // world units — max gap between first & last sample
const MIN_POINTS_LOOP = 10;     // minimum samples to qualify as a closed loop
const MAX_DX_SIGN_CHANGES = 1;  // max x-direction reversals to still count as a function

/**
 * Build the N × (degree+1) Vandermonde design matrix A in row-major order.
 * Row i = [1, t_i, t_i², …, t_i^degree].
 *
 * @returns {{ A: Float64Array, N: number, cols: number }}
 */
function buildDesignMatrix(samples, degree) {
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
 * Solve the least-squares normal equations  AᵀA · c = Aᵀb
 * using Gaussian elimination with partial pivoting.
 *
 * Returns an array of `cols` coefficients, or null if the matrix is singular.
 */
function solveLeastSquares(A, N, cols, b) {
	// Build AᵀA (cols×cols) and Aᵀb (cols)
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

	// Build augmented matrix [ATA | ATb]
	const aug = Array.from({ length: cols }, (_, j) => {
		const row = new Float64Array(cols + 1);
		for (let k = 0; k < cols; k++) row[k] = ATA[j * cols + k];
		row[cols] = ATb[j];
		return row;
	});

	// Gaussian elimination with partial pivoting → reduced row echelon form
	for (let col = 0; col < cols; col++) {
		// Find the row with the largest absolute value in this column
		let maxVal = Math.abs(aug[col][col]), maxRow = col;
		for (let r = col + 1; r < cols; r++) {
			if (Math.abs(aug[r][col]) > maxVal) { maxVal = Math.abs(aug[r][col]); maxRow = r; }
		}
		if (maxRow !== col) [aug[col], aug[maxRow]] = [aug[maxRow], aug[col]];
		if (Math.abs(aug[col][col]) < 1e-12) return null; // singular / under-determined

		// Normalise pivot row, then eliminate above and below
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
 * DEPRECATED — DO NOT USE FOR CSV STROKES.
 *
 * This function performs global least-squares polynomial REGRESSION over the
 * t-parameterised sample set. Regression minimises RMSE across ALL samples
 * but does NOT guarantee the fitted curve passes through any individual point.
 * In other words: for CSV input, x(t_i) ≠ x_i and y(t_i) ≠ y_i in general.
 *
 * CSV input MUST use buildCatmullRomSpline instead, which is a piecewise cubic
 * INTERPOLANT satisfying x(t_i) = x_i and y(t_i) = y_i for every knot exactly.
 *
 * This function is retained only for potential use on hand-drawn strokes where
 * approximate regression is acceptable. It is NOT wired into the CSV pipeline.
 *
 * Invariant: "CSV rendering uses interpolation, never regression."
 */
function fitParametricPolynomial(stroke) {
	const samples = stroke.samples;

	// Helper: zero coefficient array of length (d+1)
	const zeroCols = (d) => new Array(d + 1).fill(0);

	// Degenerate: not enough samples to fit anything useful
	if (!samples || samples.length < 2) {
		stroke.parametricFit = { degree: 1, ax: zeroCols(1), ay: zeroCols(1), rmse: Infinity };
		return;
	}

	const isCSV = !!stroke.isCSV;
	const maxDegree = isCSV ? POLY_MAX_DEGREE_CSV : POLY_MAX_DEGREE_DRAWN;
	const threshold = isCSV ? RMSE_THRESHOLD_CSV : RMSE_THRESHOLD_DRAWN;

	// A degree-d polynomial requires at least d+1 samples; cap accordingly.
	const maxFeasible = Math.min(maxDegree, samples.length - 1);

	let bestFit = null; // { degree, ax, ay, rmse } — updated each iteration

	for (let degree = 1; degree <= maxFeasible; degree++) {
		const cols = degree + 1;

		const { A, N } = buildDesignMatrix(samples, degree);
		const xVals = samples.map(s => s.x);
		const yVals = samples.map(s => s.y);

		const ax = solveLeastSquares(A, N, cols, xVals);
		const ay = solveLeastSquares(A, N, cols, yVals);

		// solveLeastSquares returns null for singular / under-determined systems
		if (!ax || !ay) continue;

		const rmse = computeFitRMSE(samples, ax, ay);

		// Always keep the latest successful fit (guarantees bestFit is set even
		// if no degree meets the threshold — we fall back to the highest tried).
		bestFit = { degree, ax, ay, rmse };

		// Accept the lowest degree that satisfies the error budget and stop.
		if (isFinite(rmse) && rmse <= threshold) break;
	}

	// Fallback: every solveLeastSquares call returned null (should be extremely rare)
	if (!bestFit) {
		stroke.parametricFit = { degree: 1, ax: zeroCols(1), ay: zeroCols(1), rmse: Infinity };
		console.warn('[Draw2Function] fitParametricPolynomial: solver returned null for all degrees — using zero coefficients.');
		return;
	}

	stroke.parametricFit = bestFit;

	// ── Verification log ──────────────────────────────────────────────────────
	// Log selected degree, RMSE, and coefficients so they can be inspected in
	// the browser console for every stroke. Leave these in; they are lightweight
	// and invaluable for debugging the fitting pipeline.
	const tag = isCSV ? 'CSV' : 'drawn';
	console.log(
		`[Draw2Function] fit (${tag}): degree=${bestFit.degree}` +
		`  rmse=${bestFit.rmse.toFixed(6)} world units` +
		`\n  x(t): [${bestFit.ax.map(v => v.toFixed(5)).join(', ')}]` +
		`\n  y(t): [${bestFit.ay.map(v => v.toFixed(5)).join(', ')}]`
	);
}

// ─── Step 3.1b: Centripetal Catmull-Rom Spline (replaces regression) ─────────

const CR_ALPHA = 0.5; // 0 = uniform · 0.5 = centripetal · 1 = chordal

/**
 * Evaluate one Catmull-Rom segment via the Barry–Goldman nested-lerp algorithm.
 * p0–p3 are control points; t0–t3 are their centripetal parameter values.
 * t must lie in [t1, t2].
 */
function evalCatmullRomSeg(p0, p1, p2, p3, t0, t1, t2, t3, t) {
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
 * Fit exact cubic polynomial coefficients [a0, a1, a2, a3] such that
 *   a0 + a1·u + a2·u² + a3·u³ = vals[i]  at u = 0, 1/3, 2/3, 1.
 * Delegates to the existing solveLeastSquares — exact (not approximate) for 4×4.
 */
function cubicCoeffsFrom4Samples(vals) {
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
 *   Drawn strokes → knots = stroke.normalizedPoints
 *   CSV strokes   → knots = stroke.points (exact CSV coordinates, already y-inverted)
 *
 * Sets stroke.spline = {
 *   controlPoints : [{x,y}, …],      // N knots the curve passes through exactly
 *   tvals         : number[],         // centripetal t in [0,1] for each knot
 *   segments      : [{
 *     tStart, tEnd,                   // global-t range of this segment
 *     ax [4], ay [4]                  // cubic coefficients in local u ∈ [0,1]
 *   }]
 * }
 *
 * Replaces fitParametricPolynomial.
 */
function buildCatmullRomSpline(stroke) {
	// Choose source knots
	const pts = stroke.isCSV
		? stroke.points.filter(p => isFinite(p.x) && isFinite(p.y))
		: (stroke.normalizedPoints || []);

	if (pts.length === 0) { stroke.spline = null; return; }
	if (pts.length === 1) {
		stroke.spline = { controlPoints: pts, tvals: [0], segments: [] };
		return;
	}

	// ── 1. Centripetal parameter values (knot spacing ∝ dist^0.5) ────────────
	const tvals = new Float64Array(pts.length);
	for (let i = 1; i < pts.length; i++) {
		const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y;
		tvals[i] = tvals[i - 1] + Math.pow(dx * dx + dy * dy, CR_ALPHA / 2);
	}
	const tMax = tvals[pts.length - 1];
	if (tMax > 1e-12) for (let i = 0; i < pts.length; i++) tvals[i] /= tMax;

	// ── 2. Phantom endpoints (reflection across first/last segment) ───────────
	const dt0 = tvals[1] - tvals[0] || 0.01;
	const dtN = tvals[pts.length - 1] - tvals[pts.length - 2] || 0.01;
	const ep0 = { x: 2 * pts[0].x - pts[1].x, y: 2 * pts[0].y - pts[1].y };
	const epN = { x: 2 * pts[pts.length - 1].x - pts[pts.length - 2].x, y: 2 * pts[pts.length - 1].y - pts[pts.length - 2].y };

	const extPts = [ep0, ...pts, epN];
	const extT = [tvals[0] - dt0, ...Array.from(tvals), tvals[pts.length - 1] + dtN];

	// ── 3. Build one exact cubic per knot-interval ────────────────────────────
	const US = [0, 1 / 3, 2 / 3, 1];   // 4 sample points → exact cubic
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
 * Verify the interpolation invariant for a CSV stroke:
 *   For every knot i: ‖spline(t_i) − knot_i‖₂ < 1e-4 world units.
 *
 * Logs a console.error for each violated knot so the failure is immediately
 * visible in DevTools. Logs a success summary when all knots pass.
 *
 * This must be called after buildCatmullRomSpline and is only meaningful for
 * CSV strokes (drawn strokes use approximate rendering intentionally).
 *
 * Invariant: "CSV rendering uses interpolation, never regression."
 *
 * @param {object} stroke  A CSV stroke with stroke.spline already built.
 */
function assertSplineInterpolates(stroke) {
	const spline = stroke.spline;
	if (!spline || spline.segments.length === 0) {
		console.warn('[Draw2Function] assertSplineInterpolates: no spline segments — skipping check.');
		return;
	}

	const knots = spline.controlPoints;
	const tvals = spline.tvals;
	const TOL = 1e-4;  // world units — floating-point noise floor for cubic interpolation
	let failures = 0;

	for (let i = 0; i < knots.length; i++) {
		const t = tvals[i];

		// Locate the segment that owns this t value
		let seg = spline.segments.find(s => t >= s.tStart - 1e-9 && t <= s.tEnd + 1e-9);
		if (!seg) {
			// Boundary knots fall outside all segments — use first or last segment
			seg = t < 0.5 ? spline.segments[0] : spline.segments[spline.segments.length - 1];
		}
		if (!seg) continue;

		// Map global t → local u ∈ [0, 1] within the segment
		const span = seg.tEnd - seg.tStart;
		const u = span > 1e-12 ? (t - seg.tStart) / span : 0;

		// Evaluate the cubic at u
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
			`[Draw2Function] assertSplineInterpolates: ${failures}/${knots.length} knots FAILED.` +
			` Fitting method must be replaced with strict interpolation.`
		);
	}
}

// ─── Step 3.3: Curve Classification ───────────────────────────────────────────

function classifyCurve(stroke) {
	const samples = stroke.samples;
	if (!samples || samples.length < 3) {
		stroke.curveType = "parametric";
		return;
	}

	// --- closed curve detection ---
	const p0 = samples[0];
	const pN = samples[samples.length - 1];
	const dx0 = pN.x - p0.x;
	const dy0 = pN.y - p0.y;
	const endDist = Math.hypot(dx0, dy0);

	if (endDist < CLOSED_LOOP_DIST) {
		stroke.curveType = "closed";
		return;
	}

	// --- function-like detection (vertical line heuristic) ---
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

	if (signChanges <= MAX_DX_SIGN_CHANGES) {
		stroke.curveType = "function";
	} else {
		stroke.curveType = "parametric";
	}
}

// ─── Step 3.2: Equation Strings & Left-Pane Display ─────────────────────────────

/**
 * Convert a parametric coefficient array into a readable polynomial string.
 * e.g. [1.5, -0.3, 0, 0.12] → "1.5 - 0.3·t + 0.12·t³"
 *
 * - Near-zero coefficients (|c| < COEFF_EPSILON) are omitted
 * - Signs are written as " + " / " - " between terms
 * - t^1 is written as "t", t^2 as "t²", t^3 as "t³"
 */
const COEFF_EPSILON = 0.0005; // treat smaller values as zero
const COEFF_DECIMALS = 3;     // decimal places in displayed coefficients
const SUPERSCRIPTS = ['', '', '\u00b2', '\u00b3', '\u2074', '\u2075', '\u2076', '\u2077', '\u2078'];

function formatPolynomial(varName, coeffs) {
	const terms = [];

	for (let i = 0; i < coeffs.length; i++) {
		const c = coeffs[i];
		if (Math.abs(c) < COEFF_EPSILON) continue;

		const absC = Math.abs(c);
		const sign = c < 0 ? '-' : '+';
		const numStr = parseFloat(absC.toFixed(COEFF_DECIMALS)).toString();

		let term;
		if (i === 0) {
			term = numStr;                                      // constant
		} else if (i === 1) {
			term = numStr + '\u00b7t';                           // linear
		} else {
			term = numStr + '\u00b7t' + (SUPERSCRIPTS[i] || ('^' + i));  // quadratic+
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
 * Displays the middle segment as a representative cubic x(u), y(u).
 * Stores stroke.equationStrings = { x, y, note }.
 */
function generateEquationStrings(stroke) {
	const spline = stroke.spline;

	if (!spline || spline.segments.length === 0) {
		stroke.equationStrings = null;
		return;
	}

	// Pick the middle segment as the representative cubic
	const midIdx = Math.floor(spline.segments.length / 2);
	const seg = spline.segments[midIdx];

	// Flip y: world +y is screen-down; math convention is +y up
	const ayFlipped = seg.ay.map(c => -c);

	const note = spline.segments.length === 1
		? 'u \u2208 [0, 1]'
		: `seg ${midIdx + 1}\u202f/\u202f${spline.segments.length}  \u00b7  u \u2208 [0, 1]`;

	stroke.equationStrings = {
		x: formatPolynomial('x(u)', seg.ax),
		y: formatPolynomial('y(u)', ayFlipped),
		note,
	};
}

/**
 * Rebuild the left pane equation list from the current `strokes` array.
 * Creates one card per stroke with color swatch and appropriate text lines.
 * Shows the placeholder illustration when no valid strokes exist.
 */
function renderEquationPanel() {
	// Keep the placeholder element, remove only stroke cards
	const existing = equationList.querySelectorAll('.eq-card');
	existing.forEach(el => el.remove());

	const placeholder = document.getElementById('equation-placeholder');
	let validCount = 0;

	strokes.forEach((stroke, idx) => {
		if (!stroke.equationStrings) return;

		validCount++;

		const card = document.createElement('div');
		card.className = 'eq-card';
		card.setAttribute('data-stroke-index', idx);

		// Colour swatch strip on the left
		const swatch = document.createElement('div');
		swatch.className = 'eq-swatch';
		swatch.style.background = stroke.color || '#7c3aed';
		card.appendChild(swatch);

		// Text block
		const body = document.createElement('div');
		body.className = 'eq-body';

		const xLine = document.createElement('div');
		xLine.className = 'eq-line';
		xLine.textContent = stroke.equationStrings.x;
		body.appendChild(xLine);

		const yLine = document.createElement('div');
		yLine.className = 'eq-line';
		yLine.textContent = stroke.equationStrings.y;
		body.appendChild(yLine);

		if (stroke.equationStrings.note) {
			const noteLine = document.createElement('div');
			noteLine.className = 'eq-line';
			noteLine.style.color = 'var(--text-muted)';
			noteLine.style.fontSize = '0.78rem';
			noteLine.textContent = stroke.equationStrings.note;
			body.appendChild(noteLine);
		}

		card.appendChild(body);
		equationList.appendChild(card);
	});

	if (placeholder) {
		placeholder.style.display = validCount === 0 ? '' : 'none';
	}
}

function updateHint() {
	// Once the user has interacted with the canvas, hide the hint permanently.
	if (hasInteracted) {
		canvasHint.classList.add('hidden');
		return;
	}
	if (strokes.length > 0) {
		canvasHint.classList.add('hidden');
	} else {
		canvasHint.classList.remove('hidden');
	}
}

/** Dismiss the instructional hint text on the first canvas interaction. */
function markInteracted() {
	if (hasInteracted) return;
	hasInteracted = true;
	canvasHint.classList.add('hidden');
}

function updateZoomDisplay() {
	// Display as px/unit at the initial scale being "100%" equivalent
	const initScale = Math.min(cssW(), cssH()) / 20;
	const pct = initScale > 0 ? Math.round((scale / initScale) * 100) : Math.round(scale * 100);
	zoomDisplay.textContent = `${pct}%`;
}

// ─── Zoom ────────────────────────────────────────────────────────────────────

// World-space limits: 2px/unit (zoomed way out) to 250px/unit (zoomed way in).
// At initScale ~45px/unit, this gives roughly 4% – 555% in "init = 100%" terms.
const MIN_SCALE = 2;    // px per world unit — shows ±250 units at typical width
const MAX_SCALE = 250;  // px per world unit — shows individual integers clearly
const ZOOM_STEP = 1.5; // 5% per button press (smoother than 15%)

/**
 * Zoom in/out keeping the visual point at (pivotSX, pivotSY) stable.
 * @param {number} factor  - multiply scale by this value
 * @param {number} pivotSX - pivot X in screen px
 * @param {number} pivotSY - pivot Y in screen px
 */
function applyZoom(factor, pivotSX, pivotSY) {
	const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
	if (newScale === scale) return;

	// Zooming is a canvas interaction — dismiss hint
	markInteracted();

	// Adjust offset so the world point under the pivot stays fixed
	const worldPivot = screenToWorld(pivotSX, pivotSY);

	scale = newScale;

	// new offset: pivot_screen = worldPivot * newScale + offset
	xOffset = pivotSX - worldPivot.x * scale;
	yOffset = pivotSY - worldPivot.y * scale;

	updateZoomDisplay();
	redraw();
}

// ─── Erase Helpers ────────────────────────────────────────────────────────────

/**
 * Return the screen-space distance from point (sx, sy) to a stroke's closest point.
 */
function strokeScreenDistance(stroke, sx, sy) {
	let minD2 = Infinity;
	for (const pt of stroke.points) {
		const { x: px, y: py } = worldToScreen(pt.x, pt.y);
		const d2 = (px - sx) ** 2 + (py - sy) ** 2;
		if (d2 < minD2) minD2 = d2;
	}
	return Math.sqrt(minD2);
}

const ERASE_RADIUS_FULL = 15; // px screen — full-stroke proximity threshold
const ERASE_RADIUS_PARTIAL = 15; // px screen — partial brush radius

/**
 * Full-stroke erase: find and remove the nearest stroke within threshold.
 */
function eraseFullAt(sx, sy) {
	let closest = -1;
	let closestDist = Infinity;
	for (let i = 0; i < strokes.length; i++) {
		const d = strokeScreenDistance(strokes[i], sx, sy);
		if (d < ERASE_RADIUS_FULL && d < closestDist) {
			closestDist = d;
			closest = i;
		}
	}
	if (closest !== -1) {
		strokes.splice(closest, 1);
		strokes.forEach(stroke => {
			generateEquationStrings(stroke); // recalc x(t)/y(t)
		});
		updateStrokeCount();
		updateHint();
		renderEquationPanel();
		redraw();
	}
}

/**
 * Partial erase: split strokes at erased points into contiguous segments.
 *
 * For each stroke, mark points inside the erase radius as "erased".
 * Then collect contiguous runs of NON-erased points — each run becomes
 * a new independent stroke with the same color/width, preserving the
 * original curve shape on both sides of the gap.
 */
function erasePartialAt(sx, sy) {
	const worldRadius = ERASE_RADIUS_PARTIAL / scale;
	const wp = screenToWorld(sx, sy);
	const r2 = worldRadius * worldRadius;

	let changed = false;
	const newStrokes = [];

	for (const stroke of strokes) {
		// Mark each point: true = keep, false = erased
		const keep = stroke.points.map(pt => {
			const dx = pt.x - wp.x;
			const dy = pt.y - wp.y;
			return dx * dx + dy * dy > r2;
		});

		const anyErased = keep.some(k => !k);
		if (!anyErased) {
			// Nothing erased in this stroke — keep as-is
			newStrokes.push(stroke);
			continue;
		}

		changed = true;

		// Split into contiguous groups of kept points
		let segment = [];
		for (let i = 0; i < stroke.points.length; i++) {
			if (keep[i]) {
				segment.push(stroke.points[i]);
			} else {
				if (segment.length >= 1) {
					newStrokes.push({ color: stroke.color, width: stroke.width, points: segment });
				}
				segment = [];
			}
		}
		// Flush last segment
		if (segment.length >= 1) {
			newStrokes.push({ color: stroke.color, width: stroke.width, points: segment });
		}
	}

	if (changed) {
		strokes = newStrokes;
		strokes.forEach(stroke => {
			// Re-run the full geometry pipeline for potentially new segments
			normalizeStroke(stroke);
			resampleStroke(stroke);
			buildCatmullRomSpline(stroke);
			classifyCurve(stroke);                   // Step 3.3: curve classification
			generateEquationStrings(stroke);
		});
		updateStrokeCount();
		updateHint();
		renderEquationPanel();
		redraw();
	}
}

/** Dispatch to the correct erase handler based on current eraseMode */
function eraseAt(sx, sy) {
	if (eraseMode === 'partial') {
		erasePartialAt(sx, sy);
	} else {
		eraseFullAt(sx, sy);
	}
}


// ─── Mode Switching ───────────────────────────────────────────────────────────

function setEraseMode(em) {
	eraseMode = em;
	eraseFullBtn.classList.toggle('active', em === 'full');
	erasePartialBtn.classList.toggle('active', em === 'partial');
	eraseFullBtn.setAttribute('aria-pressed', String(em === 'full'));
	erasePartialBtn.setAttribute('aria-pressed', String(em === 'partial'));

	// Swap cursor class for partial brush
	canvas.classList.remove('mode-erase', 'mode-erase-partial');
	canvas.classList.add(em === 'partial' ? 'mode-erase-partial' : 'mode-erase');
}

function setMode(newMode) {
	mode = newMode;

	// Update button active states
	modeDrawBtn.classList.toggle('active', mode === 'draw');
	modeEraseBtn.classList.toggle('active', mode === 'erase');
	modePanBtn.classList.toggle('active', mode === 'pan');

	modeDrawBtn.setAttribute('aria-pressed', String(mode === 'draw'));
	modeEraseBtn.setAttribute('aria-pressed', String(mode === 'erase'));
	modePanBtn.setAttribute('aria-pressed', String(mode === 'pan'));

	// Show erase sub-mode only in erase mode
	eraseSubmodeEl.classList.toggle('hidden', mode !== 'erase');

	// Canvas cursor class
	canvas.classList.remove('mode-draw', 'mode-erase', 'mode-erase-partial', 'mode-pan');
	if (mode === 'erase') {
		canvas.classList.add(eraseMode === 'partial' ? 'mode-erase-partial' : 'mode-erase');
	} else {
		canvas.classList.add(`mode-${mode}`);
	}

	// Update hint
	const hints = {
		draw: 'Click and drag to draw',
		erase: eraseMode === 'partial' ? 'Drag to brush-erase points' : 'Click a stroke to erase it',
		pan: 'Drag to pan  ·  Scroll to zoom',
	};
	canvasHint.textContent = hints[mode];
	if (strokes.length > 0) canvasHint.classList.add('hidden');
}

// ─── Pointer Events ───────────────────────────────────────────────────────────

canvas.addEventListener('pointerdown', (e) => {
	e.preventDefault();
	canvas.setPointerCapture(e.pointerId);
	activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

	// Any pointer contact counts as a canvas interaction
	markInteracted();

	const sp = getScreenPoint(e);

	if (mode === 'draw') {
		// FIX-4: Guard the seed world-point against non-finite coordinates.
		// screenToWorld divides by scale; if scale were ever 0 the result
		// would be ±Infinity and corrupt the entire stroke.
		const wp = screenToWorld(sp.x, sp.y);
		if (!isFinite(wp.x) || !isFinite(wp.y)) {
			console.warn('[Draw2Function] pointerdown: non-finite world point, ignoring.');
			return;
		}
		isDrawing = true;
		currentStroke = { color: activeColor, width: brushWidth, points: [wp] };
		redraw();
	} else if (mode === 'erase') {
		eraseAt(sp.x, sp.y);
	} else if (mode === 'pan') {
		if (activePointers.size === 1) {
			panStart = sp;
			panOffsetStart = { x: xOffset, y: yOffset };
			canvas.classList.add('panning');
		}
	}
});

canvas.addEventListener('pointermove', (e) => {
	// Always update pointer registry
	if (activePointers.has(e.pointerId)) {
		activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
	}

	const sp = getScreenPoint(e);
	const wp = screenToWorld(sp.x, sp.y);

	// Coords display (in world space, Y inverted for math convention)
	// Only update display if coordinates are valid
	if (isFinite(wp.x) && isFinite(wp.y)) {
		coordsDisplay.textContent = `x: ${wp.x.toFixed(1)}  y: ${(-wp.y).toFixed(1)}`;
	}

	// Pinch-to-zoom (two active pointers)
	if (activePointers.size === 2) {
		e.preventDefault();
		const [a, b] = [...activePointers.values()];
		const dist = Math.hypot(a.x - b.x, a.y - b.y);
		if (lastPinchDist > 0) {
			const factor = dist / lastPinchDist;
			const midX = (a.x + b.x) / 2 - canvas.getBoundingClientRect().left;
			const midY = (a.y + b.y) / 2 - canvas.getBoundingClientRect().top;
			applyZoom(factor, midX, midY);
		}
		lastPinchDist = dist;
		return;
	}
	lastPinchDist = 0;

	if (mode === 'draw' && isDrawing && currentStroke) {
		e.preventDefault();

		// FIX-5: Reject non-finite world points before they can enter the stroke.
		// This prevents a malformed pointer event from injecting NaN/Infinity
		// into the points array and corrupting every downstream step.
		if (!isFinite(wp.x) || !isFinite(wp.y)) return;

		const last = currentStroke.points[currentStroke.points.length - 1];
		const dx = wp.x - last.x;
		const dy = wp.y - last.y;
		// Threshold in world space: ~1.5px at current scale
		if (dx * dx + dy * dy < (1.5 / scale) ** 2) return;
		currentStroke.points.push(wp);
		redraw();
	} else if (mode === 'erase' && activePointers.has(e.pointerId)) {
		e.preventDefault();
		eraseAt(sp.x, sp.y);
	} else if (mode === 'pan' && panStart && activePointers.size === 1) {
		e.preventDefault();
		xOffset = panOffsetStart.x + (sp.x - panStart.x);
		yOffset = panOffsetStart.y + (sp.y - panStart.y);
		redraw();
	}
});

canvas.addEventListener('pointerup', (e) => {
	activePointers.delete(e.pointerId);
	lastPinchDist = 0;

	if (mode === 'draw' && isDrawing) {
		isDrawing = false;
		if (currentStroke && currentStroke.points.length >= 1) {
			// ── Endpoint rounding for hand-drawn strokes ──────────────────────
			// Round the first and last collected world-points to 0.1 world units
			// before the pipeline runs. This snaps endpoints to a coarse grid,
			// treating near-identical start/end positions as the same point and
			// reducing sensitivity to hand-jitter at stroke boundaries.
			// Interior points are deliberately NOT rounded — shape is preserved.
			const rawPts = currentStroke.points;
			const snap = (v) => Math.round(v * 10) / 10;
			rawPts[0] = { x: snap(rawPts[0].x), y: snap(rawPts[0].y) };
			if (rawPts.length >= 2) {
				const li = rawPts.length - 1;
				rawPts[li] = { x: snap(rawPts[li].x), y: snap(rawPts[li].y) };
			}
			console.log(
				`[Draw2Function] drawn endpoints (rounded): start=(${rawPts[0].x}, ${rawPts[0].y})` +
				(rawPts.length >= 2 ? `  end=(${rawPts[rawPts.length - 1].x}, ${rawPts[rawPts.length - 1].y})` : '')
			);

			normalizeStroke(currentStroke);          // Step 2.1: remove near-duplicates
			resampleStroke(currentStroke);            // Step 2.2: uniform arc-length samples
			buildCatmullRomSpline(currentStroke);     // Step 3.1: centripetal Catmull-Rom spline
			classifyCurve(currentStroke);             // Step 3.3: curve classification
			generateEquationStrings(currentStroke);   // Step 3.2: format equation strings
			strokes.push(currentStroke);
		}
		currentStroke = null;
		updateStrokeCount();
		updateHint();
		renderEquationPanel();                      // Step 3.2: update left pane
		redraw();
	} else if (mode === 'pan') {
		if (activePointers.size === 0) {
			panStart = null;
			panOffsetStart = null;
			canvas.classList.remove('panning');
		}
	}
});

canvas.addEventListener('pointercancel', (e) => {
	activePointers.delete(e.pointerId);
	lastPinchDist = 0;
	isDrawing = false;
	currentStroke = null;
	panStart = null;
	panOffsetStart = null;
	canvas.classList.remove('panning');
	redraw();
});

canvas.addEventListener('pointerleave', (e) => {
	if (!isDrawing && !panStart) coordsDisplay.textContent = '';
});

// ─── Wheel Zoom ───────────────────────────────────────────────────────────────

canvas.addEventListener('wheel', (e) => {
	e.preventDefault();
	const sp = getScreenPoint(e);

	// Normalise delta: deltaMode 0 = px, 1 = lines (~16px), 2 = pages (~600px)
	const modeScale = e.deltaMode === 2 ? 600 : e.deltaMode === 1 ? 16 : 1;
	const delta = e.deltaY * modeScale;

	// Exponential zoom: each pixel of scroll = 1.5% scale change
	// Clamp raw factor to ±10% per wheel event to prevent jumps
	const rawFactor = Math.exp(-delta * 0.015);
	const factor = Math.min(1.10, Math.max(1 / 1.10, rawFactor));

	applyZoom(factor, sp.x, sp.y);
}, { passive: false });

// ─── Color Helpers ────────────────────────────────────────────────────────────

function setActiveColor(hex) {
	activeColor = hex;
	colorSwatch.style.background = hex;
	colorPicker.value = hex;
	paletteDots.forEach(dot => {
		dot.classList.toggle('active', dot.dataset.color === hex);
	});
}

// ─── Controls ────────────────────────────────────────────────────────────────

colorSwatch.addEventListener('click', () => colorPicker.click());
colorPicker.addEventListener('input', (e) => setActiveColor(e.target.value));
paletteDots.forEach(dot => dot.addEventListener('click', () => setActiveColor(dot.dataset.color)));
brushSlider.addEventListener('input', (e) => { brushWidth = Number(e.target.value); });

modeDrawBtn.addEventListener('click', () => setMode('draw'));
modeEraseBtn.addEventListener('click', () => setMode('erase'));
modePanBtn.addEventListener('click', () => setMode('pan'));

eraseFullBtn.addEventListener('click', () => setEraseMode('full'));
erasePartialBtn.addEventListener('click', () => setEraseMode('partial'));

zoomInBtn.addEventListener('click', () => applyZoom(ZOOM_STEP, cssW() / 2, cssH() / 2));
zoomOutBtn.addEventListener('click', () => applyZoom(1 / ZOOM_STEP, cssW() / 2, cssH() / 2));
zoomResetBtn.addEventListener('click', () => {
	// Restore initial scale (same formula as init)
	scale = Math.min(cssW(), cssH()) / 20;
	xOffset = cssW() / 2;
	yOffset = cssH() / 2;
	updateZoomDisplay();
	redraw();
});

undoBtn.addEventListener('click', () => {
	if (strokes.length === 0) return;
	strokes.pop();
	updateStrokeCount();
	updateHint();
	renderEquationPanel();   // Step 3.2
	redraw();
});

clearBtn.addEventListener('click', () => {
	if (strokes.length === 0 && !currentStroke) return;
	strokes = [];
	currentStroke = null;
	isDrawing = false;
	updateStrokeCount();
	updateHint();
	renderEquationPanel();   // Step 3.2
	redraw();
});

// Left Pane Resizer & Toggle Logic
toggleBtn.addEventListener('click', () => {
	leftPaneContainer.classList.remove('collapsed');
	leftPane.style.transition = 'width 0.3s ease';
	leftPane.style.width = '280px'; // Reasonable default width to reopen with

	// Remove the inline transition style so subsequent drags are smooth and instant
	setTimeout(() => {
		leftPane.style.transition = '';
	}, 300);
});

const SOFT_COLLAPSE_THRESHOLD = 150; // px
const HARD_COLLAPSE_THRESHOLD = 60;  // px
let isResizingPane = false;

if (paneResizer && leftPane) {
	paneResizer.addEventListener('pointerdown', (e) => {
		isResizingPane = true;
		paneResizer.setPointerCapture(e.pointerId);
		document.body.style.cursor = 'col-resize';
		document.body.style.userSelect = 'none'; // Prevent highlighting text while dragging
		leftPane.style.transition = 'none';      // Disable animation for 1:1 real-time drag tracking
		paneResizer.classList.add('dragging');
	});

	paneResizer.addEventListener('pointermove', (e) => {
		if (!isResizingPane) return;

		// Prevent expanding entirely over the right pane and tools
		const maxW = window.innerWidth - 60;
		let newWidth = Math.min(Math.max(e.clientX, 0), maxW);

		if (newWidth <= HARD_COLLAPSE_THRESHOLD) {
			// Hard collapse - user forcefully dragged into the collapsed zone
			leftPane.style.transition = 'width 0.25s ease';
			leftPaneContainer.classList.add('collapsed');
			leftPane.style.width = '0px';

			// Terminate the drag interaction immediately
			isResizingPane = false;
			paneResizer.releasePointerCapture(e.pointerId);
			document.body.style.cursor = '';
			document.body.style.userSelect = '';
			paneResizer.classList.remove('dragging');

			setTimeout(() => {
				leftPane.style.transition = '';
			}, 250);
		} else {
			leftPane.style.width = newWidth + 'px';
		}
	});

	const stopResize = (e) => {
		if (!isResizingPane) return;
		isResizingPane = false;
		paneResizer.releasePointerCapture(e.pointerId);
		document.body.style.cursor = '';
		document.body.style.userSelect = '';
		paneResizer.classList.remove('dragging');

		const currentWidth = leftPane.getBoundingClientRect().width;

		if (currentWidth < SOFT_COLLAPSE_THRESHOLD) {
			// Soft collapse - user released inside the buffer zone
			leftPane.style.transition = 'width 0.3s ease';
			leftPaneContainer.classList.add('collapsed');
			leftPane.style.width = '0px';

			setTimeout(() => {
				leftPane.style.transition = '';
			}, 300);
		} else {
			leftPane.style.transition = '';
		}
	};

	paneResizer.addEventListener('pointerup', stopResize);
	paneResizer.addEventListener('pointercancel', stopResize);
}

// CSV Upload logic
if (csvUploadBtn && csvFileInput) {
	csvUploadBtn.addEventListener('click', () => csvFileInput.click());
	csvFileInput.addEventListener('change', (e) => {
		const file = e.target.files[0];
		if (!file) return;

		const reader = new FileReader();
		reader.onload = (event) => {
			const text = event.target.result;
			const lines = text.split('\n');
			const rawPoints = [];
			const points = [];

			for (const line of lines) {
				const trimmed = line.trim();
				if (!trimmed) continue;

				// FIX-3a: Parse first, skip if non-numeric.
				// The old approach — skipping any line that contains the letters
				// 'x' or 'y' — was evaluated BEFORE parsing and could silently
				// discard valid data rows. Now we attempt to parse x and y
				// immediately; a line is skipped only if at least one value is
				// non-finite (covers NaN from bad text AND Infinity from the
				// string "Infinity").
				const parts = trimmed.split(',');
				if (parts.length < 2) continue;

				const x = parseFloat(parts[0]);
				const y = parseFloat(parts[1]);

				// FIX-3b: Use isFinite() instead of !isNaN().
				// parseFloat("Infinity") → Infinity, which passes !isNaN but
				// would corrupt the pipeline. isFinite() rejects both NaN and
				// ±Infinity, ensuring only real finite coordinates enter.
				if (!isFinite(x) || !isFinite(y)) continue;

				rawPoints.push({ x, y });
				// Y is inverted: CSV uses math convention (positive = up),
				// world space uses screen convention (positive = down).
				points.push({ x, y: -y });
			}

			console.log('[Draw2Function] CSV input points (raw):', rawPoints);

			// FIX-3c: Warn explicitly when the file produced no usable points.
			// Previously the code silently did nothing, giving no feedback.
			if (points.length === 0) {
				console.warn('[Draw2Function] CSV: no valid finite numeric points found. Check that the file contains comma-separated numbers and no non-numeric columns.');
				e.target.value = '';
				return;
			}

			// Feed into the exact same pipeline used by pointerup.
			// isCSV: true instructs fitParametricPolynomial to use the tighter
			// RMSE threshold and higher degree cap appropriate for exact data.
			const csvStroke = { color: activeColor, width: brushWidth, points: points, isCSV: true };
			normalizeStroke(csvStroke);          // Step 2.1: filter non-finite points
			buildCSVSamples(csvStroke);          // Step 2.3: exact CSV points — NOT resampled
			buildCatmullRomSpline(csvStroke);    // Interpolating spline through every knot
			assertSplineInterpolates(csvStroke); // Lock invariant: curve must pass through all points
			classifyCurve(csvStroke);
			generateEquationStrings(csvStroke);
			strokes.push(csvStroke);

			updateStrokeCount();
			updateHint();
			renderEquationPanel();
			redraw();

			// Reset input to allow uploading the same file again
			e.target.value = '';
		};
		reader.readAsText(file);
	});
}


// ─── Keyboard Shortcuts ───────────────────────────────────────────────────────

document.addEventListener('keydown', (e) => {
	// Don't hijack shortcuts when user is typing in an input
	if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

	// Undo
	if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
		e.preventDefault();
		undoBtn.click();
	}
	// Mode shortcuts
	if (!e.ctrlKey && !e.metaKey && !e.altKey) {
		switch (e.key.toLowerCase()) {
			case 'd': setMode('draw'); break;
			case 'e': setMode('erase'); break;
			case 'v':
			case ' ':
				e.preventDefault();
				setMode('pan');
				break;
			case '=':
			case '+': applyZoom(ZOOM_STEP, cssW() / 2, cssH() / 2); break;
			case '-': applyZoom(1 / ZOOM_STEP, cssW() / 2, cssH() / 2); break;
			case '0': zoomResetBtn.click(); break;
		}
	}
});

// ─── Resize Handling ──────────────────────────────────────────────────────────

const resizeObserver = new ResizeObserver(() => resizeCanvas());
resizeObserver.observe(canvas.parentElement);
window.addEventListener('resize', resizeCanvas);

// ─── Init ─────────────────────────────────────────────────────────────────────

(function init() {
	setActiveColor(activeColor);
	brushSlider.value = brushWidth;

	// Initial canvas sizing
	const wrapper = canvas.parentElement;
	const dpr = window.devicePixelRatio || 1;
	canvas.width = Math.floor(wrapper.clientWidth * dpr);
	canvas.height = Math.floor(wrapper.clientHeight * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

	// Set initial scale so world range [-10, 10] is visible.
	// We target the shorter canvas dimension so both axes fit.
	const initRange = 20;  // world units across (i.e. -10 to 10)
	scale = Math.min(cssW(), cssH()) / initRange;

	// Center the world origin
	xOffset = cssW() / 2;
	yOffset = cssH() / 2;

	setMode('draw');
	updateHint();
	updateStrokeCount();
	updateZoomDisplay();
	redraw();

	paletteDots.forEach(dot => {
		if (dot.dataset.color === activeColor) dot.classList.add('active');
	});

	console.log('[Draw2Function] Step 1.3 ready. Scale:', scale.toFixed(2), 'px/unit');
})();

// ─── Public API (for Step 2) ──────────────────────────────────────────────────

/**
 * Returns a deep copy of all strokes in world-space coordinates.
 * Step 2 (curve fitting) will call this.
 */
function getStrokes() {
	return JSON.parse(JSON.stringify(strokes));
}

/**
 * Append an equation card to the left pane.
 * Called by Step 2 after fitting a curve.
 */
function addEquation(equationText, color) {
	const placeholder = document.getElementById('equation-placeholder');
	if (placeholder) placeholder.style.display = 'none';

	const card = document.createElement('div');
	card.className = 'equation-card';
	card.innerHTML = `
    <span class="equation-swatch" style="background:${color}"></span>
    <span class="equation-text">${equationText}</span>
  `;
	equationList.appendChild(card);
}