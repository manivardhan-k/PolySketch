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
let activeColor = '#515f74';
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
let lastPinchMid = null;
let hoveredSegment = null; // { stroke, seg, si, segCount, t } | null
let hoveredStrokeIndex = null; // index into strokes[], driven by eq card hover
let continuationTarget = null; // { strokeIdx, end: 'first'|'last', point: {x,y} } | null
let editingStrokeIndex = null; // index of stroke being edited via double-click
let isPartialErasing = false; // true while pointer is held down in partial-erase mode

let dimOpacity = 1.0;
let dimOpacityTarget = 1.0;
let dimAnimHandle = null;
const DIM_DURATION_MS = 180;
let _dimAnimStart = null;
let _dimAnimFrom = 1.0;

let undoStack = []; // array of strokes[] snapshots
let redoStack = [];
const MAX_HISTORY = 50;

/** Set of stroke indices currently selected (for cursor mode). */
let selectedIndices = new Set();
/** Active drag/transform state in cursor mode. */
let selectionDragState = null;
// Timer to defer showing the selection panel — cancelled on dblclick to prevent flash
let _selPanelRevealTimer = null;
let _plotBarCloseTimer = null;
let _isDoubleClickPending = false;
// Tracks which key point (if any) the pointer is hovering over
let hoveredKeyPoint = null; // { worldX, worldY, label, color } | null

// ─── Image Overlay State ─────────────────────────────────────────────────────

/**
 * @type {{
 *   id: string,
 *   img: HTMLImageElement,
 *   src: string,       // data-URL for serialisation
 *   worldX: number,    // left edge in world space
 *   worldY: number,    // top edge in world space
 *   worldW: number,    // width in world units
 *   worldH: number,    // height in world units
 *   opacity: number,   // 0–1
 * }[]
 * }
 */
let overlayImages = [];
let selectedImageIndex = null; // index into overlayImages[], or null
let imageDragState = null;     // { type:'move'|'handle', origImg, handleIdx, startWX, startWY } | null
let _imgIdCounter = 0;
function _newImgId() { return `img_${++_imgIdCounter}`; }

// ─── DOM References ──────────────────────────────────────────────────────────

const canvas = document.getElementById('drawing-canvas');
const ctx = canvas.getContext('2d');
const colorPicker = document.getElementById('color-picker');
const colorSwatch = document.getElementById('color-swatch');
const paletteDots = document.querySelectorAll('.palette-dot');
const brushSlider = document.getElementById('brush-size');
const undoBtn = document.getElementById('undo-btn');
const redoBtn = document.getElementById('redo-btn');
const clearBtn = document.getElementById('clear-btn');
const strokeCount = document.getElementById('stroke-count');
const coordsDisplay = document.getElementById('coords-display');
const segmentDisplay = document.getElementById('segment-display');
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
const modeCursorBtn = document.getElementById('mode-cursor');
const zoomInBtn = document.getElementById('zoom-in-btn');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomResetBtn = document.getElementById('zoom-reset-btn');
const eraseSubmodeEl = document.getElementById('erase-submode');
const eraseFullBtn = document.getElementById('erase-full');
const erasePartialBtn = document.getElementById('erase-partial');

const csvUploadBtn = document.getElementById('csv-upload-btn');
const csvFileInput = document.getElementById('csv-file-input');

const plotBar = document.getElementById('plot-bar');
const plotInput = document.getElementById('plot-input');
const plotBtn = document.getElementById('plot-btn');
const plotCloseBtn = document.getElementById('plot-close-btn');

const exportCanvasBtn = document.getElementById('export-canvas-btn');
const importCanvasBtn = document.getElementById('import-canvas-btn');
const importCanvasInput = document.getElementById('import-canvas-input');

// ─── Toast Notifications ─────────────────────────────────────────────────────

/**
 * Show a glassmorphism toast notification.
 * @param {string} message
 * @param {'info'|'success'|'error'|'warning'} type
 * @param {number} duration  ms before auto-dismiss
 */
function showToast(message, type = 'info', duration = 4000) {
	let container = document.getElementById('toast-container');
	if (!container) {
		container = document.createElement('div');
		container.id = 'toast-container';
		container.style.cssText = [
			'position:fixed',
			'bottom:58px',
			'left:50%',
			'transform:translateX(-50%)',
			'display:flex',
			'flex-direction:column-reverse',
			'align-items:center',
			'gap:8px',
			'z-index:9999',
			'pointer-events:none',
		].join(';');
		document.body.appendChild(container);
	}

	const cfg = {
		success: { border: 'rgba(4,99,7,0.45)', bg: 'rgba(4,99,7,0.10)', icon: '✓' },
		error: { border: 'rgba(178,34,34,0.50)', bg: 'rgba(178,34,34,0.10)', icon: '✕' },
		warning: { border: 'rgba(180,120,0,0.45)', bg: 'rgba(180,120,0,0.09)', icon: '⚠' },
		info: { border: 'rgba(81,95,116,0.40)', bg: 'rgba(81,95,116,0.08)', icon: 'ℹ' },
	};
	const c = cfg[type] || cfg.info;

	const toast = document.createElement('div');
	toast.style.cssText = [
		'display:flex',
		'align-items:flex-start',
		'gap:10px',
		'padding:11px 16px 11px 13px',
		`background:${c.bg}`,
		'backdrop-filter:blur(20px) saturate(160%)',
		'-webkit-backdrop-filter:blur(20px) saturate(160%)',
		`border:1px solid ${c.border}`,
		'border-radius:13px',
		'box-shadow:0 4px 28px rgba(0,0,0,0.16),inset 0 1px 0 rgba(255,255,255,0.18)',
		'font-family:var(--font-ui,Inter,sans-serif)',
		'font-size:13px',
		'font-weight:500',
		'line-height:1.45',
		'color:var(--text-primary,#1a2433)',
		'pointer-events:auto',
		'cursor:default',
		'max-width:380px',
		'min-width:200px',
		'opacity:0',
		'transform:translateY(10px) scale(0.97)',
		'transition:opacity 0.2s ease,transform 0.2s ease',
		'white-space:pre-wrap',
		'word-break:break-word',
	].join(';');

	const iconEl = document.createElement('span');
	iconEl.textContent = c.icon;
	iconEl.style.cssText = 'font-size:13px;flex-shrink:0;margin-top:1px;opacity:0.8;';

	const msgEl = document.createElement('span');
	msgEl.style.flex = '1';
	msgEl.textContent = message;

	const closeEl = document.createElement('button');
	closeEl.innerHTML = '&times;';
	closeEl.style.cssText = [
		'background:none',
		'border:none',
		'cursor:pointer',
		'padding:0',
		'margin-top:-1px',
		'font-size:16px',
		'line-height:1',
		'opacity:0.4',
		'color:inherit',
		'flex-shrink:0',
		'pointer-events:auto',
		'transition:opacity 0.15s',
	].join(';');
	closeEl.addEventListener('mouseenter', () => { closeEl.style.opacity = '0.8'; });
	closeEl.addEventListener('mouseleave', () => { closeEl.style.opacity = '0.4'; });
	closeEl.addEventListener('click', dismiss);

	toast.appendChild(iconEl);
	toast.appendChild(msgEl);
	toast.appendChild(closeEl);
	container.appendChild(toast);

	// Animate in
	requestAnimationFrame(() => requestAnimationFrame(() => {
		toast.style.opacity = '1';
		toast.style.transform = 'translateY(0) scale(1)';
	}));

	const timer = setTimeout(dismiss, duration);

	function dismiss() {
		clearTimeout(timer);
		toast.style.opacity = '0';
		toast.style.transform = 'translateY(6px) scale(0.97)';
		setTimeout(() => toast.remove(), 220);
	}
}

// ─── History ─────────────────────────────────────────────────────────────────

/** Save current strokes AND images to undo stack. Call BEFORE making any change. */
function pushHistory() {
	undoStack.push({
		strokes: JSON.parse(JSON.stringify(strokes)),
		images: overlayImages.map(serializeImage),
	});
	if (undoStack.length > MAX_HISTORY) undoStack.shift();
	redoStack = [];
	updateHistoryButtons();
}

/**
 * Push an already-serialized snapshot directly onto the undo stack.
 * @param {{ strokes: object[], images: object[] }} snapshot
 */
function pushHistorySnapshot(snapshot) {
	undoStack.push(snapshot);
	if (undoStack.length > MAX_HISTORY) undoStack.shift();
	redoStack = [];
	updateHistoryButtons();
}

/** Serialise one overlayImage (omitting the live HTMLImageElement). */
function serializeImage(oi) {
	return { id: oi.id, src: oi.src, worldX: oi.worldX, worldY: oi.worldY, worldW: oi.worldW, worldH: oi.worldH, opacity: oi.opacity };
}

/** Rehydrate a serialised image record back to a live overlayImage entry. Returns a Promise. */
function rehydrateImage(ser) {
	return new Promise(resolve => {
		const img = new Image();
		img.onload = () => resolve({ ...ser, img });
		img.onerror = () => resolve(null);
		img.src = ser.src;
	});
}

/** Restore a snapshot into strokes[] + overlayImages[] and re-run display pipeline. */
function restoreSnapshot(snapshot) {
	// Support both old-format (bare array) and new-format ({ strokes, images })
	const strokeSnap = Array.isArray(snapshot) ? snapshot : (snapshot.strokes || []);
	const imageSnap = Array.isArray(snapshot) ? [] : (snapshot.images || []);

	strokes = strokeSnap.map(s => {
		normalizeStroke(s);
		if (s.isCSV) {
			buildCSVSamples(s);
		} else {
			resampleStroke(s);
		}
		buildCatmullRomSpline(s);
		classifyCurve(s);
		recognizeExplicitForm(s);
		buildSnappedPoints(s);
		generateEquationStrings(s);
		return s;
	});

	// Clear all transient selection/drag state
	selectedIndices.clear();
	selectionDragState = null;
	selectedImageIndex = null;
	imageDragState = null;

	// Reuse already-loaded HTMLImageElement objects where src matches the current
	// overlayImages cache, avoiding a network/decode round-trip on every undo/redo.
	// Only create new Image() objects for srcs genuinely not in memory.
	const srcToImg = new Map(overlayImages.map(oi => [oi.src, oi.img]));
	const resolved = imageSnap.map(ser => {
		const cached = srcToImg.get(ser.src);
		if (cached && cached.complete && cached.naturalWidth > 0) {
			return { ...ser, img: cached };
		}
		return null; // needs async load
	});

	if (resolved.every(r => r !== null)) {
		// Fast path — all images already decoded, no async needed
		overlayImages = resolved;
		_finishRestore();
	} else {
		// Slow path — at least one image needs loading
		// Show with empty images immediately so strokes display right away,
		// then fill images in once loaded.
		overlayImages = [];
		_finishRestore();
		Promise.all(imageSnap.map((ser, i) =>
			resolved[i] ? Promise.resolve(resolved[i]) : rehydrateImage(ser)
		)).then(loaded => {
			overlayImages = loaded.filter(Boolean);
			renderImagePanel();
			redraw();
		});
	}
}

function _finishRestore() {
	updateStrokeCount();
	updateHint();
	renderEquationPanel();
	renderSelectionPanel();
	renderImagePanel();
	redraw();
}

function updateHistoryButtons() {
	undoBtn.disabled = undoStack.length === 0;
	redoBtn.disabled = redoStack.length === 0;
	undoBtn.style.opacity = undoStack.length === 0 ? '0.35' : '';
	redoBtn.style.opacity = redoStack.length === 0 ? '0.35' : '';
}

// ─── Image Overlay Helpers ───────────────────────────────────────────────────

/**
 * Return handle positions (screen px) for an overlayImage's bounding box.
 * 8 handles: corners TL,TR,BR,BL + edge midpoints T,R,B,L.
 */
function getImageHandlePositions(oi) {
	const sx = oi.worldX * scale + xOffset;
	const sy = oi.worldY * scale + yOffset;
	const sw = oi.worldW * scale;
	const sh = oi.worldH * scale;
	return [
		{ x: sx, y: sy }, // 0 TL
		{ x: sx + sw / 2, y: sy }, // 1 T
		{ x: sx + sw, y: sy }, // 2 TR
		{ x: sx + sw, y: sy + sh / 2 }, // 3 R
		{ x: sx + sw, y: sy + sh }, // 4 BR
		{ x: sx + sw / 2, y: sy + sh }, // 5 B
		{ x: sx, y: sy + sh }, // 6 BL
		{ x: sx, y: sy + sh / 2 }, // 7 L
	];
}

/** Return index of the image handle hit at screen (px, py), or -1. */
function findImageHandle(oi, px, py) {
	const handles = getImageHandlePositions(oi);
	const HIT = 10;
	for (let i = 0; i < handles.length; i++) {
		if (Math.hypot(handles[i].x - px, handles[i].y - py) < HIT) return i;
	}
	return -1;
}

/** Return true if screen point (px,py) is inside the image bounding box. */
function pointInImage(oi, px, py) {
	const sx = oi.worldX * scale + xOffset;
	const sy = oi.worldY * scale + yOffset;
	const sw = oi.worldW * scale;
	const sh = oi.worldH * scale;
	return px >= sx && px <= sx + sw && py >= sy && py <= sy + sh;
}

/** Render images behind strokes. */
function renderOverlayImages() {
	for (let i = 0; i < overlayImages.length; i++) {
		const oi = overlayImages[i];
		if (!oi.img) continue;
		const sx = oi.worldX * scale + xOffset;
		const sy = oi.worldY * scale + yOffset;
		const sw = oi.worldW * scale;
		const sh = oi.worldH * scale;
		ctx.save();
		ctx.globalAlpha = oi.opacity;
		ctx.drawImage(oi.img, sx, sy, sw, sh);
		ctx.restore();

		// Selection outline + handles (cursor mode only)
		if (mode === 'cursor' && i === selectedImageIndex) {
			ctx.save();
			ctx.strokeStyle = 'rgba(234, 179, 8, 0.85)';
			ctx.lineWidth = 1.5;
			ctx.setLineDash([5, 3]);
			ctx.strokeRect(sx, sy, sw, sh);
			ctx.setLineDash([]);
			// Draw handles
			const handles = getImageHandlePositions(oi);
			for (const h of handles) {
				ctx.beginPath();
				ctx.arc(h.x, h.y, 5, 0, Math.PI * 2);
				ctx.fillStyle = '#fff';
				ctx.fill();
				ctx.strokeStyle = 'rgba(234, 179, 8, 0.9)';
				ctx.lineWidth = 1.5;
				ctx.stroke();
			}
			ctx.restore();
		}
	}
}

/** Show/hide the image panel and sync slider to the selected image. */
function renderImagePanel() {
	const panel = document.getElementById('image-panel');
	if (!panel) return;
	if (mode !== 'cursor' || selectedImageIndex === null || !overlayImages[selectedImageIndex]) {
		panel.classList.add('hidden');
		return;
	}
	panel.classList.remove('hidden');
	const oi = overlayImages[selectedImageIndex];
	const slider = document.getElementById('img-opacity-slider');
	const label = document.getElementById('img-opacity-value');
	if (slider) slider.value = Math.round(oi.opacity * 100);
	if (label) label.textContent = `${Math.round(oi.opacity * 100)}%`;
}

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

const AXIS_COLOR = 'rgba(60, 80, 100, 0.70)';
const TICK_COLOR = 'rgba(60, 80, 100, 0.35)';
const LABEL_COLOR = 'rgba(38, 52, 61,  0.75)';
const GRID_COLOR = 'rgba(80, 110, 140, 0.07)';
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
 * Render a snapped stroke using its exact mathematical points.
 * Drawn as a clean solid line in the stroke's color.
 */
function renderSnappedStroke(stroke) {
	const pts = stroke.snappedPoints;
	if (!pts || pts.length < 2) return;

	ctx.save();
	ctx.translate(xOffset, yOffset);
	ctx.scale(scale, scale);
	ctx.strokeStyle = stroke.color;
	ctx.lineWidth = stroke.width / scale;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.setLineDash([]);

	ctx.beginPath();
	ctx.moveTo(pts[0].x, pts[0].y);
	for (let i = 1; i < pts.length; i++) {
		ctx.lineTo(pts[i].x, pts[i].y);
	}
	ctx.stroke();
	ctx.restore();
}

/**
 * Draw open endpoint indicators for all non-closed strokes.
 * Only shown in draw mode.
 */
function renderEndpointIndicators() {
	if (mode !== 'draw') return;

	ctx.save();
	ctx.translate(xOffset, yOffset);
	ctx.scale(scale, scale);

	const r = 5 / scale;
	const rInner = 2.5 / scale;

	for (const stroke of strokes) {
		if (stroke.curveType === 'closed') continue;
		const pts = (stroke.snapped && stroke.snappedPoints && stroke.snappedPoints.length > 0)
			? stroke.snappedPoints
			: stroke.points;
		if (!pts || pts.length < 1) continue;

		const endpoints = [pts[0], pts[pts.length - 1]];
		// Only show one dot if stroke is a single point
		const unique = pts.length === 1 ? [pts[0]] : endpoints;

		for (const p of unique) {
			// Outer ring
			ctx.beginPath();
			ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
			ctx.strokeStyle = stroke.color;
			ctx.lineWidth = 1.5 / scale;
			ctx.stroke();

			// Inner filled dot
			ctx.beginPath();
			ctx.arc(p.x, p.y, rInner, 0, Math.PI * 2);
			ctx.fillStyle = stroke.color;
			ctx.fill();
		}
	}

	// Highlight the active continuation target
	if (continuationTarget) {
		const p = continuationTarget.point;
		ctx.beginPath();
		ctx.arc(p.x, p.y, r * 1.8, 0, Math.PI * 2);
		ctx.strokeStyle = 'rgba(255,255,255,0.8)';
		ctx.lineWidth = 1.5 / scale;
		ctx.stroke();
	}

	ctx.restore();
}

/**
 * Clear and redraw everything in the correct order:
 * 1. Dynamic grid  2. Axes & labels  3. Strokes
 */
function redraw() {
	ctx.clearRect(0, 0, canvas.width, canvas.height);

	// Always full opacity — never dimmed
	ctx.globalAlpha = 1.0;
	drawGrid();
	drawAxes();

	// Now draw images (behind strokes) then strokes, applying dim only to non-focused strokes
	renderOverlayImages();

	// Now draw strokes, applying dim only to non-focused strokes
	const focusIdx = hoveredStrokeIndex !== null ? hoveredStrokeIndex : editingStrokeIndex;
	const isAnyHovered = focusIdx !== null;

	for (let i = 0; i < strokes.length; i++) {
		const isFocused = (i === focusIdx);
		ctx.globalAlpha = (isAnyHovered && !isFocused) ? dimOpacity : 1.0;

		const stroke = strokes[i];
		if (stroke.snapped && stroke.snappedPoints) {
			renderSnappedStroke(stroke);
		} else if (stroke.isCSV) {
			renderSplineCurve(stroke);
			renderCSVDots(stroke);
		} else {
			renderStroke(stroke);
		}
	}

	// Reset before anything else
	ctx.globalAlpha = 1.0;

	renderSelectionOverlay();
	renderEndpointIndicators();
	renderKeyPoints();

	if (currentStroke) renderStroke(currentStroke);
}

/**
 * Draw key point dots on canvas for all eligible strokes.
 * Dots are in the stroke's color, zoom-independent radius.
 */
function renderKeyPoints() {
	for (let i = 0; i < strokes.length; i++) {
		const stroke = strokes[i];
		if (!stroke.explicitForm || !stroke.snapped) continue;

		const keyPts = computeKeyPoints(stroke);
		if (!keyPts.length) continue;

		const isAnyHovered = hoveredStrokeIndex !== null;
		const isFocused = (i === hoveredStrokeIndex);

		const isEditingActive = editingStrokeIndex !== null;
		const isEditingFocused = (i === editingStrokeIndex);

		let alpha;
		if (isEditingActive) {
			alpha = isEditingFocused ? 1.0 : dimOpacity;
		} else if (isAnyHovered) {
			alpha = isFocused ? 1.0 : dimOpacity;
		} else {
			alpha = 1.0;
		}

		ctx.save();
		ctx.globalAlpha = alpha;
		ctx.translate(xOffset, yOffset);
		ctx.scale(scale, scale);

		const R_OUTER = 5 / scale;
		const R_INNER = 2.8 / scale;
		const LINE_W = 1.5 / scale;

		for (const kp of keyPts) {
			// White halo behind the dot
			ctx.beginPath();
			ctx.arc(kp.x, kp.y, R_OUTER + LINE_W, 0, Math.PI * 2);
			ctx.fillStyle = 'rgba(255,255,255,0.85)';
			ctx.fill();

			// Solid filled dot — no ring, distinguishes from endpoint indicators
			ctx.beginPath();
			ctx.arc(kp.x, kp.y, R_OUTER, 0, Math.PI * 2);
			ctx.fillStyle = stroke.color;
			ctx.fill();
		}

		ctx.restore();
		ctx.globalAlpha = 1.0;
	}
}

/**
 * Hit-test pointer screen position against all key points.
 * Returns the closest { worldX, worldY, label, color } within HIT_RADIUS screen px,
 * or null if none.
 */
function findHoveredKeyPoint(sx, sy) {
	if (editingStrokeIndex !== null) {
		// Only allow key point hover detection on the stroke being edited
		const filteredStrokes = [strokes[editingStrokeIndex]].filter(Boolean);
		for (const stroke of filteredStrokes) {
			if (!stroke.explicitForm || !stroke.snapped) continue;
			const keyPts = computeKeyPoints(stroke);
			for (const kp of keyPts) {
				const sp = worldToScreen(kp.x, kp.y);
				const d = Math.hypot(sp.x - sx, sp.y - sy);
				if (d < 14) {
					return { worldX: kp.x, worldY: kp.y, label: kp.label, color: stroke.color };
				}
			}
		}
		return null;
	}

	const HIT_RADIUS = 14; // screen px
	let best = null;
	let bestD = Infinity;

	for (const stroke of strokes) {
		if (!stroke.explicitForm || !stroke.snapped) continue;
		const keyPts = computeKeyPoints(stroke);
		for (const kp of keyPts) {
			const sp = worldToScreen(kp.x, kp.y);
			const d = Math.hypot(sp.x - sx, sp.y - sy);
			if (d < HIT_RADIUS && d < bestD) {
				bestD = d;
				best = { worldX: kp.x, worldY: kp.y, label: kp.label, color: stroke.color };
			}
		}
	}
	return best;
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
		`  arc length=${totalLen.toFixed(1)} world units` +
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


// ─── Isolation Animations ───────────────────────────────────────────────────

function animateDimOpacity(timestamp) {
	if (_dimAnimStart === null) {
		_dimAnimStart = timestamp;
		_dimAnimFrom = dimOpacity;
	}

	const elapsed = timestamp - _dimAnimStart;
	const progress = Math.min(elapsed / DIM_DURATION_MS, 1.0);

	// Ease-in-out cubic: smoothstep
	const t = progress * progress * (3 - 2 * progress);

	dimOpacity = _dimAnimFrom + t * (dimOpacityTarget - _dimAnimFrom);

	redraw();

	if (progress < 1.0) {
		dimAnimHandle = requestAnimationFrame(animateDimOpacity);
	} else {
		dimOpacity = dimOpacityTarget;
		_dimAnimFrom = dimOpacityTarget;
		dimAnimHandle = null;
		_dimAnimStart = null;
		redraw();
	}
}

function startDimAnimation(targetOpacity) {
	if (editingStrokeIndex !== null && targetOpacity === 1.0) {
		targetOpacity = 0.28;
	}
	if (dimOpacityTarget === targetOpacity) return;
	dimOpacityTarget = targetOpacity;

	// Reset the animation start so the new direction animates over a full
	// DIM_DURATION_MS from the current opacity value, not a stale midpoint.
	_dimAnimStart = null;
	_dimAnimFrom = dimOpacity;

	if (!dimAnimHandle) {
		dimAnimHandle = requestAnimationFrame(animateDimOpacity);
	}
	// If an animation is already running, it will pick up _dimAnimStart = null
	// on its next frame and restart from the current opacity toward the new target.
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
 * Sample ~80 evenly-spaced world points from a stroke's spline.
 * Falls back to stroke.points if no spline exists.
 * Used by the explicit form recognizer — zoom/pan independent.
 *
 * @param {object} stroke
 * @returns {{x:number, y:number}[]}
 */
function getWorldPoints(stroke) {
	// During a live drag/resize, snappedPoints are translated in real time
	// but spline.segments are stale (rebuilt only on pointerup).
	// Reading snappedPoints here ensures key points follow the curve instantly.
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

/** Format a number for explicit equation display: up to 3 sig figs, no trailing zeros. */
function fmtN(v) {
	if (Math.abs(v) < 0.001) return '0';
	return parseFloat(v.toFixed(1)).toString();
}

/**
 * Convert a rendered equation string back to a typable form.
 * Reverses formatPolynomial's unicode substitutions.
 * e.g. "y = 2·t² − 1.5·t + 0.3" → "y = 2*x^2 - 1.5*x + 0.3"
 */
function eqToTypable(eq, orientation) {
	if (!eq) return '';
	const indep = orientation === 'yx' ? 'y' : 'x';
	return eq
		.replace(/\u00b7/g, '*')          // · → *
		.replace(/\u2212/g, '-')          // − → -
		.replace(/\u00b2/g, '^2')         // ² → ^2
		.replace(/\u00b3/g, '^3')         // ³ → ^3
		.replace(/\u2074/g, '^4')         // ⁴ → ^4
		.replace(/\u2075/g, '^5')         // ⁵ → ^5
		.replace(/\u2076/g, '^6')         // ⁶ → ^6
		.replace(/\*t/g, '*' + indep)     // *t → *x or *y
		.replace(/\bt\b/g, indep)         // standalone t → x or y
		.replace(/x\(u\)|y\(u\)/g, '')    // strip parametric labels
		.trim();
}

/**
 * Parse a user-entered function string into a callable.
 *
 * Accepts:
 *   y = <expr in x>   →  { orientation: 'xy', fn: x => number }
 *   x = <expr in y>   →  { orientation: 'yx', fn: y => number }
 *
 * Supported syntax: +, -, *, /, ^, (), sin, cos, tan, sqrt, abs, pi, e
 * Returns null if parsing fails.
 */
function parseExpressionInput(raw) {
	const str = raw.trim();

	let orientation, exprStr;

	const yMatch = str.match(/^y\s*=\s*(.+)$/i);
	const xMatch = str.match(/^x\s*=\s*(.+)$/i);

	if (yMatch) {
		orientation = 'xy';
		exprStr = yMatch[1];
	} else if (xMatch) {
		orientation = 'yx';
		exprStr = xMatch[1];
	} else {
		// No lhs= prefix — assume y = expr
		orientation = 'xy';
		exprStr = str;
	}

	// Normalize: ^ → **, math constants, functions
	let e = exprStr
		.replace(/\^/g, '**')
		.replace(/\bpi\b/gi, '(' + Math.PI + ')')
		.replace(/\be\b/g, '(' + Math.E + ')')
		.replace(/\bsin\b/g, 'Math.sin')
		.replace(/\bcos\b/g, 'Math.cos')
		.replace(/\btan\b/g, 'Math.tan')
		.replace(/\bsqrt\b/g, 'Math.sqrt')
		.replace(/\babs\b/g, 'Math.abs')
		.replace(/\blog\b/g, 'Math.log10')
		.replace(/\bln\b/g, 'Math.log');

	// Implicit multiplication: 2x → 2*x, 2( → 2*(, )x → )*x
	e = e
		.replace(/(\d)(x|y)/g, '$1*$2')
		.replace(/(\d)\(/g, '$1*(')
		.replace(/\)(x|y|\d)/g, ')*$1');

	const varName = orientation === 'xy' ? 'x' : 'y';

	try {
		// eslint-disable-next-line no-new-func
		const fn = new Function(varName, `"use strict"; try { return (${e}); } catch(e) { return NaN; }`);
		// Smoke test
		const test = fn(1);
		if (typeof test !== 'number') return null;
		return { orientation, fn };
	} catch {
		return null;
	}
}

/**
 * Sample a parsed function over the current visible world range
 * and build a stroke object ready for the pipeline.
 * Returns the stroke or null if sampling produced no valid points.
 */
function buildPlottedStroke(parsed, color, width) {
	const W = cssW();
	const H = cssH();
	const SAMPLES = 400;

	const points = [];

	if (parsed.orientation === 'xy') {
		const xMin = screenToWorld(0, 0).x;
		const xMax = screenToWorld(W, 0).x;
		for (let i = 0; i <= SAMPLES; i++) {
			const x = xMin + (i / SAMPLES) * (xMax - xMin);
			const yMath = parsed.fn(x);          // math convention: +y = up
			if (!isFinite(yMath)) continue;
			const y = -yMath;                    // world convention: +y = down
			const sy = worldToScreen(x, y).y;
			if (sy < -H * 2 || sy > H * 3) continue;
			points.push({ x, y });
		}
	} else {
		// x = f(y): visible world y range, but fn expects math-convention y
		const yWorldMin = screenToWorld(0, H).y;  // bottom of screen = most negative world y
		const yWorldMax = screenToWorld(0, 0).y;  // top of screen = most positive world y
		for (let i = 0; i <= SAMPLES; i++) {
			const yWorld = yWorldMin + (i / SAMPLES) * (yWorldMax - yWorldMin);
			const yMath = -yWorld;               // convert world→math for fn input
			const x = parsed.fn(yMath);
			if (!isFinite(x)) continue;
			const sx = worldToScreen(x, yWorld).x;
			if (sx < -W * 2 || sx > W * 3) continue;
			points.push({ x, y: yWorld });
		}
	}

	if (points.length < 2) return null;

	return {
		color: color || activeColor,
		width: width || brushWidth,
		points,
		isPlotted: true,
		plottedExpr: plotInput.value.trim(),  // display form (rendered on card)
		plottedRaw: plotInput.value.trim(),   // typable form (prefilled on edit)
	};
}

/**
 * Run the full pipeline on a plotted stroke and push to strokes[].
 * If editingStrokeIndex is set, replaces that stroke instead.
 */
function commitPlottedStroke(stroke) {
	normalizeStroke(stroke);
	resampleStroke(stroke);
	buildCatmullRomSpline(stroke);
	classifyCurve(stroke);
	recognizeExplicitForm(stroke);
	// Override explicitForm with the user's own expression for display
	stroke.explicitForm = { type: 'plotted', eq: stroke.plottedExpr, rmse: 0, raw: stroke.plottedRaw };
	buildSnappedPoints(stroke);
	// Ensure equationStrings is set so renderEquationPanel builds a card
	stroke.equationStrings = {
		explicit: stroke.plottedExpr,
		x: null,
		y: null,
		note: '',
	};

	pushHistory();
	if (editingStrokeIndex !== null && strokes[editingStrokeIndex]) {
		strokes[editingStrokeIndex] = stroke;
	} else {
		strokes.push(stroke);
		editingStrokeIndex = strokes.length - 1;
	}

	updateStrokeCount();
	renderEquationPanel();
	redraw();
}

// ── Plot bar open/close ──────────────────────────────────────────────────────

function openPlotBar(prefillExpr, strokeIdx) {
	const alreadyOpen = !plotBar.classList.contains('hidden');

	editingStrokeIndex = strokeIdx !== undefined ? strokeIdx : null;
	plotInput.value = prefillExpr || '';

	if (alreadyOpen) {
		// Already visible — just swap the content in-place, no animation flash
		plotInput.focus();
		plotInput.select();
	} else {
		plotBar.classList.remove('hidden');
		plotInput.focus();
		plotInput.select();
	}

	const addFnBtn = document.getElementById('add-fn-btn');
	if (addFnBtn && editingStrokeIndex === null) addFnBtn.classList.add('active');

	if (editingStrokeIndex !== null) {
		startDimAnimation(0.28);
	}
}

function closePlotBar() {
	const wasEditing = editingStrokeIndex !== null;
	plotBar.classList.add('hidden');
	plotInput.value = '';
	editingStrokeIndex = null;
	document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
	const addFnBtn = document.getElementById('add-fn-btn');
	if (addFnBtn) addFnBtn.classList.remove('active');

	if (wasEditing) {
		if (hoveredStrokeIndex === null) startDimAnimation(1.0);
		else startDimAnimation(0.28);
	}
}

function tryPlot() {
	const raw = plotInput.value.trim();
	if (!raw) return;

	const parsed = parseExpressionInput(raw);
	if (!parsed) {
		plotInput.style.color = 'var(--danger)';
		setTimeout(() => { plotInput.style.color = ''; }, 800);
		return;
	}

	// Preserve color/width of stroke being edited
	let color = activeColor, width = brushWidth;
	if (editingStrokeIndex !== null && strokes[editingStrokeIndex]) {
		color = strokes[editingStrokeIndex].color;
		width = strokes[editingStrokeIndex].width;
	}

	const stroke = buildPlottedStroke(parsed, color, width);
	if (!stroke) {
		plotInput.style.color = 'var(--danger)';
		setTimeout(() => { plotInput.style.color = ''; }, 800);
		return;
	}

	commitPlottedStroke(stroke);
}

plotBtn.addEventListener('click', tryPlot);

plotInput.addEventListener('keydown', (e) => {
	if (e.key === 'Enter') { e.preventDefault(); tryPlot(); }
	if (e.key === 'Escape') { closePlotBar(); }
});

plotCloseBtn.addEventListener('click', closePlotBar);

// Open plot bar handled in main keydown listener

/**
 * Attempt to classify a stroke into a named explicit mathematical form.
 * Sets stroke.explicitForm = { type, eq, rmse } or null.
 *
 * Recognition order (simplest first):
 *   horizontal line → vertical line → line → circle → ellipse
 *   → parabola → cubic → parametric fallback
 *
 * Steps B, C, D will fill in the sub-functions called here.
 *
 * @param {object} stroke
 */
function recognizeExplicitForm(stroke) {
	stroke.explicitForm = null; // reset

	const pts = getWorldPoints(stroke);
	if (pts.length < 3) return;

	// ── Step B: Line detection ────────────────────────────────────────────────
	// Fit y = mx + b via least squares on world points.
	// Sub-cases: near-zero slope → horizontal, near-infinite slope → vertical.
	{
		const n = pts.length;
		let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0;
		for (const p of pts) { sumX += p.x; sumY += p.y; sumXX += p.x * p.x; sumXY += p.x * p.y; }
		const denom = n * sumXX - sumX * sumX;

		// Vertical line: x-range nearly zero → fit x = c instead
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));
		const xRange = xMax - xMin;
		const yRange = yMax - yMin;

		if (xRange < 0.15 * yRange) {
			// Vertical line x = c
			const c = pts.reduce((s, p) => s + p.x, 0) / n;
			const rmse = Math.sqrt(pts.reduce((s, p) => s + (p.x - c) ** 2, 0) / n);
			if (rmse < 0.15) {
				stroke.explicitForm = {
					type: 'vertical',
					eq: `x = ${fmtN(c)}`,
					rmse,
				};
				return;
			}
		}

		if (Math.abs(denom) > 1e-10) {
			const m = (n * sumXY - sumX * sumY) / denom;
			const b = (sumY - m * sumX) / n;

			// RMSE of y = mx + b
			const rmse = Math.sqrt(pts.reduce((s, p) => s + (p.y - (m * p.x + b)) ** 2, 0) / n);

			if (rmse < 0.15) {
				// Horizontal line: slope nearly zero
				if (Math.abs(m) < 0.05) {
					const c = sumY / n;
					// Y is negated for math convention in display
					stroke.explicitForm = {
						type: 'horizontal',
						eq: `y = ${fmtN(-c)}`,
						rmse,
					};
					return;
				}
				// General line y = mx + b (negate y-terms for math convention)
				const mDisp = -m;
				const bDisp = -b;
				let eq = `y = ${fmtN(mDisp)}·x`;
				if (Math.abs(bDisp) >= 0.001) eq += ` ${bDisp >= 0 ? '+' : '−'} ${fmtN(Math.abs(bDisp))}`;
				stroke.explicitForm = {
					type: 'line',
					eq,
					rmse,
				};
				return;
			}
		}
	}

	// ── Step C: Circle & Ellipse detection ───────────────────────────────────
	// Only runs for closed loops. Uses bounding box geometry — no fitting needed.
	if (stroke.curveType === 'closed') {
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));

		const h = (xMin + xMax) / 2;
		const k = (yMin + yMax) / 2;
		const a = (xMax - xMin) / 2; // x semi-axis
		const b = (yMax - yMin) / 2; // y semi-axis

		if (a > 0.1 && b > 0.1) {
			// Verify points actually lie near the ellipse boundary
			const rmse = Math.sqrt(
				pts.reduce((s, p) => {
					const ex = (p.x - h) / a;
					const ey = (p.y - k) / b;
					return s + (ex * ex + ey * ey - 1) ** 2;
				}, 0) / pts.length
			);

			if (rmse < 0.12) {
				const hD = fmtN(h);
				const kD = fmtN(-k); // negate for math convention

				if (Math.abs(a - b) / Math.max(a, b) < 0.15) {
					// Circle
					const r = fmtN((a + b) / 2);
					const hPart = h >= 0 ? `(x − ${hD})` : `(x + ${fmtN(Math.abs(h))})`;
					const kPart = parseFloat(kD) >= 0 ? `(y − ${kD})` : `(y + ${fmtN(Math.abs(parseFloat(kD)))})`;
					stroke.explicitForm = {
						type: 'circle',
						eq: `${hPart}² + ${kPart}² = ${fmtN((a + b) ** 2 / 4)}`,
						rmse,
					};
				} else {
					// Ellipse
					const aD = fmtN(a);
					const bD = fmtN(b);
					const hPart = h >= 0 ? `(x − ${hD})` : `(x + ${fmtN(Math.abs(h))})`;
					const kPart = parseFloat(kD) >= 0 ? `(y − ${kD})` : `(y + ${fmtN(Math.abs(parseFloat(kD)))})`;
					stroke.explicitForm = {
						type: 'ellipse',
						eq: `${hPart}²/${fmtN(a * a)} + ${kPart}²/${fmtN(b * b)} = 1`,
						rmse,
					};
				}
				return;
			}
		}
	}

	// ── Step D: Polynomial explicit fit ──────────────────────────────────────
	// Only runs for function-type strokes (monotonic enough in x or y).
	// Tries y=f(x) and x=f(y) orientations, picks whichever fits better.
	// Degrees 1→3; accepts lowest degree under RMSE threshold.
	if (stroke.curveType === 'function' || stroke.curveType === 'parametric') {
		const POLY_THRESHOLD = 0.12;

		// Helper: fit y = poly(x) or x = poly(y) for given orientation
		// orientation 'xy': independent=x, dependent=y
		// orientation 'yx': independent=y, dependent=x
		function tryPolyFit(orientation) {
			const independent = pts.map(p => orientation === 'xy' ? p.x : p.y);
			const dependent = pts.map(p => orientation === 'xy' ? p.y : p.x);
			const n = pts.length;
			let bestFit = null;

			for (let deg = 1; deg <= 3; deg++) {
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

				bestFit = { deg, coeffs, rmse };
				if (rmse <= POLY_THRESHOLD) break;
			}
			return bestFit;
		}

		const fitXY = tryPolyFit('xy'); // y = f(x)
		const fitYX = tryPolyFit('yx'); // x = f(y)

		// Pick the better-fitting orientation
		const fit = (!fitYX || fitXY.rmse <= fitYX.rmse) ? { ...fitXY, orientation: 'xy' }
			: { ...fitYX, orientation: 'yx' };

		if (fit && fit.rmse <= POLY_THRESHOLD) {
			// Build display equation with y-negation for math convention
			// For xy: coeffs are in world y (screen-down), negate all terms
			// For yx: independent axis is world y (negate input), dependent is x (no negate)
			const coeffs = fit.coeffs;
			const deg = fit.deg;
			const SUP = ['', '', '\u00b2', '\u00b3'];

			function buildPolyEq(depVar, indepVar, cs, negateCoeffs, negateInput) {
				// negateCoeffs: flip sign of all coefficients (y-axis inversion)
				// negateInput:  odd-power terms flip sign when input is negated
				const display = cs.map((c, i) => negateCoeffs ? -c : c).map((c, i) => {
					// if negateInput and i is odd, flip sign again ((-y)^odd = -(y^odd))
					return (negateInput && i % 2 === 1) ? -c : c;
				});

				const terms = [];
				for (let i = deg; i >= 0; i--) {
					const c = display[i];
					if (Math.abs(c) < 0.001 && i > 0) continue;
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

			let eq, type;
			if (fit.orientation === 'xy') {
				// dependent = world-y, negate for math convention; input = x, no negate
				const typeNames = ['line', 'parabola', 'cubic'];
				type = typeNames[deg - 1];
				eq = buildPolyEq('y', 'x', coeffs, true, false);
			} else {
				// dependent = world-x, no negate; input = world-y, negate for math convention
				const typeNames = ['line', 'parabola-x', 'cubic-x'];
				type = typeNames[deg - 1];
				eq = buildPolyEq('x', 'y', coeffs, false, true);
			}

			// Don't double-report lines already caught by Step B
			if (deg > 1 || !stroke.explicitForm) {
				stroke.explicitForm = { type, eq, rmse: fit.rmse };
				return;
			}
		}
	}

	// Parametric fallback — explicitForm stays null
}

// ── Step 4.3: Snapped point generation ────────────────────────────────────────────

/**
 * Given a stroke with explicitForm, generate stroke.snappedPoints —
 * a clean array of {x, y} world-space points sampled from the exact
 * mathematical curve. Sets stroke.snapped = true.
 * Does nothing if no explicitForm exists.
 */
function buildSnappedPoints(stroke) {
	if (!stroke.explicitForm) return;

	const pts = getWorldPoints(stroke);
	if (!pts || pts.length < 2) return;

	const SAMPLES = 200;
	const type = stroke.explicitForm.type;
	const snapped = [];

	if (type === 'horizontal') {
		// y = c  — horizontal line spanning x range
		const c = pts.reduce((s, p) => s + p.y, 0) / pts.length;
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		for (let i = 0; i <= SAMPLES; i++) {
			const x = xMin + (i / SAMPLES) * (xMax - xMin);
			snapped.push({ x, y: c });
		}

	} else if (type === 'vertical') {
		// x = c  — vertical line spanning y range
		const c = pts.reduce((s, p) => s + p.x, 0) / pts.length;
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));
		for (let i = 0; i <= SAMPLES; i++) {
			const y = yMin + (i / SAMPLES) * (yMax - yMin);
			snapped.push({ x: c, y });
		}

	} else if (type === 'line' || type === 'parabola' || type === 'cubic') {
		// y = f(x) — sample over x range
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		const deg = type === 'line' ? 1 : type === 'parabola' ? 2 : 3;
		const coeffs = refitPoly(pts, 'xy', deg);
		if (!coeffs) return;
		for (let i = 0; i <= SAMPLES; i++) {
			const x = xMin + (i / SAMPLES) * (xMax - xMin);
			snapped.push({ x, y: evaluatePolynomial(coeffs, x) });
		}

	} else if (type === 'parabola-x' || type === 'cubic-x') {
		// x = f(y) — sample over y range
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));
		const deg = type === 'parabola-x' ? 2 : 3;
		const coeffs = refitPoly(pts, 'yx', deg);
		if (!coeffs) return;
		for (let i = 0; i <= SAMPLES; i++) {
			const y = yMin + (i / SAMPLES) * (yMax - yMin);
			snapped.push({ x: evaluatePolynomial(coeffs, y), y });
		}

	} else if (type === 'circle' || type === 'ellipse') {
		// Parametric ellipse from bounding box
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));
		const h = (xMin + xMax) / 2;
		const k = (yMin + yMax) / 2;
		const a = (xMax - xMin) / 2;
		const b = (yMax - yMin) / 2;
		for (let i = 0; i <= SAMPLES; i++) {
			const angle = (i / SAMPLES) * Math.PI * 2;
			snapped.push({ x: h + a * Math.cos(angle), y: k + b * Math.sin(angle) });
		}
	}

	if (snapped.length > 0) {
		stroke.snappedPoints = snapped;
		stroke.snapped = true;
	}
}

/**
 * Compute key mathematical points for a recognized stroke.
 * Returns an array of { x, y, label } in world space (world y convention, +y down).
 * Only runs on strokes with explicitForm. Filters to viewport-visible points.
 */
function computeKeyPoints(stroke) {
	if (!stroke.explicitForm || !stroke.snapped) return [];

	const type = stroke.explicitForm.type;
	const pts = getWorldPoints(stroke);
	if (!pts || pts.length < 2) return [];

	const W = cssW();
	const H = cssH();

	// Math-convention y from world y: mathY = -worldY
	function inViewport(wx, wy) {
		const s = worldToScreen(wx, wy);
		return s.x >= 0 && s.x <= W && s.y >= 0 && s.y <= H;
	}

	const results = [];

	// ── x-intercepts: where world y ≈ 0 ──────────────────────────────────────
	function findXIntercepts(coeffsXY) {
		// coeffsXY: polynomial coefficients for y = f(x) in world space
		// We want f(x) = 0, i.e. world y = 0
		const deg = coeffsXY.length - 1;
		const xMinD = Math.min(...pts.map(p => p.x));
		const xMaxD = Math.max(...pts.map(p => p.x));

		if (deg === 1) {
			// Linear: a0 + a1*x = 0 → x = -a0/a1
			const x = -coeffsXY[0] / coeffsXY[1];
			if (isFinite(x) && x >= xMinD && x <= xMaxD) {
				results.push({ x, y: 0, label: 'x-intercept' });
			}
		} else if (deg === 2) {
			// Quadratic: a0 + a1*x + a2*x^2 = 0
			const [a0, a1, a2] = coeffsXY;
			const disc = a1 * a1 - 4 * a2 * a0;
			if (disc >= 0) {
				const sq = Math.sqrt(disc);
				[(-a1 + sq) / (2 * a2), (-a1 - sq) / (2 * a2)].forEach(x => {
					if (isFinite(x) && x >= xMinD && x <= xMaxD) {
						results.push({ x, y: 0, label: 'x-intercept' });
					}
				});
			}
		} else {
			// Cubic/higher: sample and find sign changes
			const xMin = Math.min(...pts.map(p => p.x));
			const xMax = Math.max(...pts.map(p => p.x));
			const STEPS = 500;
			let prevY = evaluatePolynomial(coeffsXY, xMin);
			for (let i = 1; i <= STEPS; i++) {
				const x = xMin + (i / STEPS) * (xMax - xMin);
				const y = evaluatePolynomial(coeffsXY, x);
				if (isFinite(prevY) && isFinite(y) && Math.sign(prevY) !== Math.sign(y)) {
					// Bisect
					let lo = x - (xMax - xMin) / STEPS, hi = x;
					for (let j = 0; j < 30; j++) {
						const mid = (lo + hi) / 2;
						const midY = evaluatePolynomial(coeffsXY, mid);
						if (Math.sign(midY) === Math.sign(prevY)) lo = mid; else hi = mid;
					}
					const xRoot = (lo + hi) / 2;
					// Only mark intercept if the root lies within the drawn x range
					if (xRoot >= xMin && xRoot <= xMax) {
						results.push({ x: xRoot, y: 0, label: 'x-intercept' });
					}
				}
				prevY = y;
			}
		}
	}

	// ── y-intercepts: where world x = 0 ──────────────────────────────────────
	function addYIntercept(coeffsXY) {
		// y = f(0) = a0
		const worldY = coeffsXY[0];
		if (isFinite(worldY)) results.push({ x: 0, y: worldY, label: 'y-intercept' });
	}

	// ── Vertex/extrema of y = f(x): where f'(x) = 0 ─────────────────────────
	function findExtrema(coeffsXY) {
		const deg = coeffsXY.length - 1;
		if (deg < 2) return;
		// Derivative coefficients
		const deriv = coeffsXY.slice(1).map((c, i) => c * (i + 1));
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));

		if (deriv.length === 1) {
			// Linear derivative → no extrema in a proper parabola (shouldn't happen)
			return;
		} else if (deriv.length === 2) {
			// Linear derivative: a + b*x = 0 → x = -a/b
			const x = -deriv[0] / deriv[1];
			if (isFinite(x) && x >= xMin - 0.5 && x <= xMax + 0.5) {
				const y = evaluatePolynomial(coeffsXY, x);
				if (isFinite(y)) {
					// World y is screen-down, so a positive second derivative means
					// the parabola opens downward in math convention → maximum.
					const label = deriv[1] > 0 ? 'maximum' : 'minimum';
					results.push({ x, y, label });
				}
			}
		} else {
			// Higher degree: sample derivative for sign changes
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
						// World y is screen-down: positive d2 → opens downward in math → maximum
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
		// y-intercept: only if x=0 is within the drawn x range
		if (xMin <= 0 && xMax >= 0) results.push({ x: 0, y: worldY, label: 'y-intercept' });
		// x-intercept: only if this line actually is y=0
		if (Math.abs(worldY) < 0.05 && xMin <= 0 && xMax >= 0) results.push({ x: 0, y: 0, label: 'x-intercept' });

	} else if (type === 'vertical') {
		const worldX = pts.reduce((s, p) => s + p.x, 0) / pts.length;
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));
		// x-intercept: only if the line's y range straddles world y=0
		if (yMin <= 0 && yMax >= 0) results.push({ x: worldX, y: 0, label: 'x-intercept' });
		// y-intercept: only if this line actually is x=0
		if (Math.abs(worldX) < 0.05 && yMin <= 0 && yMax >= 0) results.push({ x: 0, y: 0, label: 'y-intercept' });

	} else if (type === 'line' || type === 'parabola' || type === 'cubic') {
		const deg = type === 'line' ? 1 : type === 'parabola' ? 2 : 3;
		const coeffs = refitPoly(pts, 'xy', deg);
		if (!coeffs) return [];
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));
		// x-intercepts: only if the curve's y range straddles world y=0
		if (yMin <= 0 && yMax >= 0) findXIntercepts(coeffs);
		// y-intercept: only if x=0 is within the drawn x range
		if (xMin <= 0 && xMax >= 0) addYIntercept(coeffs);
		// extrema for parabola/cubic
		if (deg >= 2) findExtrema(coeffs);

	} else if (type === 'parabola-x' || type === 'cubic-x') {
		const deg = type === 'parabola-x' ? 2 : 3;
		const coeffs = refitPoly(pts, 'yx', deg);
		if (!coeffs) return [];
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));

		// x-intercept: only if the curve's y range straddles world y=0
		// AND the resulting x value falls within the drawn x range
		if (yMin <= 0 && yMax >= 0) {
			const x = evaluatePolynomial(coeffs, 0);
			if (isFinite(x) && x >= xMin - 0.5 && x <= xMax + 0.5) {
				results.push({ x, y: 0, label: 'x-intercept' });
			}
		}

		// y-intercepts: where x = f(y) = 0, i.e. find y values where the curve
		// crosses the y-axis (world x = 0). Scan for sign changes in f(y) over
		// the drawn y range, then bisect to find the crossing precisely.
		if (xMin <= 0 && xMax >= 0) {
			const STEPS = 500;
			let prevVal = evaluatePolynomial(coeffs, yMin);
			for (let i = 1; i <= STEPS; i++) {
				const y = yMin + (i / STEPS) * (yMax - yMin);
				const val = evaluatePolynomial(coeffs, y);
				if (isFinite(prevVal) && isFinite(val) && Math.sign(prevVal) !== Math.sign(val)) {
					let lo = y - (yMax - yMin) / STEPS, hi = y;
					for (let j = 0; j < 30; j++) {
						const mid = (lo + hi) / 2;
						const midVal = evaluatePolynomial(coeffs, mid);
						if (Math.sign(midVal) === Math.sign(prevVal)) lo = mid; else hi = mid;
					}
					const yStar = (lo + hi) / 2;
					if (isFinite(yStar)) {
						results.push({ x: 0, y: yStar, label: 'y-intercept' });
					}
				}
				prevVal = val;
			}
		}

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
					if (isFinite(xStar)) {
						// For x = f(y), label the turning point as "vertex" regardless
						// of whether x is at a local min or max — this matches math
						// convention where x = y² has a vertex, not a minimum/maximum.
						results.push({ x: xStar, y: yStar, label: 'vertex' });
					}
				}
				prevD = d;
			}
		}

	} else if (type === 'circle' || type === 'ellipse') {
		const xMin = Math.min(...pts.map(p => p.x));
		const xMax = Math.max(...pts.map(p => p.x));
		const yMin = Math.min(...pts.map(p => p.y));
		const yMax = Math.max(...pts.map(p => p.y));
		const h = (xMin + xMax) / 2;
		const k = (yMin + yMax) / 2;
		const a = (xMax - xMin) / 2;
		const b = (yMax - yMin) / 2;
		// 4 extrema: leftmost, rightmost, topmost, bottommost
		results.push({ x: h - a, y: k, label: 'leftmost' });
		results.push({ x: h + a, y: k, label: 'rightmost' });
		results.push({ x: h, y: k - b, label: 'topmost' });
		results.push({ x: h, y: k + b, label: 'bottommost' });
		// Center
		results.push({ x: h, y: k, label: 'center' });
		// x-intercepts: ellipse crosses x-axis where y=0 (world)
		const discX = 1 - ((0 - k) / b) ** 2;
		if (discX >= 0) {
			const dx = a * Math.sqrt(discX);
			results.push({ x: h - dx, y: 0, label: 'x-intercept' });
			results.push({ x: h + dx, y: 0, label: 'x-intercept' });
		}
		// y-intercepts: ellipse crosses y-axis where x=0 (world)
		const discY = 1 - ((0 - h) / a) ** 2;
		if (discY >= 0) {
			const dy = b * Math.sqrt(discY);
			results.push({ x: 0, y: k - dy, label: 'y-intercept' });
			results.push({ x: 0, y: k + dy, label: 'y-intercept' });
		}

	} else if (type === 'plotted') {
		// For user-plotted expressions, use the stored parsed fn if available
		// Fall back to sampling snappedPoints for x and y intercepts
		const snPts = stroke.snappedPoints;
		if (snPts && snPts.length > 1) {
			// x-intercepts via sign change on world y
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
			// y-intercept: where x crosses 0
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
			// Local extrema via sign change in dy/dx along sampled path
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

	// Deduplicate: remove points closer than 0.15 world units to each other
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
 * Re-fit a polynomial in world space (no display negation).
 * Returns raw coefficients for use in buildSnappedPoints.
 */
function refitPoly(pts, orientation, deg) {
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
const COEFF_DECIMALS = 1;     // decimal places in displayed coefficients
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
	// If an explicit form was recognized, use it as the primary display.
	// Parametric x(t)/y(t) is shown below in muted text as secondary.
	if (stroke.explicitForm) {
		const spline = stroke.spline;
		let note = '';
		if (spline && spline.segments.length > 0) {
			const midIdx = Math.floor(spline.segments.length / 2);
			const seg = spline.segments[midIdx];
			const ayFlipped = seg.ay.map(c => -c);
			note = formatPolynomial('x(t)', seg.ax) + '\n' + formatPolynomial('y(t)', ayFlipped);
		}
		stroke.equationStrings = {
			explicit: stroke.explicitForm.eq,
			x: null,
			y: null,
			note,
		};
		return;
	}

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
	const placeholder = document.getElementById('equation-placeholder');

	// Build a map of currently rendered cards by stroke index
	const existingCards = new Map();
	equationList.querySelectorAll('.eq-card').forEach(el => {
		const idx = parseInt(el.getAttribute('data-stroke-index'), 10);
		if (!isNaN(idx)) existingCards.set(idx, el);
	});

	// Collect which stroke indices are valid this render
	const validIndices = new Set();
	let validCount = 0;

	strokes.forEach((stroke, idx) => {
		if (!stroke.equationStrings) return;
		validCount++;
		validIndices.add(idx);

		if (existingCards.has(idx)) {
			// ── Update existing card in-place (no flash) ──
			const card = existingCards.get(idx);

			// Update data index in case strokes shifted
			card.setAttribute('data-stroke-index', idx);

			// Update editing highlight
			card.classList.toggle('editing', editingStrokeIndex === idx);
			// Update selected highlight
			card.classList.toggle('selected', selectedIndices.has(idx));

			// Update swatch color
			const swatch = card.querySelector('.eq-swatch');
			if (swatch) swatch.style.background = stroke.color || '#7c3aed';

			// Update equation text lines
			const body = card.querySelector('.eq-body');
			if (body) {
				// Prevent rebuilding the DOM on every render to ensure double-click works!
				const eqStr = JSON.stringify(stroke.equationStrings);
				if (body.dataset.eqStr !== eqStr) {
					body.dataset.eqStr = eqStr;
					body.innerHTML = '';

					if (stroke.equationStrings.explicit) {
						const explicitLine = document.createElement('div');
						explicitLine.className = 'eq-line';
						explicitLine.textContent = stroke.equationStrings.explicit;
						body.appendChild(explicitLine);
					} else {
						if (stroke.equationStrings.x) {
							const xLine = document.createElement('div');
							xLine.className = 'eq-line';
							xLine.textContent = stroke.equationStrings.x;
							body.appendChild(xLine);
						}
						if (stroke.equationStrings.y) {
							const yLine = document.createElement('div');
							yLine.className = 'eq-line';
							yLine.textContent = stroke.equationStrings.y;
							body.appendChild(yLine);
						}
					}

					if (stroke.equationStrings.note) {
						stroke.equationStrings.note.split('\n').forEach(line => {
							const noteLine = document.createElement('div');
							noteLine.className = 'eq-line';
							noteLine.style.color = 'var(--text-muted)';
							noteLine.style.fontSize = '0.78rem';
							noteLine.textContent = line;
							body.appendChild(noteLine);
						});
					}
				}
			}

			// Update snap toggle state
			const snapToggle = card.querySelector('.snap-toggle');
			if (snapToggle && stroke.explicitForm) {
				const snappedStr = String(stroke.snapped);
				if (snapToggle.dataset.snapped !== snappedStr) {
					snapToggle.dataset.snapped = snappedStr;
					snapToggle.title = stroke.snapped ? 'Show original' : 'Snap to curve';
					snapToggle.innerHTML = stroke.snapped
						? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2z"/><path d="M8 12h8M12 8v8"/></svg>`
						: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>`;
				}
			}

		} else {
			// ── Create new card ──
			const card = document.createElement('div');
			card.className = 'eq-card eq-card-new';
			card.setAttribute('data-stroke-index', idx);

			if (editingStrokeIndex === idx) card.classList.add('editing');

			card.addEventListener('mouseenter', () => {
				hoveredStrokeIndex = idx;
				startDimAnimation(0.28);
			});
			card.addEventListener('mouseleave', () => {
				startDimAnimation(1.0);
				// Delay clearing hoveredStrokeIndex until animation completes
				// so redraw() continues using dimOpacity during fade-out.
				const clearIdx = idx;
				setTimeout(() => {
					if (hoveredStrokeIndex === clearIdx) {
						hoveredStrokeIndex = null;
					}
				}, DIM_DURATION_MS + 20);
			});
			card.addEventListener('click', (e) => {
				if (e.target.closest('.snap-toggle')) return;
				e.preventDefault();

				if (e.shiftKey) {
					if (selectedIndices.has(idx)) selectedIndices.delete(idx);
					else selectedIndices.add(idx);
				} else {
					if (mode !== 'cursor') setMode('cursor');
					selectedIndices = new Set([idx]);
					if (selectedImageIndex !== null) {
						selectedImageIndex = null;
						imageDragState = null;
						renderImagePanel();
					}
				}

				renderEquationPanel();
				// Use a single unified timer for both actions so they coordinate correctly
				clearTimeout(_selPanelRevealTimer);
				_selPanelRevealTimer = setTimeout(() => {
					if (!_isDoubleClickPending) {
						if (!plotBar.classList.contains('hidden') && editingStrokeIndex !== idx) {
							closePlotBar();
						}
						renderSelectionPanel();
					}
				}, 220);
				redraw();
			});

			const swatch = document.createElement('div');
			swatch.className = 'eq-swatch';
			swatch.style.background = stroke.color || '#7c3aed';
			card.appendChild(swatch);

			// .selected class
			if (selectedIndices.has(idx)) card.classList.add('selected');
			else card.classList.remove('selected');

			const body = document.createElement('div');
			body.className = 'eq-body';
			body.dataset.eqStr = JSON.stringify(stroke.equationStrings);

			if (stroke.equationStrings.explicit) {
				const explicitLine = document.createElement('div');
				explicitLine.className = 'eq-line';
				explicitLine.textContent = stroke.equationStrings.explicit;
				body.appendChild(explicitLine);
			} else {
				if (stroke.equationStrings.x) {
					const xLine = document.createElement('div');
					xLine.className = 'eq-line';
					xLine.textContent = stroke.equationStrings.x;
					body.appendChild(xLine);
				}
				if (stroke.equationStrings.y) {
					const yLine = document.createElement('div');
					yLine.className = 'eq-line';
					yLine.textContent = stroke.equationStrings.y;
					body.appendChild(yLine);
				}
			}

			if (stroke.equationStrings.note) {
				stroke.equationStrings.note.split('\n').forEach(line => {
					const noteLine = document.createElement('div');
					noteLine.className = 'eq-line';
					noteLine.style.color = 'var(--text-muted)';
					noteLine.style.fontSize = '0.78rem';
					noteLine.textContent = line;
					body.appendChild(noteLine);
				});
			}

			card.appendChild(body);

			if (stroke.explicitForm) {
				const toggleSnap = document.createElement('button');
				toggleSnap.className = 'snap-toggle';
				toggleSnap.title = stroke.snapped ? 'Show original' : 'Snap to curve';
				toggleSnap.innerHTML = stroke.snapped
					? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2z"/><path d="M8 12h8M12 8v8"/></svg>`
					: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>`;
				toggleSnap.addEventListener('click', (e) => {
					e.stopPropagation();
					pushHistory();
					stroke.snapped = !stroke.snapped;
					renderEquationPanel();
					redraw();
				});
				card.appendChild(toggleSnap);
			}

			card.addEventListener('dblclick', (e) => {
				if (e.target.closest('.snap-toggle')) return;

				_isDoubleClickPending = true;
				clearTimeout(_selPanelRevealTimer);
				_selPanelRevealTimer = null;

				selectedIndices.clear();
				selectionDragState = null;
				if (selectedImageIndex !== null) {
					selectedImageIndex = null;
					imageDragState = null;
					renderImagePanel();
				}
				renderSelectionPanel();

				let expr = '';
				if (stroke.explicitForm?.raw) {
					expr = stroke.explicitForm.raw;
				} else if (stroke.explicitForm?.eq) {
					const orientation = stroke.explicitForm.type?.endsWith('-x') ? 'yx' : 'xy';
					expr = eqToTypable(stroke.explicitForm.eq, orientation);
				} else if (stroke.equationStrings?.explicit) {
					expr = eqToTypable(stroke.equationStrings.explicit, 'xy');
				}

				document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
				card.classList.add('editing');

				if (!plotBar.classList.contains('hidden')) {
					// Plot bar already open — swap content in-place, no close/reopen
					editingStrokeIndex = idx;
					plotInput.value = expr;
					plotInput.focus();
					plotInput.select();
					startDimAnimation(0.28);
				} else {
					openPlotBar(expr, idx);
				}

				renderEquationPanel();
				redraw();
				setTimeout(() => { _isDoubleClickPending = false; }, 0);
			});

			equationList.appendChild(card);
		}
	});

	// Remove cards for strokes that no longer exist
	existingCards.forEach((card, idx) => {
		if (!validIndices.has(idx)) card.remove();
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

	// Hide key point tooltip on zoom
	const tooltip = document.getElementById('key-point-tooltip');
	if (tooltip) tooltip.classList.remove('visible');

	updateZoomDisplay();
	redraw();
}

// ─── Erase Helpers ────────────────────────────────────────────────────────────

/**
 * Return the screen-space distance from point (sx, sy) to a stroke's closest point.
 */
function strokeScreenDistance(stroke, sx, sy) {
	let minD2 = Infinity;
	const pts = (stroke.snapped && stroke.snappedPoints?.length > 0)
		? stroke.snappedPoints
		: stroke.points;
	for (const pt of pts) {
		const { x: px, y: py } = worldToScreen(pt.x, pt.y);
		const d2 = (px - sx) ** 2 + (py - sy) ** 2;
		if (d2 < minD2) minD2 = d2;
	}
	return Math.sqrt(minD2);
}

/**
 * Find the nearest spline segment and knot to a screen point.
 * Returns null if no spline strokes exist.
 */
function findNearestSegment(sx, sy) {
	const SNAP_RADIUS = 40; // screen px
	let best = null;
	let bestD = Infinity;

	for (const stroke of strokes) {
		if (stroke.isPlotted) continue; // plotted strokes render from snappedPoints, not spline
		const spline = stroke.spline;
		if (!spline || spline.segments.length === 0) continue;

		const segs = spline.segments;
		for (let si = 0; si < segs.length; si++) {
			const seg = segs[si];
			// Sample 30 points along segment, find closest
			for (let i = 0; i <= 30; i++) {
				const u = i / 30;
				const wx = evaluatePolynomial(seg.ax, u);
				const wy = evaluatePolynomial(seg.ay, u);
				const sp2 = worldToScreen(wx, wy);
				const d = Math.hypot(sp2.x - sx, sp2.y - sy);
				if (d < bestD) {
					bestD = d;
					best = {
						stroke, seg, si, segCount: segs.length, u,
						t: seg.tStart + u * (seg.tEnd - seg.tStart)
					};
				}
			}
		}
	}
	return bestD < SNAP_RADIUS ? best : null;
}

/**
 * Find the nearest knot to a screen point across all spline strokes.
 */
function findNearestKnot(sx, sy) {
	const SNAP_RADIUS = 30;
	let best = null;
	let bestD = Infinity;

	for (const stroke of strokes) {
		const spline = stroke.spline;
		if (!spline) continue;
		spline.controlPoints.forEach((p, ki) => {
			const sp = worldToScreen(p.x, p.y);
			const d = Math.hypot(sp.x - sx, sp.y - sy);
			if (d < bestD) {
				bestD = d;
				best = { stroke, knot: p, ki, t: spline.tvals[ki] };
			}
		});
	}
	return bestD < SNAP_RADIUS ? best : null;
}

/**
 * Find the nearest open endpoint of any non-closed stroke,
 * within ENDPOINT_SNAP_RADIUS screen px of the given screen point.
 * Returns { strokeIdx, end, point } or null.
 */
const ENDPOINT_SNAP_RADIUS = 20; // screen px

function findNearestEndpoint(sx, sy) {
	let best = null;
	let bestD = Infinity;

	for (let i = 0; i < strokes.length; i++) {
		const stroke = strokes[i];
		if (stroke.curveType === 'closed') continue;
		const pts = (stroke.snapped && stroke.snappedPoints && stroke.snappedPoints.length > 0)
			? stroke.snappedPoints
			: stroke.points;
		if (!pts || pts.length < 1) continue;

		for (const end of ['first', 'last']) {
			const p = end === 'first' ? pts[0] : pts[pts.length - 1];
			const sp = worldToScreen(p.x, p.y);
			const d = Math.hypot(sp.x - sx, sp.y - sy);
			if (d < bestD && d < ENDPOINT_SNAP_RADIUS) {
				bestD = d;
				best = { strokeIdx: i, end, point: p };
			}
		}
	}
	return best;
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
		pushHistory();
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
		const erasePts = (stroke.snapped && stroke.snappedPoints?.length > 0)
			? stroke.snappedPoints
			: stroke.points;
		const keep = erasePts.map(pt => {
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
		const srcPts = (stroke.snapped && stroke.snappedPoints?.length > 0)
			? stroke.snappedPoints
			: stroke.points;
		let segment = [];
		for (let i = 0; i < srcPts.length; i++) {
			if (keep[i]) {
				segment.push(srcPts[i]);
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
		// Only push history if this call is NOT part of an active pointer-hold
		// session. During a session, history was already pushed once on pointerdown.
		if (!isPartialErasing) pushHistory();
		strokes = newStrokes;
		strokes.forEach(stroke => {
			// Re-run the full geometry pipeline for potentially new segments
			normalizeStroke(stroke);
			resampleStroke(stroke);
			buildCatmullRomSpline(stroke);
			classifyCurve(stroke);                   // Step 3.3: curve classification
			recognizeExplicitForm(stroke);
			buildSnappedPoints(stroke);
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

// ─── Selection Helpers ────────────────────────────────────────────────────────

/** Compute axis-aligned world-space bounding box for all selected strokes. */
function getSelectionWorldBBox() {
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const idx of selectedIndices) {
		const s = strokes[idx];
		if (!s) continue;
		const pts = (s.snapped && s.snappedPoints?.length > 0) ? s.snappedPoints : s.points;
		for (const p of pts) {
			if (p.x < minX) minX = p.x;
			if (p.y < minY) minY = p.y;
			if (p.x > maxX) maxX = p.x;
			if (p.y > maxY) maxY = p.y;
		}
	}
	if (!isFinite(minX)) return null;
	return { minX, minY, maxX, maxY };
}

/** Deep-copy points of all selected strokes for pre-drag snapshot. */
function deepCopySelectedStrokes() {
	const copies = new Map();
	for (const idx of selectedIndices) {
		const s = strokes[idx];
		if (!s) continue;
		copies.set(idx, {
			points: s.points.map(p => ({ x: p.x, y: p.y })),
			snappedPoints: s.snappedPoints
				? s.snappedPoints.map(p => ({ x: p.x, y: p.y }))
				: null,
			snapped: s.snapped,
			explicitForm: s.explicitForm ? JSON.parse(JSON.stringify(s.explicitForm)) : null,
		});
	}
	return copies;
}

/**
 * Return screen positions for the 8 bbox handles.
 * Layout (index order):  0─1─2
 *                        7   3
 *                        6─5─4
 */
function getHandleScreenPositions(bsx, bsy, bsw, bsh) {
	const cx = bsx + bsw / 2;
	const cy = bsy + bsh / 2;
	return [
		{ x: bsx, y: bsy }, // 0 TL
		{ x: cx, y: bsy }, // 1 TC
		{ x: bsx + bsw, y: bsy }, // 2 TR
		{ x: bsx + bsw, y: cy }, // 3 RC
		{ x: bsx + bsw, y: bsy + bsh }, // 4 BR
		{ x: cx, y: bsy + bsh }, // 5 BC
		{ x: bsx, y: bsy + bsh }, // 6 BL
		{ x: bsx, y: cy }, // 7 LC
	];
}

/** Hit-test the 8 handles; returns handle index or -1. */
function findHitHandle(sx, sy) {
	if (selectedIndices.size === 0) return -1;
	const bbox = getSelectionWorldBBox();
	if (!bbox) return -1;
	const PAD = 10;
	const tl = worldToScreen(bbox.minX, bbox.minY);
	const br = worldToScreen(bbox.maxX, bbox.maxY);
	const handles = getHandleScreenPositions(tl.x - PAD, tl.y - PAD, (br.x - tl.x) + PAD * 2, (br.y - tl.y) + PAD * 2);
	for (let i = 0; i < handles.length; i++) {
		if (Math.hypot(sx - handles[i].x, sy - handles[i].y) < 9) return i;
	}
	return -1;
}

/** Return index of closest stroke within radius screen px, or -1. */
function findStrokeAtScreenPoint(sx, sy, radius) {
	radius = radius ?? 14;
	let best = -1, bestD = Infinity;
	for (let i = 0; i < strokes.length; i++) {
		const d = strokeScreenDistance(strokes[i], sx, sy);
		if (d < radius && d < bestD) { bestD = d; best = i; }
	}
	return best;
}

/** Draw the selection bounding box and 8 resize handles. */
function renderSelectionOverlay() {
	if (selectedIndices.size === 0) return;
	const bbox = getSelectionWorldBBox();
	if (!bbox) return;

	const PAD = 10;
	const tl = worldToScreen(bbox.minX, bbox.minY);
	const br = worldToScreen(bbox.maxX, bbox.maxY);
	const bsx = tl.x - PAD, bsy = tl.y - PAD;
	const bsw = (br.x - tl.x) + PAD * 2;
	const bsh = (br.y - tl.y) + PAD * 2;

	ctx.save();
	// Dashed bbox
	ctx.strokeStyle = 'rgba(81, 95, 116, 0.75)';
	ctx.lineWidth = 1.5;
	ctx.setLineDash([5, 4]);
	ctx.strokeRect(bsx, bsy, bsw, bsh);
	ctx.setLineDash([]);

	// Handles
	const handles = getHandleScreenPositions(bsx, bsy, bsw, bsh);
	for (const h of handles) {
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(h.x - 4, h.y - 4, 9, 9);
		ctx.strokeStyle = 'rgba(69, 83, 104, 0.85)';
		ctx.lineWidth = 1.5;
		ctx.strokeRect(h.x - 4, h.y - 4, 9, 9);
	}
	ctx.restore();
}

/** Cursor style for each of the 8 handles. */
function getHandleCursor(hi) {
	return ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize',
		'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'][hi];
}

/**
 * Show or hide the selection contextual panel.
 * Populates color swatches and brush slider from first selected stroke.
 */
function renderSelectionPanel() {
	const panel = document.getElementById('selection-panel');
	if (!panel) return;
	if (selectedIndices.size === 0) {
		panel.classList.add('hidden');
		return;
	}
	panel.classList.remove('hidden');

	// Populate swatches from palette colors
	const swatchContainer = document.getElementById('sel-color-swatches');
	if (swatchContainer && swatchContainer.childElementCount === 0) {
		const PALETTE = ['#b22222', '#00113a', '#046307', '#5b0080', '#5c4033', '#d4af37', '#333333', '#515f74'];
		swatchContainer.innerHTML = '';
		PALETTE.forEach(col => {
			const dot = document.createElement('button');
			dot.className = 'sel-swatch-dot';
			dot.style.background = col;
			dot.title = col;
			dot.addEventListener('click', () => {
				applyColorToSelection(col);
				updateSelectionSwatchActive(col);
			});
			swatchContainer.appendChild(dot);
		});
	}

	// Reflect first selected stroke's color and width
	const firstIdx = [...selectedIndices][0];
	const firstStroke = strokes[firstIdx];
	if (firstStroke) {
		updateSelectionSwatchActive(firstStroke.color);
		const slider = document.getElementById('sel-brush-size');
		const label = document.getElementById('sel-brush-value');
		if (slider) slider.value = firstStroke.width;
		if (label) label.textContent = `${firstStroke.width}px`;
	}
}

function updateSelectionSwatchActive(color) {
	document.querySelectorAll('.sel-swatch-dot').forEach(d => {
		d.classList.toggle('active', d.style.background === color || d.title === color);
	});
}

function applyColorToSelection(color) {
	if (selectedIndices.size === 0) return;
	pushHistory();
	for (const idx of selectedIndices) {
		if (strokes[idx]) strokes[idx].color = color;
	}
	renderEquationPanel();
	redraw();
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
	modeCursorBtn.classList.toggle('active', mode === 'cursor');

	modeDrawBtn.setAttribute('aria-pressed', String(mode === 'draw'));
	modeEraseBtn.setAttribute('aria-pressed', String(mode === 'erase'));
	modeCursorBtn.setAttribute('aria-pressed', String(mode === 'cursor'));

	// Show erase sub-mode only in erase mode
	eraseSubmodeEl.classList.toggle('hidden', mode !== 'erase');

	// Canvas cursor class
	canvas.classList.remove('mode-draw', 'mode-erase', 'mode-erase-partial', 'mode-cursor');
	if (mode === 'erase') {
		canvas.classList.add(eraseMode === 'partial' ? 'mode-erase-partial' : 'mode-erase');
	} else {
		canvas.classList.add(`mode-${mode}`);
	}

	// Clear selection when leaving cursor mode
	if (mode !== 'cursor') {
		if (selectedIndices.size > 0) {
			selectedIndices.clear();
			selectionDragState = null;
			renderEquationPanel();
			renderSelectionPanel();
		}
		// Also deselect any selected image
		if (selectedImageIndex !== null) {
			selectedImageIndex = null;
			imageDragState = null;
		}
	}
	// Always re-evaluate the image panel — it hides itself when not in cursor mode
	renderImagePanel();

	// Update hint
	const hints = {
		draw: 'Click and drag to draw',
		erase: eraseMode === 'partial' ? 'Drag to brush-erase points' : 'Click a stroke to erase it',
		cursor: 'Click a curve to select  ·  Drag empty space to pan',
	};
	canvasHint.textContent = hints[mode];
	if (strokes.length > 0) canvasHint.classList.add('hidden');

	// Repaint immediately so handles/selections disappear without waiting for
	// the next pointer event.
	redraw();
}

// ─── Pointer Events ───────────────────────────────────────────────────────────

canvas.addEventListener('pointerdown', (e) => {
	e.preventDefault();
	canvas.setPointerCapture(e.pointerId);
	activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

	// Any pointer contact counts as a canvas interaction
	markInteracted();

	isPickingColor = false; // They clicked the canvas, force reset
	const palette = document.getElementById('palette');
	const brushControl = document.getElementById('brush-control');
	if (palette) palette.classList.remove('visible');
	if (brushControl) brushControl.classList.remove('visible');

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

		// Snap to nearest endpoint if close enough
		const ep = findNearestEndpoint(sp.x, sp.y);
		if (ep) {
			const targetStroke = strokes[ep.strokeIdx];
			const snapPts = (targetStroke.snapped && targetStroke.snappedPoints?.length > 0)
				? targetStroke.snappedPoints
				: targetStroke.points;
			const snapPoint = ep.end === 'first' ? snapPts[0] : snapPts[snapPts.length - 1];

			// Determine which RAW endpoint the snap point is closest to.
			// buildSnappedPoints orders snappedPoints by x (xMin→xMax) regardless of the
			// original drawing direction, so snapped 'last' may correspond to raw 'first'
			// (e.g. when the stroke was drawn right-to-left). Using the snapped ep.end
			// directly for trimming would strip the wrong side and create a path jump.
			const rawPtsForSnap = targetStroke.points;
			const rawFirst = rawPtsForSnap[0];
			const rawLast = rawPtsForSnap[rawPtsForSnap.length - 1];
			const dFirst = Math.hypot(snapPoint.x - rawFirst.x, snapPoint.y - rawFirst.y);
			const dLast = Math.hypot(snapPoint.x - rawLast.x, snapPoint.y - rawLast.y);
			const rawEnd = dFirst <= dLast ? 'first' : 'last';

			currentStroke = {
				color: targetStroke.color,
				width: targetStroke.width,
				points: [snapPoint],
				_continueFrom: { ...ep, point: snapPoint, rawEnd },
			};
		} else {
			currentStroke = { color: activeColor, width: brushWidth, points: [wp] };
		}
		continuationTarget = null;
		redraw();
	} else if (mode === 'erase') {
		if (eraseMode === 'partial') {
			// Push one history snapshot at the start of the drag session.
			// erasePartialAt() will NOT call pushHistory() during the drag.
			isPartialErasing = true;
			pushHistory();
			erasePartialAt(sp.x, sp.y);
		} else {
			eraseAt(sp.x, sp.y);
		}
	} else if (mode === 'cursor') {
		// ── Priority: stroke handle > stroke body > image handle > image body > pan ──
		// Strokes are always easier to select; images capture clicks only on regions
		// not covered by a stroke.
		if (activePointers.size > 1) return; // let pinch-zoom handle multi-touch

		// ── 1. Stroke resize handle (only when strokes are selected) ──
		const hi = findHitHandle(sp.x, sp.y);
		if (hi !== -1) {
			// Start handle drag (scale/resize)
			const bbox = getSelectionWorldBBox();
			const { minX, minY, maxX, maxY } = bbox;
			const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
			const refPoints = [
				{ x: minX, y: minY }, { x: cx, y: minY },
				{ x: maxX, y: minY }, { x: maxX, y: cy },
				{ x: maxX, y: maxY }, { x: cx, y: maxY },
				{ x: minX, y: maxY }, { x: minX, y: cy },
			];
			const anchorPoints = [
				{ x: maxX, y: maxY }, { x: cx, y: maxY },
				{ x: minX, y: maxY }, { x: minX, y: cy },
				{ x: minX, y: minY }, { x: cx, y: minY },
				{ x: maxX, y: minY }, { x: maxX, y: cy },
			];
			selectionDragState = {
				type: 'handle',
				handleIdx: hi,
				bbox,
				refWorld: refPoints[hi],
				anchorWorld: anchorPoints[hi],
				origStrokes: deepCopySelectedStrokes(),
				hasMoved: false,
			};
			return;
		}

		// ── 2. Stroke body ──
		const hitIdx = findStrokeAtScreenPoint(sp.x, sp.y);
		if (hitIdx !== -1) {
			if (e.shiftKey) {
				if (selectedIndices.has(hitIdx)) selectedIndices.delete(hitIdx);
				else selectedIndices.add(hitIdx);
			} else {
				selectedIndices = new Set([hitIdx]);
			}
			selectedImageIndex = null; // deselect any image
			// Start potential move drag
			const wp2 = screenToWorld(sp.x, sp.y);
			selectionDragState = {
				type: 'move',
				startWorldX: wp2.x, startWorldY: wp2.y,
				origStrokes: deepCopySelectedStrokes(),
				hasMoved: false,
			};
			renderEquationPanel();
			clearTimeout(_selPanelRevealTimer);
			_selPanelRevealTimer = setTimeout(() => {
				if (!_isDoubleClickPending) {
					// Close the plot bar if it was editing a different stroke
					if (!plotBar.classList.contains('hidden') && editingStrokeIndex !== hitIdx) {
						closePlotBar();
					}
					renderSelectionPanel();
				}
			}, 220);
			renderImagePanel();
			redraw();
			return;
		}

		// ── 3. Image resize handle (only when an image is selected) ──
		if (selectedImageIndex !== null && overlayImages[selectedImageIndex]) {
			const oi = overlayImages[selectedImageIndex];
			const imgHi = findImageHandle(oi, sp.x, sp.y);
			if (imgHi !== -1) {
				imageDragState = {
					type: 'handle',
					handleIdx: imgHi,
					origImg: serializeImage(oi),
					preSnapshot: { strokes: JSON.parse(JSON.stringify(strokes)), images: overlayImages.map(serializeImage) },
					hasMoved: false,
				};
				return;
			}
		}

		// ── 4. Image body ──
		let hitImgIdx = -1;
		for (let i = overlayImages.length - 1; i >= 0; i--) {
			if (pointInImage(overlayImages[i], sp.x, sp.y)) { hitImgIdx = i; break; }
		}
		if (hitImgIdx !== -1) {
			selectedImageIndex = hitImgIdx;
			selectedIndices.clear();
			const oi = overlayImages[hitImgIdx];
			const wp2 = screenToWorld(sp.x, sp.y);
			imageDragState = {
				type: 'move',
				origImg: serializeImage(oi),
				startWX: wp2.x, startWY: wp2.y,
				preSnapshot: { strokes: JSON.parse(JSON.stringify(strokes)), images: overlayImages.map(serializeImage) },
				hasMoved: false,
			};
			renderEquationPanel();
			renderSelectionPanel();
			renderImagePanel();
			redraw();
			return;
		}

		// Empty canvas: clear selection AND image selection, start pan
		if (!e.shiftKey && (selectedIndices.size > 0 || selectedImageIndex !== null)) {
			selectedIndices.clear();
			selectedImageIndex = null;
			imageDragState = null;
			renderEquationPanel();
			renderSelectionPanel();
			renderImagePanel();
			redraw();
		}
		if (activePointers.size === 1) {
			panStart = sp;
			panOffsetStart = { x: xOffset, y: yOffset };
			selectionDragState = { type: 'pan' };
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

	// Key point hover detection
	const kpHit = findHoveredKeyPoint(sp.x, sp.y);
	if (kpHit !== hoveredKeyPoint) {
		hoveredKeyPoint = kpHit;
		const tooltip = document.getElementById('key-point-tooltip');
		if (tooltip) {
			if (kpHit) {
				const mathY = -kpHit.worldY; // convert world→math convention for display
				tooltip.innerHTML =
					`<span class="kp-tooltip-label">${kpHit.label}</span>` +
					`<span class="kp-tooltip-coords">(${kpHit.worldX.toFixed(1)}, ${mathY.toFixed(1)})</span>`;
				tooltip.style.left = e.clientX + 'px';
				tooltip.style.top = e.clientY + 'px';
				tooltip.classList.add('visible');
			} else {
				tooltip.classList.remove('visible');
			}
		}
	} else if (kpHit) {
		// Update position while still hovering same point
		const tooltip = document.getElementById('key-point-tooltip');
		if (tooltip) {
			tooltip.style.left = e.clientX + 'px';
			tooltip.style.top = e.clientY + 'px';
		}
	}

	// Segment + knot hover detection
	const nearSeg = findNearestSegment(sp.x, sp.y);
	const nearKnot = findNearestKnot(sp.x, sp.y);

	if (nearSeg) {
		const prev = hoveredSegment;
		hoveredSegment = nearSeg;
		// Only redraw if segment changed
		if (!prev || prev.seg !== nearSeg.seg) redraw();

		let info = `seg ${nearSeg.si + 1}/${nearSeg.segCount}  t=${nearSeg.t.toFixed(1)}`;
		if (nearKnot) {
			info += `  knot ${nearKnot.ki}  (${nearKnot.knot.x.toFixed(1)}, ${(-nearKnot.knot.y).toFixed(1)})`;
		}
		segmentDisplay.textContent = info;
	} else {
		if (hoveredSegment) {
			hoveredSegment = null;
			redraw();
		}
		segmentDisplay.textContent = '';
	}

	// Endpoint snap detection (draw mode only)
	if (mode === 'draw' && !isDrawing) {
		const ep = findNearestEndpoint(sp.x, sp.y);
		if (ep !== continuationTarget) {
			continuationTarget = ep;
			redraw();
		}
	}

	// Pinch-to-zoom (two active pointers)
	if (activePointers.size === 2) {
		e.preventDefault();
		const [a, b] = [...activePointers.values()];
		const dist = Math.hypot(a.x - b.x, a.y - b.y);
		const midX = (a.x + b.x) / 2 - canvas.getBoundingClientRect().left;
		const midY = (a.y + b.y) / 2 - canvas.getBoundingClientRect().top;

		if (lastPinchDist > 0) {
			// Zoom around midpoint
			const factor = dist / lastPinchDist;
			applyZoom(factor, midX, midY);

			// Pan: translate by midpoint movement
			if (lastPinchMid) {
				xOffset += midX - lastPinchMid.x;
				yOffset += midY - lastPinchMid.y;
				redraw();
			}
		}
		lastPinchDist = dist;
		lastPinchMid = { x: midX, y: midY };
		return;
	}
	lastPinchDist = 0;
	lastPinchMid = null;

	if (mode === 'draw' && isDrawing && currentStroke) {
		e.preventDefault();
		if (continuationTarget !== null) { continuationTarget = null; redraw(); }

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
	} else if (mode === 'cursor') {
		// Image drag handling
		if (imageDragState) {
			e.preventDefault();
			const oi = overlayImages[selectedImageIndex];
			if (!oi) { imageDragState = null; }
			else if (imageDragState.type === 'move') {
				const dx = wp.x - imageDragState.startWX;
				const dy = wp.y - imageDragState.startWY;
				if (!imageDragState.hasMoved && (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05)) {
					imageDragState.hasMoved = true;
				}
				if (imageDragState.hasMoved) {
					const orig = imageDragState.origImg;
					oi.worldX = orig.worldX + dx;
					oi.worldY = orig.worldY + dy;
					redraw();
				}
			} else if (imageDragState.type === 'handle') {
				// Resize: each handle anchors the opposite corner/edge
				const orig = imageDragState.origImg;
				const hi = imageDragState.handleIdx;
				// Anchor is the handle diagonally (or directly) opposite
				const oppositeMap = [4, 5, 6, 7, 0, 1, 2, 3];
				const anchorHandleIdx = oppositeMap[hi];
				const origHandles = [
					{ x: orig.worldX, y: orig.worldY }, // TL
					{ x: orig.worldX + orig.worldW / 2, y: orig.worldY }, // T
					{ x: orig.worldX + orig.worldW, y: orig.worldY }, // TR
					{ x: orig.worldX + orig.worldW, y: orig.worldY + orig.worldH / 2 }, // R
					{ x: orig.worldX + orig.worldW, y: orig.worldY + orig.worldH }, // BR
					{ x: orig.worldX + orig.worldW / 2, y: orig.worldY + orig.worldH }, // B
					{ x: orig.worldX, y: orig.worldY + orig.worldH }, // BL
					{ x: orig.worldX, y: orig.worldY + orig.worldH / 2 }, // L
				];
				const anchor = origHandles[anchorHandleIdx];
				// Determine which axes this handle controls
				const movesX = (hi !== 1 && hi !== 5); // not top/bottom mid
				const movesY = (hi !== 3 && hi !== 7); // not left/right mid
				let newX = orig.worldX, newY = orig.worldY;
				let newW = orig.worldW, newH = orig.worldH;
				if (movesX) {
					const rawW = Math.abs(wp.x - anchor.x);
					newW = Math.max(0.5, rawW);
					newX = Math.min(wp.x, anchor.x);
				}
				if (movesY) {
					const rawH = Math.abs(wp.y - anchor.y);
					newH = Math.max(0.5, rawH);
					newY = Math.min(wp.y, anchor.y);
				}
				oi.worldX = newX; oi.worldY = newY;
				oi.worldW = newW; oi.worldH = newH;
				imageDragState.hasMoved = true;
				redraw();
			}
			return;
		}

		if (selectionDragState) {
			e.preventDefault();
			const { type } = selectionDragState;
			if (type === 'move') {
				const dx = wp.x - selectionDragState.startWorldX;
				const dy = wp.y - selectionDragState.startWorldY;
				if (!selectionDragState.hasMoved && (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05)) {
					selectionDragState.hasMoved = true;
					// Hide UI panels during move
					clearTimeout(_selPanelRevealTimer);
					if (!plotBar.classList.contains('hidden')) closePlotBar();
					const selPanel = document.getElementById('selection-panel');
					if (selPanel) selPanel.classList.add('hidden');
				}
				if (selectionDragState.hasMoved) {
					for (const [idx, orig] of selectionDragState.origStrokes) {
						const s = strokes[idx];
						if (!s) continue;
						s.points = orig.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
						if (orig.snappedPoints) {
							s.snappedPoints = orig.snappedPoints.map(p => ({ x: p.x + dx, y: p.y + dy }));
						}
						if (s.spline) {
							s.spline.controlPoints = orig.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
						}
						// Preserve snapped and explicitForm so computeKeyPoints()
						// keeps running and recalculates intercepts from the new position
						s.snapped = orig.snapped !== undefined ? orig.snapped : s.snapped;
						s.explicitForm = orig.explicitForm || s.explicitForm;
					}
					redraw();
				}
			} else if (type === 'handle') {
				const { anchorWorld, refWorld } = selectionDragState;
				const dxRef = refWorld.x - anchorWorld.x;
				const dyRef = refWorld.y - anchorWorld.y;

				if (!selectionDragState.hasMoved) {
					// Hide UI panels during resize
					clearTimeout(_selPanelRevealTimer);
					if (!plotBar.classList.contains('hidden')) closePlotBar();
					const selPanel = document.getElementById('selection-panel');
					if (selPanel) selPanel.classList.add('hidden');
				}
				let scaleX = 1, scaleY = 1;
				if (Math.abs(dxRef) > 1e-6) {
					scaleX = Math.max(0.01, (wp.x - anchorWorld.x) / dxRef);
				}
				if (Math.abs(dyRef) > 1e-6) {
					scaleY = Math.max(0.01, (wp.y - anchorWorld.y) / dyRef);
				}
				for (const [idx, orig] of selectionDragState.origStrokes) {
					const s = strokes[idx];
					if (!s) continue;
					s.points = orig.points.map(p => ({
						x: anchorWorld.x + (p.x - anchorWorld.x) * scaleX,
						y: anchorWorld.y + (p.y - anchorWorld.y) * scaleY,
					}));
					if (orig.snappedPoints) {
						s.snappedPoints = orig.snappedPoints.map(p => ({
							x: anchorWorld.x + (p.x - anchorWorld.x) * scaleX,
							y: anchorWorld.y + (p.y - anchorWorld.y) * scaleY,
						}));
					}
					if (s.spline) {
						s.spline.controlPoints = orig.points.map(p => ({
							x: anchorWorld.x + (p.x - anchorWorld.x) * scaleX,
							y: anchorWorld.y + (p.y - anchorWorld.y) * scaleY,
						}));
					}
					// Preserve snapped and explicitForm so computeKeyPoints()
					// keeps running and recalculates intercepts from the new position
					s.snapped = orig.snapped !== undefined ? orig.snapped : s.snapped;
					s.explicitForm = orig.explicitForm || s.explicitForm;
				}
				selectionDragState.hasMoved = true;
				redraw();
			} else if (type === 'pan') {
				e.preventDefault();
				xOffset = panOffsetStart.x + (sp.x - panStart.x);
				yOffset = panOffsetStart.y + (sp.y - panStart.y);
				redraw();
			}
		} else {
			// Live cursor feedback: image handle > stroke handle > stroke > default
			if (selectedImageIndex !== null && overlayImages[selectedImageIndex]) {
				const hi = findImageHandle(overlayImages[selectedImageIndex], sp.x, sp.y);
				if (hi !== -1) { canvas.style.cursor = 'nwse-resize'; return; }
			}
			for (let i = overlayImages.length - 1; i >= 0; i--) {
				if (pointInImage(overlayImages[i], sp.x, sp.y)) { canvas.style.cursor = 'move'; return; }
			}
			const hh = findHitHandle(sp.x, sp.y);
			if (hh !== -1) {
				canvas.style.cursor = getHandleCursor(hh);
			} else if (findStrokeAtScreenPoint(sp.x, sp.y) !== -1) {
				canvas.style.cursor = selectedIndices.size > 0 ? 'move' : 'pointer';
			} else {
				canvas.style.cursor = '';
			}
		}
	}
});

canvas.addEventListener('pointerup', (e) => {
	activePointers.delete(e.pointerId);
	lastPinchDist = 0;
	lastPinchMid = null;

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

			if (currentStroke._continueFrom) {
				// ── Merge with existing stroke ──
				pushHistory();
				const { strokeIdx, rawEnd } = currentStroke._continueFrom;
				const target = strokes[strokeIdx];

				// New points drawn — drop the seed (index 0) which duplicates the snap point
				const newPts = currentStroke.points.slice(1);
				if (newPts.length === 0) {
					// Nothing drawn, abort
				} else {
					// Build merged point array with NO duplicate at the seam.
					// Use rawEnd (not the snapped ep.end) to determine which side of the raw
					// stroke.points array to trim. rawEnd reflects true geometric proximity
					// to the snap point; the snapped ep.end can be inverted relative to the
					// raw order when buildSnappedPoints reorders points by x (xMin→xMax)
					// while the stroke was drawn in the opposite direction.
					// Also strip 2 points from the target boundary to eliminate near-duplicates
					// that confuse the Catmull-Rom phantom tangent calculation.
					const STRIP = 2;
					if (rawEnd === 'first') {
						const trimmed = target.points.slice(STRIP);
						target.points = [...newPts.reverse(), ...trimmed];
					} else {
						const trimmed = target.points.slice(0, target.points.length - STRIP);
						target.points = [...trimmed, ...newPts];
					}

					// Reset snap state — shape has changed
					target.snapped = false;
					target.snappedPoints = null;
					target.explicitForm = null;

					// Re-run full pipeline
					normalizeStroke(target);
					resampleStroke(target);
					buildCatmullRomSpline(target);
					classifyCurve(target);
					recognizeExplicitForm(target);
					buildSnappedPoints(target);
					generateEquationStrings(target);
				}
			} else {
				// ── New stroke ──
				// Snapshot BEFORE committing so undo correctly removes this stroke.
				pushHistory();
				normalizeStroke(currentStroke);          // Step 2.1: remove near-duplicates
				resampleStroke(currentStroke);            // Step 2.2: uniform arc-length samples
				buildCatmullRomSpline(currentStroke);     // Step 3.1: centripetal Catmull-Rom spline
				classifyCurve(currentStroke);             // Step 3.3: curve classification
				recognizeExplicitForm(currentStroke);     // Step A: explicit form scaffold
				buildSnappedPoints(currentStroke);        // Step 4.3: snap to recognized shape
				generateEquationStrings(currentStroke);   // Step 3.2: format equation strings
				strokes.push(currentStroke);
			}

			continuationTarget = null;
		}
		currentStroke = null;
		updateStrokeCount();
		updateHint();
		renderEquationPanel();                      // Step 3.2: update left pane
		redraw();
	} else if (mode === 'cursor') {
		// Commit image drag
		if (imageDragState) {
			if (imageDragState.hasMoved) {
				pushHistorySnapshot(imageDragState.preSnapshot);
			}
			imageDragState = null;
			canvas.style.cursor = '';
			redraw();
		}

		if (selectionDragState) {
			const { type, hasMoved } = selectionDragState;
			if ((type === 'move' || type === 'handle') && hasMoved) {
				// origStrokes was captured at drag-start (pre-modification).
				// Serialize it directly as the undo snapshot so undoing reverts
				// to the positions the strokes had BEFORE the drag began.
				const { origStrokes } = selectionDragState;
				const preSnapshot = JSON.parse(JSON.stringify(strokes)).map((s, i) => {
					if (origStrokes.has(i)) {
						const orig = origStrokes.get(i);
						return Object.assign({}, s, {
							points: orig.points.map(p => ({ x: p.x, y: p.y })),
							snappedPoints: orig.snappedPoints
								? orig.snappedPoints.map(p => ({ x: p.x, y: p.y }))
								: null,
							snapped: orig.snapped,
							explicitForm: orig.explicitForm
								? JSON.parse(JSON.stringify(orig.explicitForm))
								: null,
						});
					}
					return s;
				});
				// Wrap with current image state so stroke-drag undo never loses images
				pushHistorySnapshot({ strokes: preSnapshot, images: overlayImages.map(serializeImage) });
				// Re-run full math pipeline on each transformed stroke
				for (const [idx] of origStrokes) {
					const s = strokes[idx];
					if (!s) continue;
					s.snapped = false;
					s.snappedPoints = null;
					s.explicitForm = null;
					normalizeStroke(s);
					resampleStroke(s);
					buildCatmullRomSpline(s);
					classifyCurve(s);
					recognizeExplicitForm(s);
					buildSnappedPoints(s);
					generateEquationStrings(s);
				}
				updateStrokeCount();
				renderEquationPanel();
				renderSelectionPanel();
			} else if (type === 'pan') {
				canvas.classList.remove('panning');
				panStart = null;
				panOffsetStart = null;
			}
			selectionDragState = null;
			canvas.style.cursor = '';
			redraw();
		}
	}
	// End any active partial-erase session so future pointerdowns get a fresh snapshot
	if (isPartialErasing) isPartialErasing = false;
});

canvas.addEventListener('pointercancel', (e) => {
	activePointers.delete(e.pointerId);
	lastPinchDist = 0;
	lastPinchMid = null;
	isDrawing = false;
	currentStroke = null;
	panStart = null;
	panOffsetStart = null;
	canvas.classList.remove('panning');
	isPartialErasing = false;
	selectionDragState = null;
	imageDragState = null;
	canvas.style.cursor = '';
	redraw();
});

canvas.addEventListener('dblclick', (e) => {
	if (mode === 'cursor') {
		const sp = getScreenPoint(e);
		const hitIdx = findStrokeAtScreenPoint(sp.x, sp.y);
		if (hitIdx !== -1) {
			const stroke = strokes[hitIdx];

			_isDoubleClickPending = true;
			clearTimeout(_selPanelRevealTimer);
			_selPanelRevealTimer = null;

			selectedIndices.clear();
			selectionDragState = null;
			if (selectedImageIndex !== null) {
				selectedImageIndex = null;
				imageDragState = null;
				renderImagePanel();
			}
			renderSelectionPanel();

			let expr = '';
			if (stroke.explicitForm?.raw) {
				expr = stroke.explicitForm.raw;
			} else if (stroke.explicitForm?.eq) {
				const orientation = stroke.explicitForm.type?.endsWith('-x') ? 'yx' : 'xy';
				expr = eqToTypable(stroke.explicitForm.eq, orientation);
			} else if (stroke.equationStrings?.explicit) {
				expr = eqToTypable(stroke.equationStrings.explicit, 'xy');
			}

			document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
			document.querySelectorAll('.eq-card').forEach(c => {
				if (parseInt(c.getAttribute('data-stroke-index'), 10) === hitIdx) {
					c.classList.add('editing');
				}
			});

			if (!plotBar.classList.contains('hidden')) {
				editingStrokeIndex = hitIdx;
				plotInput.value = expr;
				plotInput.focus();
				plotInput.select();
				startDimAnimation(0.28);
			} else {
				openPlotBar(expr, hitIdx);
			}
			renderEquationPanel();
			redraw();
			setTimeout(() => { _isDoubleClickPending = false; }, 0);
		}
	}
});

canvas.addEventListener('pointerleave', (e) => {
	if (!isDrawing && !panStart) coordsDisplay.textContent = '';
	hoveredKeyPoint = null;
	const tooltip = document.getElementById('key-point-tooltip');
	if (tooltip) tooltip.classList.remove('visible');
});

// ─── Wheel Zoom ───────────────────────────────────────────────────────────────

canvas.addEventListener('wheel', (e) => {
	e.preventDefault();
	const sp = getScreenPoint(e);
	const modeScale = e.deltaMode === 2 ? 600 : e.deltaMode === 1 ? 16 : 1;

	if (e.ctrlKey) {
		// Pinch-to-zoom (trackpad pinch or Ctrl+scroll)
		const delta = e.deltaY * modeScale;
		const rawFactor = Math.exp(-delta * 0.015);
		const factor = Math.min(1.10, Math.max(1 / 1.10, rawFactor));
		applyZoom(factor, sp.x, sp.y);
	} else {
		// Two-finger scroll — pan
		xOffset -= e.deltaX * modeScale;
		yOffset -= e.deltaY * modeScale;

		// Hide key point tooltip on pan
		const tooltip = document.getElementById('key-point-tooltip');
		if (tooltip) tooltip.classList.remove('visible');

		markInteracted();
		redraw();
	}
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

const palette = document.getElementById('palette');
const brushControl = document.getElementById('brush-control');
const colorBtn = document.getElementById('color-btn');
const brushBtn = document.getElementById('brush-btn');
let isPickingColor = false;

document.addEventListener('click', (e) => {
	if (palette && colorBtn && !colorBtn.contains(e.target)) {
		isPickingColor = false; // They clicked completely outside, safe to reset and dismiss
		palette.classList.remove('visible');
	}
	if (brushControl && brushBtn && !brushBtn.contains(e.target)) brushControl.classList.remove('visible');
});

if (colorBtn) {
	colorBtn.addEventListener('click', (e) => {
		if (e.target.closest('.flyout-panel')) return;
		palette.classList.toggle('visible');
		if (brushControl) brushControl.classList.remove('visible');
	});
}
if (brushBtn) {
	brushBtn.addEventListener('click', (e) => {
		if (e.target.closest('.flyout-panel')) return;
		brushControl.classList.toggle('visible');
		if (palette) palette.classList.remove('visible');
	});
}

let activeDotForColorPicker = null;

colorPicker.addEventListener('input', (e) => {
	if (activeDotForColorPicker) {
		const val = e.target.value;
		activeDotForColorPicker.dataset.color = val;
		activeDotForColorPicker.style.background = val;
		setActiveColor(val);
	} else {
		setActiveColor(e.target.value);
	}
});

colorPicker.addEventListener('change', (e) => {
	if (activeDotForColorPicker) {
		activeDotForColorPicker = null; // Native picker closed physically, but don't reset isPickingColor yet
	}
});

paletteDots.forEach(dot => {
	dot.addEventListener('click', () => {
		setActiveColor(dot.dataset.color);
	});
	dot.addEventListener('dblclick', () => {
		isPickingColor = true;
		activeDotForColorPicker = dot;
		colorPicker.click();
	});
});

brushSlider.addEventListener('input', (e) => {
	brushWidth = Number(e.target.value);
	const circle = document.getElementById('brush-icon-circle');
	if (circle) circle.setAttribute('r', Math.min(8, Math.max(1.5, brushWidth / 2)));
});

modeDrawBtn.addEventListener('click', () => setMode('draw'));
modeEraseBtn.addEventListener('click', () => setMode('erase'));
modeCursorBtn.addEventListener('click', () => setMode('cursor'));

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

document.getElementById('export-csv-btn').addEventListener('click', exportLastStrokeAsCSV);
document.getElementById('export-canvas-btn').addEventListener('click', exportCanvas);
document.getElementById('import-canvas-btn').addEventListener('click', () => {
	document.getElementById('import-canvas-input').click();
});
document.getElementById('import-canvas-input').addEventListener('change', (e) => {
	const file = e.target.files[0];
	if (file) importCanvas(file);
	e.target.value = '';
});

undoBtn.addEventListener('click', () => {
	if (undoStack.length === 0) return;
	// Snapshot current state as the redo entry BEFORE restoring
	const currentSnapshot = { strokes: JSON.parse(JSON.stringify(strokes)), images: overlayImages.map(serializeImage) };
	redoStack.push(currentSnapshot);
	if (redoStack.length > MAX_HISTORY) redoStack.shift();
	const snapshot = undoStack.pop();
	// Support old bare-array snapshots for editingStrokeIndex length check
	const snapStrokes = Array.isArray(snapshot) ? snapshot : snapshot.strokes;
	if (editingStrokeIndex !== null && editingStrokeIndex >= snapStrokes.length) {
		closePlotBar();
	}
	restoreSnapshot(snapshot);
	updateHistoryButtons();
});

redoBtn.addEventListener('click', () => {
	if (redoStack.length === 0) return;
	// Snapshot current state as the undo entry BEFORE restoring
	undoStack.push({ strokes: JSON.parse(JSON.stringify(strokes)), images: overlayImages.map(serializeImage) });
	if (undoStack.length > MAX_HISTORY) undoStack.shift();
	const snapshot = redoStack.pop();
	// Support old bare-array snapshots for editingStrokeIndex length check
	const snapStrokes = Array.isArray(snapshot) ? snapshot : snapshot.strokes;
	if (editingStrokeIndex !== null && editingStrokeIndex >= snapStrokes.length) {
		closePlotBar();
	}
	restoreSnapshot(snapshot);
	updateHistoryButtons();
});

clearBtn.addEventListener('click', () => {
	if (strokes.length === 0 && !currentStroke && overlayImages.length === 0) return;
	closePlotBar();
	pushHistory();
	strokes = [];
	currentStroke = null;
	isDrawing = false;
	selectedIndices.clear();
	selectionDragState = null;
	overlayImages = [];
	selectedImageIndex = null;
	imageDragState = null;
	updateStrokeCount();
	updateHint();
	renderEquationPanel();
	renderSelectionPanel();
	renderImagePanel();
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
document.getElementById('add-fn-btn').addEventListener('click', () => {
	if (!plotBar.classList.contains('hidden') && editingStrokeIndex === null) {
		closePlotBar();
	} else {
		// Clear other selections so the UI doesn't visually overlap
		if (selectedIndices.size > 0 || selectedImageIndex !== null) {
			selectedIndices.clear();
			selectedImageIndex = null;
			imageDragState = null;
			renderEquationPanel();
			renderSelectionPanel();
			renderImagePanel();
			redraw();
		}
		editingStrokeIndex = null;
		document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
		openPlotBar();
	}
});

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
			// Snapshot before adding so undo can remove the imported stroke.
			pushHistory();
			const csvStroke = { color: activeColor, width: brushWidth, points: points, isCSV: true };
			normalizeStroke(csvStroke);          // Step 2.1: filter non-finite points
			buildCSVSamples(csvStroke);          // Step 2.3: exact CSV points — NOT resampled
			buildCatmullRomSpline(csvStroke);    // Interpolating spline through every knot
			assertSplineInterpolates(csvStroke); // Lock invariant: curve must pass through all points
			classifyCurve(csvStroke);
			recognizeExplicitForm(csvStroke);
			buildSnappedPoints(csvStroke);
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

// ─── Image Upload ─────────────────────────────────────────────────────────────

(function () {
	const imgUploadBtn = document.getElementById('img-upload-btn');
	const imgFileInput = document.getElementById('img-file-input');
	if (!imgUploadBtn || !imgFileInput) return;

	imgUploadBtn.addEventListener('click', () => imgFileInput.click());

	imgFileInput.addEventListener('change', (e) => {
		const file = e.target.files[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = (evt) => {
			const src = evt.target.result;
			const img = new Image();
			img.onload = () => {
				pushHistory();
				// Place image centred on viewport, 20 world units wide
				const wW = 20;
				const wH = wW * (img.naturalHeight / img.naturalWidth);
				const wX = screenToWorld(cssW() / 2, cssH() / 2).x - wW / 2;
				const wY = screenToWorld(cssW() / 2, cssH() / 2).y - wH / 2;
				overlayImages.push({
					id: _newImgId(),
					img,
					src,
					worldX: wX, worldY: wY,
					worldW: wW, worldH: wH,
					opacity: 1.0,
				});
				// Auto-select the newly added image, switch to cursor mode, dismiss hint
				selectedImageIndex = overlayImages.length - 1;
				setMode('cursor');
				markInteracted(); // permanently hides the canvas hint
				renderImagePanel();
				redraw();
			};
			img.src = src;
		};
		reader.readAsDataURL(file);
		e.target.value = ''; // reset so same file can be re-uploaded
	});
})();

async function traceImageCurves() {
	const oi = overlayImages[selectedImageIndex];
	if (!oi) return;

	const btn = document.getElementById('img-trace-btn');
	if (btn) { btn.textContent = 'Detecting…'; btn.disabled = true; }

	// Draw image to offscreen canvas to get base64
	const offscreen = document.createElement('canvas');
	offscreen.width = oi.img.naturalWidth;
	offscreen.height = oi.img.naturalHeight;
	const offCtx = offscreen.getContext('2d');
	offCtx.drawImage(oi.img, 0, 0);
	const base64 = offscreen.toDataURL('image/jpeg', 0.85).split(',')[1];

	// ── Prompt ────────────────────────────────────────────────────────────────
	// We ask for two categories of curve:
	//   "explicit"  → y = f(x) or x = f(y)  — handled by parseExpressionInput
	//   "implicit"  → circle / ellipse described by centre + radii
	//                 (these cannot be written as a single explicit function)
	//
	// The prompt deliberately avoids asking for implicit algebraic strings like
	// "(x-h)^2/a^2 + (y-k)^2/b^2 = 1" because parseExpressionInput can't eval
	// those.  Instead we request numeric parameters that we sample ourselves.
	const TRACE_PROMPT = `Analyse this mathematical graph image carefully.
 
Identify every clearly visible curve. For each one return a JSON object with these exact fields:
 
For lines, parabolas, cubics, sine/cosine waves, and any curve expressible as y = f(x) or x = f(y):
  {
    "kind": "explicit",
    "type": "line" | "parabola" | "cubic" | "sine" | "cosine" | "other",
    "equation": "<typable expression — MUST start with 'y = ' or 'x = ', e.g. 'y = 2*x^2 - 3*x + 1'>"
  }
 
For circles and ellipses (which cannot be written as a single explicit function):
  {
    "kind": "implicit",
    "type": "circle" | "ellipse",
    "cx": <number — x coordinate of centre, standard math axes>,
    "cy": <number — y coordinate of centre, standard math axes>,
    "rx": <number — x-axis radius or semi-axis>,
    "ry": <number — y-axis radius or semi-axis>
  }
 
Rules:
- Use standard math convention: positive y is up.
- For the "equation" field use only: +  -  *  /  ^  ()  x  y  sin  cos  tan  sqrt  abs  pi  e
- Implicit multiplication like 2x must be written as 2*x.
- Do NOT include implicit algebraic forms like "(x-1)^2 + y^2 = 4" — use the kind/cx/cy/rx/ry format instead.
- If the graph has axis labels or tick marks, use them to calibrate coordinates.
- Return ONLY a valid JSON array with no markdown, no explanation, no extra keys.
 
Example output:
[
  {"kind":"explicit","type":"parabola","equation":"y = x^2 - 2"},
  {"kind":"explicit","type":"line","equation":"y = 2*x + 1"},
  {"kind":"implicit","type":"circle","cx":0,"cy":0,"rx":3,"ry":3}
]`;

	try {
		const { GoogleGenAI } = await import('https://esm.sh/@google/genai');

		const apiKey = sessionStorage.getItem('gemini_api_key');
		if (!apiKey) {
			document.getElementById('settings-btn')?.click();
			showToast('No Gemini API key found. Add yours in Settings.', 'warning', 5000);
			throw new Error('No Gemini API key set.');
		}
		const ai = new GoogleGenAI({ apiKey });

		const result = await ai.models.generateContent({
			model: 'gemini-2.5-flash',
			contents: [{
				role: 'user',
				parts: [
					{ text: TRACE_PROMPT },
					{ inlineData: { mimeType: 'image/jpeg', data: base64 } },
				],
			}],
		});

		const raw = result.text || '';
		const clean = raw.replace(/```json|```/g, '').trim();
		const curves = JSON.parse(clean);

		if (!Array.isArray(curves) || curves.length === 0) {
			throw new Error('No curves detected in this image.');
		}

		// One history snapshot covers all curves added in this trace session
		pushHistory();

		const TRACE_COLORS = ['#b22222', '#046307', '#5b0080', '#00113a', '#d4af37', '#5c4033'];
		let added = 0;

		curves.forEach((curve, i) => {
			const color = TRACE_COLORS[i % TRACE_COLORS.length];

			// ── Branch A: explicit  y = f(x)  or  x = f(y) ───────────────────
			if (curve.kind === 'explicit') {
				const expr = (curve.equation || '').trim();
				if (!expr) return;

				const parsed = parseExpressionInput(expr);
				if (!parsed) {
					console.warn('[Trace] Could not parse expression:', expr);
					return;
				}

				// Build a stroke by sampling the function over the visible range
				// (same as what the plot bar does, but without touching plotInput)
				const W = cssW(), H = cssH(), SAMPLES = 400;
				const points = [];
				if (parsed.orientation === 'xy') {
					const xMin = screenToWorld(0, 0).x;
					const xMax = screenToWorld(W, 0).x;
					for (let s = 0; s <= SAMPLES; s++) {
						const x = xMin + (s / SAMPLES) * (xMax - xMin);
						const yMath = parsed.fn(x);
						if (!isFinite(yMath)) continue;
						const y = -yMath; // world: +y down
						if (worldToScreen(x, y).y < -H * 2 || worldToScreen(x, y).y > H * 3) continue;
						points.push({ x, y });
					}
				} else {
					const yWorldMin = screenToWorld(0, H).y;
					const yWorldMax = screenToWorld(0, 0).y;
					for (let s = 0; s <= SAMPLES; s++) {
						const yWorld = yWorldMin + (s / SAMPLES) * (yWorldMax - yWorldMin);
						const x = parsed.fn(-yWorld);
						if (!isFinite(x)) continue;
						if (worldToScreen(x, yWorld).x < -W * 2 || worldToScreen(x, yWorld).x > W * 3) continue;
						points.push({ x, y: yWorld });
					}
				}
				if (points.length < 2) return;

				const stroke = {
					color,
					width: 2,
					points,
					isPlotted: true,
					plottedExpr: expr,
					plottedRaw: expr,
				};

				// Run the full standard pipeline — same as commitPlottedStroke but
				// without the pushHistory / editingStrokeIndex side-effects
				normalizeStroke(stroke);
				resampleStroke(stroke);
				buildCatmullRomSpline(stroke);
				classifyCurve(stroke);
				// Let recognizeExplicitForm run first so we get the canonical type,
				// then override only the display equation with the user-facing expr.
				recognizeExplicitForm(stroke);
				// Preserve the user-supplied expression as the primary label, but
				// keep whatever type recognizeExplicitForm resolved (line/parabola/etc.)
				// so the snap-toggle and key-point logic work correctly.
				stroke.explicitForm = {
					type: stroke.explicitForm?.type || curve.type || 'plotted',
					eq: expr,
					rmse: stroke.explicitForm?.rmse ?? 0,
					raw: expr,
				};
				buildSnappedPoints(stroke);
				// generateEquationStrings respects explicitForm and produces the same
				// card format (explicit line + optional parametric note) as hand-drawn strokes
				generateEquationStrings(stroke);

				strokes.push(stroke);
				added++;
				return;
			}

			// ── Branch B: implicit  circle / ellipse ──────────────────────────
			// Sample the parametric form  (h + rx·cos θ,  k + ry·sin θ)
			// in world space (world y = −math y) and feed through the full pipeline.
			if (curve.kind === 'implicit') {
				const cx = Number(curve.cx ?? 0);
				const cy = Number(curve.cy ?? 0);  // math convention
				const rx = Math.abs(Number(curve.rx ?? 1));
				const ry = Math.abs(Number(curve.ry ?? 1));
				if (!isFinite(cx) || !isFinite(cy) || rx < 1e-6 || ry < 1e-6) return;

				const SAMPLES = 200;
				const points = [];
				for (let s = 0; s <= SAMPLES; s++) {
					const theta = (s / SAMPLES) * Math.PI * 2;
					points.push({
						x: cx + rx * Math.cos(theta),
						y: -(cy + ry * Math.sin(theta)), // world: flip y
					});
				}

				const stroke = { color, width: 2, points };

				normalizeStroke(stroke);
				resampleStroke(stroke);
				buildCatmullRomSpline(stroke);
				classifyCurve(stroke);
				recognizeExplicitForm(stroke);
				buildSnappedPoints(stroke);
				generateEquationStrings(stroke);

				strokes.push(stroke);
				added++;
			}
		});

		if (added === 0) throw new Error('Detected curves could not be plotted — check the console for details.');

		updateStrokeCount();
		updateHint();
		renderEquationPanel();
		redraw();

	} catch (err) {
		console.error('[Draw2Function] traceImageCurves error:', err);

		// Classify the error into a human-readable toast message
		const msg = (err.message || '').toLowerCase();
		const errStr = String(err).toLowerCase();
		const status = err.status || err.statusCode || err.code || 0;

		// Don't double-toast — the "no API key" path already showed its own toast
		const isNoKey = msg.includes('no gemini api key set');

		// Detect invalid/bad key via message, stringified error, or HTTP status
		const isInvalidKey =
			status === 400 ||
			status === 401 ||
			msg.includes('api_key_invalid') ||
			msg.includes('invalid api key') ||
			msg.includes('api key not valid') ||
			msg.includes('api_key') ||
			msg.includes('invalid_api_key') ||
			msg.includes('unauthorized') ||
			msg.includes('unauthenticated') ||
			errStr.includes('api_key_invalid') ||
			errStr.includes('invalid_api_key') ||
			errStr.includes('api key') ||
			errStr.includes('[400]') ||
			errStr.includes('[401]');

		if (!isNoKey) {
			let toastMsg, toastType;

			if (isInvalidKey) {
				toastMsg = 'Invalid API key. Please check your Gemini key in Settings.';
				toastType = 'error';
				// Auto-open settings so the user can fix it immediately
				setTimeout(() => document.getElementById('settings-btn')?.click(), 400);
			} else if (status === 403 || msg.includes('permission') || msg.includes('forbidden') || msg.includes('quota') || errStr.includes('[403]')) {
				toastMsg = 'API access denied or quota exceeded. Check your Gemini key permissions.';
				toastType = 'error';
			} else if (status === 429 || msg.includes('rate limit') || msg.includes('resource_exhausted') || msg.includes('too many requests') || errStr.includes('[429]')) {
				toastMsg = 'Rate limit reached. Wait a moment and try again.';
				toastType = 'warning';
			} else if (status >= 500 || msg.includes('internal') || msg.includes('server error') || msg.includes('unavailable')) {
				toastMsg = 'Gemini service error. Please try again in a moment.';
				toastType = 'warning';
			} else if (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('network')) {
				toastMsg = 'Network error. Check your internet connection and try again.';
				toastType = 'warning';
			} else if (msg.includes('no curves detected')) {
				toastMsg = 'No curves detected in this image. Try uploading a clearer graph.';
				toastType = 'info';
			} else if (msg.includes('could not be plotted')) {
				toastMsg = 'Curves were detected but could not be plotted. Check the console for details.';
				toastType = 'warning';
			} else if (msg.includes('json') || msg.includes('parse') || msg.includes('unexpected token')) {
				toastMsg = 'Unexpected response from Gemini. Please try again.';
				toastType = 'warning';
			} else {
				toastMsg = 'Curve detection failed: ' + (err.message || 'Unknown error');
				toastType = 'error';
			}

			showToast(toastMsg, toastType, 6000);
		}
	} finally {
		if (btn) { btn.textContent = 'Trace curves'; btn.disabled = false; }
	}
}

// ─── Image Panel Controls ─────────────────────────────────────────────────────

(function () {
	const slider = document.getElementById('img-opacity-slider');
	const label = document.getElementById('img-opacity-value');
	const delBtn = document.getElementById('img-delete-btn');

	let _opacityPending = false;

	if (slider) {
		slider.addEventListener('input', () => {
			const oi = overlayImages[selectedImageIndex];
			if (!oi) return;
			if (!_opacityPending) { pushHistory(); _opacityPending = true; }
			oi.opacity = Number(slider.value) / 100;
			if (label) label.textContent = `${slider.value}%`;
			redraw();
		});
		slider.addEventListener('change', () => { _opacityPending = false; });
	}

	if (delBtn) {
		delBtn.addEventListener('click', () => {
			if (selectedImageIndex === null || !overlayImages[selectedImageIndex]) return;
			pushHistory();
			overlayImages.splice(selectedImageIndex, 1);
			selectedImageIndex = null;
			imageDragState = null;
			renderImagePanel();
			redraw();
		});
	}

	const traceBtn = document.getElementById('img-trace-btn');
	if (traceBtn) {
		traceBtn.addEventListener('click', traceImageCurves);
	}
})();

// ─── Keyboard Shortcuts ───────────────────────────────────────────────────────

document.addEventListener('keydown', (e) => {
	// P toggles the plot bar even when the input is focused
	if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'p') {
		e.preventDefault();
		if (plotBar.classList.contains('hidden')) openPlotBar();
		else closePlotBar();
		return;
	}

	// Don't hijack shortcuts when user is typing in an input
	if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

	// Undo
	if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
		e.preventDefault();
		undoBtn.click();
	}
	// Redo
	if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
		e.preventDefault();
		redoBtn.click();
	}
	// Mode shortcuts
	if (!e.ctrlKey && !e.metaKey && !e.altKey) {
		switch (e.key.toLowerCase()) {
			case 'd': setMode('draw'); break;
			case 'e': setMode('erase'); break;
			case ' ':
				e.preventDefault();
				setMode('cursor');
				break;
			case '=':
			case '+': applyZoom(ZOOM_STEP, cssW() / 2, cssH() / 2); break;
			case '-':
			case '_': applyZoom(1 / ZOOM_STEP, cssW() / 2, cssH() / 2); break;
			case '0': zoomResetBtn.click(); break;
			case 'backspace':
				// Delete selected image first; fall through to stroke delete if none selected
				if (selectedImageIndex !== null && overlayImages[selectedImageIndex]) {
					e.preventDefault();
					pushHistory();
					overlayImages.splice(selectedImageIndex, 1);
					selectedImageIndex = null;
					imageDragState = null;
					renderImagePanel();
					redraw();
				} else if (selectedIndices.size > 0) {
					e.preventDefault();
					selDeleteBtn.click();
				}
				break;
		}
	}
});

// ─── Resize Handling ──────────────────────────────────────────────────────────

const resizeObserver = new ResizeObserver(() => resizeCanvas());
resizeObserver.observe(canvas.parentElement);
window.addEventListener('resize', resizeCanvas);

// ─── Selection Panel Controls ─────────────────────────────────────────────────

const selBrushSize = document.getElementById('sel-brush-size');
const selBrushValue = document.getElementById('sel-brush-value');
const selDeleteBtn = document.getElementById('sel-delete-btn');
const selColorCustomBtn = document.getElementById('sel-color-custom-btn');
const selColorPickerEl = document.getElementById('sel-color-picker');

if (selBrushSize) {
	let _selWidthPending = false;
	selBrushSize.addEventListener('input', () => {
		const w = Number(selBrushSize.value);
		if (selBrushValue) selBrushValue.textContent = `${w}px`;
		// Push history once at the start of a width-adjustment gesture
		if (!_selWidthPending) {
			pushHistory();
			_selWidthPending = true;
		}
		for (const idx of selectedIndices) {
			if (strokes[idx]) strokes[idx].width = w;
		}
		redraw();
	});
	selBrushSize.addEventListener('change', () => {
		_selWidthPending = false;
	});
}

if (selDeleteBtn) {
	selDeleteBtn.addEventListener('click', () => {
		if (selectedIndices.size === 0) return;
		pushHistory();
		// Remove in reverse so indices don't shift
		const sorted = [...selectedIndices].sort((a, b) => b - a);
		for (const idx of sorted) strokes.splice(idx, 1);
		selectedIndices.clear();
		selectionDragState = null;
		updateStrokeCount();
		updateHint();
		renderEquationPanel();
		renderSelectionPanel();
		redraw();
	});
}

if (selColorCustomBtn && selColorPickerEl) {
	selColorCustomBtn.addEventListener('click', () => selColorPickerEl.click());
	selColorPickerEl.addEventListener('input', (e) => {
		applyColorToSelection(e.target.value);
		updateSelectionSwatchActive(e.target.value);
	});
}

// ─── Init ─────────────────────────────────────────────────────────────────────

(function init() {
	setActiveColor(activeColor);
	brushSlider.value = brushWidth;
	const circle = document.getElementById('brush-icon-circle');
	if (circle) circle.setAttribute('r', Math.min(8, Math.max(1.5, brushWidth / 2)));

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

	plotBar.classList.add('hidden');
	setMode('draw');
	updateHint();
	updateStrokeCount();
	updateZoomDisplay();
	redraw();

	paletteDots.forEach(dot => {
		if (dot.dataset.color === activeColor) dot.classList.add('active');
	});

	updateHistoryButtons();
	console.log('[Draw2Function] Step 1.3 ready. Scale:', scale.toFixed(2), 'px/unit');

	// ── Shortcuts popup ──────────────────────────────────────────────────────
	const shortcutsPopup = document.getElementById('shortcuts-popup');
	const shortcutsClose = document.getElementById('shortcuts-close');
	const appNameChip = document.getElementById('app-name-chip');

	if (appNameChip && shortcutsPopup && shortcutsClose) {
		appNameChip.style.cursor = 'pointer';

		appNameChip.addEventListener('click', (e) => {
			// Don't re-trigger if the click is inside the popup itself
			if (e.target.closest('#shortcuts-popup')) return;
			e.stopPropagation(); // Prevent bubbling to document listener
			shortcutsPopup.classList.toggle('hidden');
		});

		shortcutsClose.addEventListener('click', (e) => {
			e.stopPropagation();
			shortcutsPopup.classList.add('hidden');
		});

		// Close on outside click
		document.addEventListener('click', (e) => {
			if (!appNameChip.contains(e.target)) {
				shortcutsPopup.classList.add('hidden');
			}
		});

		// Close on Escape
		document.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') shortcutsPopup.classList.add('hidden');
		});
	}
})();

// ─── Public API (for Step 2) ──────────────────────────────────────────────────

/**
 * Returns a deep copy of all strokes in world-space coordinates.
 * Step 2 (curve fitting) will call this.
 */
function getStrokes() {
	return JSON.parse(JSON.stringify(strokes));
}

function exportCanvas() {
	if (strokes.length === 0 && overlayImages.length === 0) return;
	const payload = strokes.map(s => {
		const entry = {
			color: s.color,
			width: s.width,
			points: s.points.filter(p => isFinite(p.x) && isFinite(p.y)),
		};
		if (s.isCSV) entry.isCSV = true;
		if (s.isPlotted) entry.isPlotted = true;
		if (s.plottedRaw) entry.plottedRaw = s.plottedRaw;
		return entry;
	});
	const blob = new Blob([JSON.stringify({ strokes: payload, images: overlayImages.map(serializeImage) }, null, 2)], { type: 'application/json' });
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = 'canvas.json';
	a.click();
	URL.revokeObjectURL(a.href);
}

function importCanvas(file) {
	const reader = new FileReader();
	reader.onload = (e) => {
		let payload;
		try {
			payload = JSON.parse(e.target.result);
		} catch {
			console.warn('[Draw2Function] importCanvas: invalid JSON.');
			return;
		}

		// Support both formats:
		//   old: bare array of strokes
		//   new: { strokes: [...], images: [...] }
		const strokePayload = Array.isArray(payload) ? payload : (payload.strokes || []);
		const imagePayload = Array.isArray(payload) ? [] : (payload.images || []);

		if (strokePayload.length === 0 && imagePayload.length === 0) {
			console.warn('[Draw2Function] importCanvas: empty or non-array payload.');
			return;
		}

		// Snapshot current state before merging so one undo reverts the import.
		pushHistory();

		for (const entry of strokePayload) {
			if (!Array.isArray(entry.points) || entry.points.length === 0) continue;
			const s = {
				color: entry.color || '#515f74',
				width: typeof entry.width === 'number' ? entry.width : 3,
				points: entry.points.filter(p => isFinite(p.x) && isFinite(p.y)),
			};
			if (!s.points.length) continue;

			if (entry.isPlotted && entry.plottedRaw) {
				const parsed = parseExpressionInput(entry.plottedRaw);
				if (parsed) {
					const rebuilt = buildPlottedStroke(parsed, s.color, s.width);
					if (rebuilt) {
						// Bypass commitPlottedStroke (it calls pushHistory internally).
						// Run the pipeline manually and append directly to strokes[].
						normalizeStroke(rebuilt);
						resampleStroke(rebuilt);
						buildCatmullRomSpline(rebuilt);
						classifyCurve(rebuilt);
						recognizeExplicitForm(rebuilt);
						rebuilt.explicitForm = { type: 'plotted', eq: entry.plottedRaw, rmse: 0, raw: entry.plottedRaw };
						buildSnappedPoints(rebuilt);
						rebuilt.equationStrings = { explicit: entry.plottedRaw, x: null, y: null, note: '' };
						strokes.push(rebuilt);
						continue;
					}
				}
			}

			if (entry.isCSV) {
				s.isCSV = true;
				normalizeStroke(s);
				buildCSVSamples(s);
				buildCatmullRomSpline(s);
				assertSplineInterpolates(s);
			} else {
				normalizeStroke(s);
				resampleStroke(s);
				buildCatmullRomSpline(s);
			}
			classifyCurve(s);
			recognizeExplicitForm(s);
			buildSnappedPoints(s);
			generateEquationStrings(s);
			strokes.push(s);
		}

		// Rehydrate images
		Promise.all(imagePayload.map(rehydrateImage)).then(loaded => {
			const valid = loaded.filter(Boolean);
			overlayImages.push(...valid);
			renderImagePanel();
			redraw();
		});

		updateStrokeCount();
		updateHint();
		renderEquationPanel();
		redraw();
	};
	reader.readAsText(file);
}

function exportLastStrokeAsCSV() {
	const stroke = strokes[strokes.length - 1];
	if (!stroke) return;

	// Priority order for export points:
	// 1. snappedPoints — mathematically exact fitted curve (parabola, line, etc.)
	// 2. points        — raw world-space points (hand-drawn or CSV original)
	// For CSV strokes, snappedPoints holds the recognized curve if snap is on;
	// otherwise fall back to the original CSV input points.
	const exportPts = (stroke.snapped && stroke.snappedPoints && stroke.snappedPoints.length > 0)
		? stroke.snappedPoints
		: stroke.points;

	if (!exportPts || exportPts.length === 0) return;

	// Filter out any non-finite points defensively
	const validPts = exportPts.filter(p => isFinite(p.x) && isFinite(p.y));
	if (validPts.length === 0) return;

	// World y is screen-down; CSV convention is math-up, so negate y on export
	const rows = validPts.map(p => `${p.x.toFixed(1)},${(-p.y).toFixed(1)}`);

	const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = 'stroke.csv';
	a.click();
	URL.revokeObjectURL(a.href); // release memory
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

// Global click outside listener to cleanly deselect when clicking empty spaces
document.addEventListener('click', (e) => {
	const isPlotBar = e.target.closest('#plot-bar');
	const isEqCard = e.target.closest('.eq-card');
	const isCanvas = e.target.closest('#drawing-canvas');

	// If the user clicked a stroke on the canvas in cursor mode, the pointerdown
	// handler already scheduled renderSelectionPanel() via _selPanelRevealTimer.
	// Don't stomp that timer here — let it run so the selection panel opens.
	const isCanvasStrokeHit = isCanvas && mode === 'cursor' && (() => {
		const sp = getScreenPoint(e);
		return findStrokeAtScreenPoint(sp.x, sp.y) !== -1;
	})();

	if (!isPlotBar && !isEqCard && !e.target.closest('#add-fn-btn') && !plotBar.classList.contains('hidden') && !isCanvasStrokeHit) {
		clearTimeout(_selPanelRevealTimer);
		_selPanelRevealTimer = setTimeout(() => {
			if (!_isDoubleClickPending) {
				closePlotBar();
			}
		}, 220);
	}

	// If the user interacted with a dedicated component, let its specific handler run
	if (isEqCard ||
		e.target.closest('#drawing-canvas') ||
		e.target.closest('.toolbar') ||
		isPlotBar ||
		e.target.closest('button')) {
		return;
	}

	// Deselect curve/image
	if (selectedIndices.size > 0 || selectedImageIndex !== null) {
		selectedIndices.clear();
		selectedImageIndex = null;
		imageDragState = null;
		cleared = true;
	}

	if (cleared) {
		renderEquationPanel();
		renderSelectionPanel();
		renderImagePanel();
		redraw();
	}
});

// ─── Settings Modal ───────────────────────────────────────────────────────────

(function () {
	const modal = document.getElementById('settings-modal');
	const closeBtn = document.getElementById('settings-close');
	const settingsBtn = document.getElementById('settings-btn');
	const input = document.getElementById('gemini-key-input');
	const saveBtn = document.getElementById('gemini-key-save');
	if (!modal || !settingsBtn) return;

	// Never pre-fill with the saved key — show empty input every time
	input.value = '';

	settingsBtn.addEventListener('click', () => {
		input.value = ''; // always open empty — key is stored but not shown
		modal.classList.remove('hidden');
		modal.style.display = 'flex';
		setTimeout(() => input.focus(), 50);
	});

	function closeModal() {
		modal.classList.add('hidden');
		modal.style.display = '';
	}

	closeBtn.addEventListener('click', closeModal);
	modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
	document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

	saveBtn.addEventListener('click', () => {
		const key = input.value.trim();
		if (key) {
			sessionStorage.setItem('gemini_api_key', key);
			input.value = ''; // clear immediately — never show the key again
			closeModal();
			showToast('API key saved for this session.', 'success');
		} else {
			// Highlight empty input
			input.style.borderColor = 'rgba(178,34,34,0.6)';
			setTimeout(() => { input.style.borderColor = ''; }, 1200);
			showToast('Please enter a valid API key.', 'warning');
		}
	});
	input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveBtn.click(); });
})();