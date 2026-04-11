/**
 * renderer.js — Draw2Function canvas drawing layer
 *
 * Everything that touches ctx. Reads state but never mutates it.
 * Imports pure math from math.js; reads viewport/state from app.js globals.
 *
 * Dependency order: math.js ← renderer.js ← ui.js ← app.js
 */

import { state } from './state.js';

import { evaluatePolynomial, computeKeyPoints } from './math.js';

// ─── Viewport helpers (kept here to avoid a separate viewport.js file) ────────

/** Convert screen coords → world coords */
export function screenToWorld(sx, sy) {
    return {
        x: (sx - state.xOffset) / state.scale,
        y: (sy - state.yOffset) / state.scale,
    };
}

/** Convert world coords → screen coords */
export function worldToScreen(wx, wy) {
    return {
        x: wx * state.scale + state.xOffset,
        y: wy * state.scale + state.yOffset,
    };
}

/** Get pointer position in screen coords relative to canvas. */
export function getScreenPoint(e) {
    const rect = state.canvas.getBoundingClientRect();
    return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
    };
}

/**
 * Render the temporary points and line for a manual entry session.
 * These are drawn in world space so they move correctly with panning/zooming.
 */
export function renderManualPointsEntry() {
    if (!state.manualPoints || state.manualPoints.length === 0) return;

    state.ctx.save();

    // 1. Draw connecting line (faint blue)
    if (state.manualPoints.length > 1) {
        state.ctx.beginPath();
        state.ctx.strokeStyle = 'rgba(81, 130, 200, 0.4)';
        state.ctx.lineWidth = 2;
        state.ctx.setLineDash([5, 5]);

        const p0 = worldToScreen(state.manualPoints[0].x, state.manualPoints[0].y);
        state.ctx.moveTo(p0.x, p0.y);

        for (let i = 1; i < state.manualPoints.length; i++) {
            const pi = worldToScreen(state.manualPoints[i].x, state.manualPoints[i].y);
            state.ctx.lineTo(pi.x, pi.y);
        }
        state.ctx.stroke();
    }

    // 2. Draw dots (solid blue circle with white outline)
    for (const p of state.manualPoints) {
        const sp = worldToScreen(p.x, p.y);
        state.ctx.beginPath();
        state.ctx.arc(sp.x, sp.y, 4, 0, Math.PI * 2);
        state.ctx.fillStyle = '#4a7fc1';
        state.ctx.fill();
        state.ctx.strokeStyle = '#fff';
        state.ctx.lineWidth = 1.5;
        state.ctx.stroke();
    }

    state.ctx.restore();
}

/** Width of canvas in CSS pixels */
export function cssW() { return state.canvas.width / (window.devicePixelRatio || 1); }

/** Height of canvas in CSS pixels */
export function cssH() { return state.canvas.height / (window.devicePixelRatio || 1); }

// ─── Canvas Sizing ────────────────────────────────────────────────────────────

export function resizeCanvas() {
    const wrapper = state.canvas.parentElement;
    const dpr = window.devicePixelRatio || 1;

    const w = wrapper.clientWidth;
    const h = wrapper.clientHeight;

    if (state.canvas.width === Math.floor(w * dpr) && state.canvas.height === Math.floor(h * dpr)) return;

    // Keep world origin centered when canvas resizes
    const prevW = state.canvas.width / dpr;
    const prevH = state.canvas.height / dpr;
    state.xOffset += (w - prevW) / 2;
    state.yOffset += (h - prevH) / 2;

    state.canvas.width = Math.floor(w * dpr);
    state.canvas.height = Math.floor(h * dpr);
    state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    redraw();
}

// ─── Axes ─────────────────────────────────────────────────────────────────────

const AXIS_COLOR = 'rgba(60, 80, 100, 0.70)';
const TICK_COLOR = 'rgba(60, 80, 100, 0.35)';
const LABEL_COLOR = 'rgba(38, 52, 61,  0.75)';
const GRID_COLOR = 'rgba(80, 110, 140, 0.07)';
const TICK_SMALL = 4;  // half-length minor tick (px)
const TICK_BIG = 7;  // half-length major tick (px)

/**
 * Pick a "nice" integer tick interval for the given pixels-per-unit scale.
 * Only returns integers: 1, 2, 5, 10, 20, 50, 100, …
 * Targets 60–150 px between labels so they never crowd each other.
 */
export function niceTickInterval(pixelsPerUnit) {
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

/**
 * Format an integer axis label with k/M suffixes for large values.
 */
export function formatTickLabel(v) {
    const n = Math.round(v);
    if (n === 0) return '0';
    const abs = Math.abs(n);
    if (abs >= 1000000) return (n / 1000000) + 'M';
    if (abs >= 1000) return (n / 1000) + 'k';
    return String(n);
}

/** Compute axis-aligned world-space bounding box for all selected strokes. */
export function getSelectionWorldBBox() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const idx of state.selectedIndices) {
        const s = state.strokes[idx];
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

/** Compute screen-space bounding box for current selection, including PAD. */
export function getSelectionScreenBBox() {
    if (state.selectedIndices.size === 0) return null;
    const bbox = getSelectionWorldBBox();
    if (!bbox) return null;

    const PAD = 10;
    const tl = worldToScreen(bbox.minX, bbox.minY);
    const br = worldToScreen(bbox.maxX, bbox.maxY);
    return {
        x: tl.x - PAD,
        y: tl.y - PAD,
        w: (br.x - tl.x) + PAD * 2,
        h: (br.y - tl.y) + PAD * 2
    };
}

/** Hit-test screen point (sx, sy) against the selection bounding box. */
export function pointInSelectionBox(sx, sy) {
    const sbox = getSelectionScreenBBox();
    if (!sbox) return false;
    return sx >= sbox.x && sx <= sbox.x + sbox.w && sy >= sbox.y && sy <= sbox.y + sbox.h;
}

/** Return screen-space points for 8 resize handles of a selection box. */
export function getHandleScreenPositions(bsx, bsy, bsw, bsh) {
    return [
        { x: bsx, y: bsy }, { x: bsx + bsw / 2, y: bsy },
        { x: bsx + bsw, y: bsy }, { x: bsx + bsw, y: bsy + bsh / 2 },
        { x: bsx + bsw, y: bsy + bsh }, { x: bsx + bsw / 2, y: bsy + bsh },
        { x: bsx, y: bsy + bsh }, { x: bsx, y: bsy + bsh / 2 },
    ];
}

/** Cursor style for each of the 8 handles. */
export function getHandleCursor(hi) {
    return ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize',
        'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'][hi];
}

/** Return handle positions (screen px) for an overlayImage's bounding box. */
export function getImageHandlePositions(oi) {
    const sx = oi.worldX * state.scale + state.xOffset;
    const sy = oi.worldY * state.scale + state.yOffset;
    const sw = oi.worldW * state.scale;
    const sh = oi.worldH * state.scale;
    const cx = sx + sw / 2, cy = sy + sh / 2;
    return [
        { x: sx, y: sy }, { x: cx, y: sy },
        { x: sx + sw, y: sy }, { x: sx + sw, y: cy },
        { x: sx + sw, y: sy + sh }, { x: cx, y: sy + sh },
        { x: sx, y: sy + sh }, { x: sx, y: cy },
    ];
}

/** Hit-test: is screen point (sx, sy) inside the image's screen bounds? */
export function pointInImage(oi, sx, sy) {
    const swx = oi.worldX * state.scale + state.xOffset;
    const swy = oi.worldY * state.scale + state.yOffset;
    const sww = oi.worldW * state.scale;
    const swh = oi.worldH * state.scale;
    return sx >= swx && sx <= swx + sww && sy >= swy && sy <= swy + swh;
}

/**
 * Draw the background grid, aligned to the current tick interval and viewport.
 * Must be called before drawAxes() and strokes.
 */
export function drawGrid() {
    const W = cssW();
    const H = cssH();
    const tickInterval = niceTickInterval(state.scale);

    const worldLeft = screenToWorld(0, 0).x;
    const worldRight = screenToWorld(W, 0).x;
    const worldTop = screenToWorld(0, 0).y;
    const worldBot = screenToWorld(0, H).y;

    state.ctx.save();
    state.ctx.strokeStyle = GRID_COLOR;
    state.ctx.lineWidth = 1;
    state.ctx.setLineDash([]);

    // Vertical grid lines
    const startX = Math.ceil(worldLeft / tickInterval) * tickInterval;
    for (let wx = startX; wx <= worldRight + tickInterval; wx += tickInterval) {
        const snapped = Math.round(wx / tickInterval) * tickInterval;
        const sx = worldToScreen(snapped, 0).x;
        if (sx < -1 || sx > W + 1) continue;
        state.ctx.beginPath();
        state.ctx.moveTo(sx, 0);
        state.ctx.lineTo(sx, H);
        state.ctx.stroke();
    }

    // Horizontal grid lines
    const startY = Math.ceil(worldTop / tickInterval) * tickInterval;
    for (let wy = startY; wy <= worldBot + tickInterval; wy += tickInterval) {
        const snapped = Math.round(wy / tickInterval) * tickInterval;
        const sy = worldToScreen(0, snapped).y;
        if (sy < -1 || sy > H + 1) continue;
        state.ctx.beginPath();
        state.ctx.moveTo(0, sy);
        state.ctx.lineTo(W, sy);
        state.ctx.stroke();
    }

    state.ctx.restore();
}

export function drawAxes() {
    const W = cssW();
    const H = cssH();

    state.ctx.save();

    const tickInterval = niceTickInterval(state.scale);
    const bigEvery = 5;
    const origin = worldToScreen(0, 0);

    // Axis lines
    state.ctx.lineWidth = 2;
    state.ctx.strokeStyle = AXIS_COLOR;
    state.ctx.setLineDash([]);

    state.ctx.beginPath();
    state.ctx.moveTo(0, origin.y);
    state.ctx.lineTo(W, origin.y);
    state.ctx.stroke();

    state.ctx.beginPath();
    state.ctx.moveTo(origin.x, 0);
    state.ctx.lineTo(origin.x, H);
    state.ctx.stroke();

    // Ticks & labels
    const monoFont = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace';
    state.ctx.font = `11px ${monoFont}`;

    const worldLeft = (0 - state.xOffset) / state.scale;
    const worldRight = (W - state.xOffset) / state.scale;
    const worldTop = (0 - state.yOffset) / state.scale;
    const worldBot = (H - state.yOffset) / state.scale;

    function isBigTick(v) {
        return Math.abs(Math.round(v / (tickInterval * bigEvery)) * (tickInterval * bigEvery) - v) < tickInterval * 0.01;
    }

    // X ticks
    const startX = Math.ceil(worldLeft / tickInterval) * tickInterval;
    state.ctx.textAlign = 'center';
    state.ctx.textBaseline = 'top';

    for (let wx = startX; wx <= worldRight + tickInterval; wx += tickInterval) {
        const v = Math.round(wx / tickInterval) * tickInterval;
        if (Math.abs(v) < tickInterval * 0.01) continue;

        const sx = v * state.scale + state.xOffset;
        if (sx < -2 || sx > W + 2) continue;

        const big = isBigTick(v);
        const half = big ? TICK_BIG : TICK_SMALL;

        state.ctx.lineWidth = big ? 2 : 1;
        state.ctx.strokeStyle = big ? AXIS_COLOR : TICK_COLOR;
        state.ctx.beginPath();
        state.ctx.moveTo(sx, origin.y - half);
        state.ctx.lineTo(sx, origin.y + half);
        state.ctx.stroke();

        state.ctx.fillStyle = LABEL_COLOR;
        state.ctx.fillText(formatTickLabel(v), sx, origin.y + half + 4);
    }

    // Y ticks
    const startY = Math.ceil(worldTop / tickInterval) * tickInterval;
    state.ctx.textAlign = 'right';
    state.ctx.textBaseline = 'middle';

    for (let wy = startY; wy <= worldBot + tickInterval; wy += tickInterval) {
        const v = Math.round(wy / tickInterval) * tickInterval;
        if (Math.abs(v) < tickInterval * 0.01) continue;

        const sy = v * state.scale + state.yOffset;
        if (sy < -2 || sy > H + 2) continue;

        const big = isBigTick(v);
        const half = big ? TICK_BIG : TICK_SMALL;

        state.ctx.lineWidth = big ? 2 : 1;
        state.ctx.strokeStyle = big ? AXIS_COLOR : TICK_COLOR;
        state.ctx.beginPath();
        state.ctx.moveTo(origin.x - half, sy);
        state.ctx.lineTo(origin.x + half, sy);
        state.ctx.stroke();

        state.ctx.fillStyle = LABEL_COLOR;
        state.ctx.fillText(formatTickLabel(-v), origin.x - half - 5, sy);
    }

    // Origin label & dot
    state.ctx.fillStyle = LABEL_COLOR;
    state.ctx.font = `11px ${monoFont}`;
    state.ctx.textAlign = 'right';
    state.ctx.textBaseline = 'top';
    state.ctx.fillText('0', origin.x - 5, origin.y + 4);

    state.ctx.fillStyle = AXIS_COLOR;
    state.ctx.beginPath();
    state.ctx.arc(origin.x, origin.y, 3.5, 0, Math.PI * 2);
    state.ctx.fill();

    state.ctx.restore();
}

// ─── Stroke Rendering ─────────────────────────────────────────────────────────

/**
 * Render a single hand-drawn stroke using quadratic Bézier smoothing.
 */
export function renderStroke(stroke) {
    state.ctx.save();
    state.ctx.translate(state.xOffset, state.yOffset);
    state.ctx.scale(state.scale, state.scale);

    state.ctx.lineWidth = stroke.width / state.scale;
    state.ctx.strokeStyle = stroke.color;
    state.ctx.fillStyle = stroke.color;
    state.ctx.lineCap = 'round';
    state.ctx.lineJoin = 'round';

    const style = stroke.style || 'solid';
    applyStrokeStyle(state.ctx, style, stroke.width, state.scale);

    if (stroke.points.length < 2) {
        if (stroke.points.length === 0) { state.ctx.restore(); return; }
        state.ctx.beginPath();
        state.ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / (2 * state.scale), 0, Math.PI * 2);
        state.ctx.fill();
        state.ctx.restore();
        return;
    }

    const drawPath = () => {
        state.ctx.beginPath();
        state.ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
        for (let i = 1; i < stroke.points.length - 1; i++) {
            const midX = (stroke.points[i].x + stroke.points[i + 1].x) / 2;
            const midY = (stroke.points[i].y + stroke.points[i + 1].y) / 2;
            state.ctx.quadraticCurveTo(stroke.points[i].x, stroke.points[i].y, midX, midY);
        }
        const last = stroke.points[stroke.points.length - 1];
        state.ctx.lineTo(last.x, last.y);
        state.ctx.stroke();
    };

    if (style === 'double') {
        // Pass 1: Outer thick line
        state.ctx.lineWidth = (stroke.width + 2) / state.scale;
        drawPath();
        // Pass 2: Inner "gap" line (using canvas background color)
        state.ctx.save();
        state.ctx.strokeStyle = '#f6fafe'; // Same as var(--canvas-bg)
        state.ctx.lineWidth = (stroke.width * 0.4) / state.scale;
        state.ctx.setLineDash([]); // Gap is always solid
        drawPath();
        state.ctx.restore();
    } else {
        drawPath();
    }

    state.ctx.restore();
}

/** Helper to set context line style based on our stroke types. */
function applyStrokeStyle(ctx, style, width, scale) {
    // scale is used to convert pixel-based patterns back to world units
    const safeScale = scale || 1;

    if (style === 'dashed') {
        // Desired visual lengths in pixels
        const dashPx = Math.max(12, width * 2.0);
        const gapPx = Math.max(8, width * 1.0);

        // With round caps, we must adjust the dash array to prevent segments from merging.
        // Dash array [D, G] with round caps produces visual dash D+W and visual gap G-W.
        ctx.setLineDash([(dashPx - width) / safeScale, (gapPx + width) / safeScale]);
        ctx.lineCap = 'round';
    } else if (style === 'dotted') {
        // Using round caps with near-zero dash length creates perfect circles
        const gapPx = width * 1.5;
        ctx.setLineDash([0.01 / safeScale, gapPx / safeScale]);
        ctx.lineCap = 'round';
    } else {
        ctx.setLineDash([]);
        ctx.lineCap = 'round';
    }
}

/**
 * Render a CSV stroke by evaluating its Catmull-Rom spline segment by segment.
 * Invariant: "CSV rendering uses interpolation, never regression."
 */
export function renderSplineCurve(stroke) {
    const spline = stroke.spline;
    if (!spline || spline.segments.length === 0) {
        renderStroke(stroke);
        return;
    }

    state.ctx.save();
    state.ctx.translate(state.xOffset, state.yOffset);
    state.ctx.scale(state.scale, state.scale);
    state.ctx.lineWidth = stroke.width / state.scale;
    state.ctx.strokeStyle = stroke.color;
    state.ctx.lineCap = 'round';
    state.ctx.lineJoin = 'round';

    const style = stroke.style || 'solid';
    applyStrokeStyle(state.ctx, style, stroke.width, state.scale);

    const STEPS = 200;
    const drawSpline = () => {
        state.ctx.beginPath();
        let first = true;
        for (const seg of spline.segments) {
            for (let i = 0; i <= STEPS; i++) {
                const u = i / STEPS;
                const x = evaluatePolynomial(seg.ax, u);
                const y = evaluatePolynomial(seg.ay, u);
                if (first) { state.ctx.moveTo(x, y); first = false; }
                else state.ctx.lineTo(x, y);
            }
        }
        state.ctx.stroke();
    };

    if (style === 'double') {
        state.ctx.lineWidth = (stroke.width + 2) / state.scale;
        drawSpline();
        state.ctx.save();
        state.ctx.strokeStyle = '#f6fafe';
        state.ctx.lineWidth = (stroke.width * 0.4) / state.scale;
        state.ctx.setLineDash([]);
        drawSpline();
        state.ctx.restore();
    } else {
        drawSpline();
    }

    state.ctx.restore();
}

/**
 * Render the original CSV input points as filled circles on top of the spline.
 */
export function renderCSVDots(stroke) {
    state.ctx.save();
    state.ctx.translate(state.xOffset, state.yOffset);
    state.ctx.scale(state.scale, state.scale);

    const r = 4.5 / state.scale;
    state.ctx.fillStyle = stroke.color;
    for (const p of stroke.points) {
        if (!isFinite(p.x) || !isFinite(p.y)) continue;
        state.ctx.beginPath();
        state.ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        state.ctx.fill();
    }

    state.ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    state.ctx.lineWidth = 1.2 / state.scale;
    for (const p of stroke.points) {
        if (!isFinite(p.x) || !isFinite(p.y)) continue;
        state.ctx.beginPath();
        state.ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        state.ctx.stroke();
    }

    state.ctx.restore();
}

/**
 * Render a snapped stroke using its exact mathematical points.
 */
export function renderSnappedStroke(stroke) {
    const pts = stroke.snappedPoints;
    if (!pts || pts.length < 2) return;

    state.ctx.save();
    state.ctx.translate(state.xOffset, state.yOffset);
    state.ctx.scale(state.scale, state.scale);
    state.ctx.strokeStyle = stroke.color;
    state.ctx.lineWidth = stroke.width / state.scale;
    state.ctx.lineCap = 'round';
    state.ctx.lineJoin = 'round';

    const style = stroke.style || 'solid';
    applyStrokeStyle(state.ctx, style, stroke.width, state.scale);

    const drawSnapped = () => {
        state.ctx.beginPath();
        state.ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
            state.ctx.lineTo(pts[i].x, pts[i].y);
        }
        state.ctx.stroke();
    };

    if (style === 'double') {
        state.ctx.lineWidth = (stroke.width + 2) / state.scale;
        drawSnapped();
        state.ctx.save();
        state.ctx.strokeStyle = '#f6fafe';
        state.ctx.lineWidth = (stroke.width * 0.4) / state.scale;
        state.ctx.setLineDash([]);
        drawSnapped();
        state.ctx.restore();
    } else {
        drawSnapped();
    }

    state.ctx.restore();
}

// ─── Overlay Rendering ────────────────────────────────────────────────────────

/**
 * Render images behind strokes, with selection outline + handles in cursor mode.
 */
export function renderOverlayImages() {
    for (let i = 0; i < state.overlayImages.length; i++) {
        const oi = state.overlayImages[i];
        if (!oi.img) continue;
        const sx = oi.worldX * state.scale + state.xOffset;
        const sy = oi.worldY * state.scale + state.yOffset;
        const sw = oi.worldW * state.scale;
        const sh = oi.worldH * state.scale;

        state.ctx.save();
        state.ctx.globalAlpha = oi.opacity;
        state.ctx.drawImage(oi.img, sx, sy, sw, sh);
        state.ctx.restore();

        if (state.mode === 'cursor' && i === state.selectedImageIndex) {
            state.ctx.save();
            state.ctx.strokeStyle = 'rgba(234, 179, 8, 0.85)';
            state.ctx.lineWidth = 1.5;
            state.ctx.setLineDash([5, 3]);
            state.ctx.strokeRect(sx, sy, sw, sh);
            state.ctx.setLineDash([]);
            const handles = getImageHandlePositions(oi);
            for (const h of handles) {
                state.ctx.beginPath();
                state.ctx.arc(h.x, h.y, 5, 0, Math.PI * 2);
                state.ctx.fillStyle = '#fff';
                state.ctx.fill();
                state.ctx.strokeStyle = 'rgba(234, 179, 8, 0.9)';
                state.ctx.lineWidth = 1.5;
                state.ctx.stroke();
            }
            state.ctx.restore();
        }
    }
}

/**
 * Draw the selection bounding box and 8 resize handles.
 */
export function renderSelectionOverlay() {
    if (state.selectedIndices.size === 0) return;
    const bbox = getSelectionWorldBBox();
    if (!bbox) return;

    const PAD = 10;
    const tl = worldToScreen(bbox.minX, bbox.minY);
    const br = worldToScreen(bbox.maxX, bbox.maxY);
    const bsx = tl.x - PAD, bsy = tl.y - PAD;
    const bsw = (br.x - tl.x) + PAD * 2;
    const bsh = (br.y - tl.y) + PAD * 2;

    state.ctx.save();
    state.ctx.strokeStyle = 'rgba(81, 95, 116, 0.75)';
    state.ctx.lineWidth = 1.5;
    state.ctx.setLineDash([5, 4]);
    state.ctx.strokeRect(bsx, bsy, bsw, bsh);
    state.ctx.setLineDash([]);

    const handles = getHandleScreenPositions(bsx, bsy, bsw, bsh);
    for (const h of handles) {
        state.ctx.fillStyle = '#ffffff';
        state.ctx.fillRect(h.x - 4, h.y - 4, 9, 9);
        state.ctx.strokeStyle = 'rgba(69, 83, 104, 0.85)';
        state.ctx.lineWidth = 1.5;
        state.ctx.strokeRect(h.x - 4, h.y - 4, 9, 9);
    }

    // Group badge — shown when 2+ strokes are selected
    if (state.selectedIndices.size > 1) {
        const label = `${state.selectedIndices.size} grouped`;
        const monoFont = getComputedStyle(document.documentElement)
            .getPropertyValue('--font-mono').trim() || 'monospace';
        state.ctx.font = `500 11px ${monoFont}`;
        const tw = state.ctx.measureText(label).width;
        const badgeW = tw + 16;
        const badgeH = 20;
        const badgeX = bsx + (bsw - badgeW) / 2;
        const badgeY = bsy - badgeH - 6;

        state.ctx.fillStyle = 'rgba(81, 95, 116, 0.82)';
        state.ctx.beginPath();
        state.ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 6);
        state.ctx.fill();

        state.ctx.fillStyle = '#ffffff';
        state.ctx.textAlign = 'center';
        state.ctx.textBaseline = 'middle';
        state.ctx.fillText(label, badgeX + badgeW / 2, badgeY + badgeH / 2);
    }

    state.ctx.restore();
}

/**
 * Draw open endpoint indicators for all non-closed strokes (draw mode only).
 */
export function renderEndpointIndicators() {
    if (state.mode !== 'draw') return;

    state.ctx.save();
    state.ctx.translate(state.xOffset, state.yOffset);
    state.ctx.scale(state.scale, state.scale);

    const screenR = Math.max(1.5, Math.min(5, 5 * Math.sqrt(state.scale / 40)));
    const r = screenR / state.scale;
    const rInner = (screenR * 0.5) / state.scale;

    for (const stroke of state.strokes) {
        if (stroke.curveType === 'closed') continue;
        const pts = (stroke.snapped && stroke.snappedPoints && stroke.snappedPoints.length > 0)
            ? stroke.snappedPoints
            : stroke.points;
        if (!pts || pts.length < 1) continue;

        const unique = pts.length === 1 ? [pts[0]] : [pts[0], pts[pts.length - 1]];

        for (const p of unique) {
            state.ctx.beginPath();
            state.ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            state.ctx.strokeStyle = stroke.color;
            state.ctx.lineWidth = 1.5 / state.scale;
            state.ctx.stroke();

            state.ctx.beginPath();
            state.ctx.arc(p.x, p.y, rInner, 0, Math.PI * 2);
            state.ctx.fillStyle = stroke.color;
            state.ctx.fill();
        }
    }

    // Highlight active continuation target
    if (state.continuationTarget) {
        const p = state.continuationTarget.point;
        state.ctx.beginPath();
        state.ctx.arc(p.x, p.y, r * 1.8, 0, Math.PI * 2);
        state.ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        state.ctx.lineWidth = 1.5 / state.scale;
        state.ctx.stroke();
    }

    state.ctx.restore();
}

/**
 * Draw key point dots on canvas for all eligible strokes.
 */
export function renderKeyPoints() {
    const W = cssW();
    const H = cssH();

    for (let i = 0; i < state.strokes.length; i++) {
        const stroke = state.strokes[i];
        if (!stroke.explicitForm || !stroke.snapped) continue;

        // Pass viewport helpers into the pure math function
        const keyPts = computeKeyPoints(stroke, worldToScreen, W, H);
        if (!keyPts.length) continue;

        const isAnyHovered = state.hoveredStrokeIndex !== null;
        const isFocused = (i === state.hoveredStrokeIndex);
        const isEditingActive = state.editingStrokeIndex !== null;
        const isEditingFocused = (i === state.editingStrokeIndex);

        let alpha;
        if (isEditingActive) {
            alpha = isEditingFocused ? 1.0 : state.dimOpacity;
        } else if (isAnyHovered) {
            alpha = isFocused ? 1.0 : state.dimOpacity;
        } else {
            alpha = 1.0;
        }

        state.ctx.save();
        state.ctx.globalAlpha = alpha;
        state.ctx.translate(state.xOffset, state.yOffset);
        state.ctx.scale(state.scale, state.scale);

        const screenKR = Math.max(1.5, Math.min(5, 5 * Math.sqrt(state.scale / 40)));
        const R_OUTER = screenKR / state.scale;
        const LINE_W = Math.max(1, screenKR * 0.3) / state.scale;

        for (const kp of keyPts) {
            state.ctx.beginPath();
            state.ctx.arc(kp.x, kp.y, R_OUTER + LINE_W, 0, Math.PI * 2);
            state.ctx.fillStyle = 'rgba(255,255,255,0.85)';
            state.ctx.fill();

            state.ctx.beginPath();
            state.ctx.arc(kp.x, kp.y, R_OUTER, 0, Math.PI * 2);
            state.ctx.fillStyle = stroke.color;
            state.ctx.fill();
        }

        state.ctx.restore();
        state.ctx.globalAlpha = 1.0;
    }
}

/**
 * Hit-test pointer screen position against all key points.
 * Returns the closest { worldX, worldY, label, color } within HIT_RADIUS px, or null.
 */
export function findHoveredKeyPoint(sx, sy) {
    const W = cssW();
    const H = cssH();

    if (state.editingStrokeIndex !== null) {
        const stroke = state.strokes[state.editingStrokeIndex];
        if (!stroke || !stroke.explicitForm || !stroke.snapped) return null;
        const keyPts = computeKeyPoints(stroke, worldToScreen, W, H);
        for (const kp of keyPts) {
            const sp = worldToScreen(kp.x, kp.y);
            if (Math.hypot(sp.x - sx, sp.y - sy) < 14) {
                return { worldX: kp.x, worldY: kp.y, label: kp.label, color: stroke.color };
            }
        }
        return null;
    }

    const HIT_RADIUS = 14;
    let best = null, bestD = Infinity;

    for (const stroke of state.strokes) {
        if (!stroke.explicitForm || !stroke.snapped) continue;
        const keyPts = computeKeyPoints(stroke, worldToScreen, W, H);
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

// ─── Dim Animation ────────────────────────────────────────────────────────────

export function animateDimOpacity(timestamp) {
    if (state._dimAnimStart === null) {
        state._dimAnimStart = timestamp;
        state._dimAnimFrom = state.dimOpacity;
    }

    const elapsed = timestamp - state._dimAnimStart;
    const progress = Math.min(elapsed / state.DIM_DURATION_MS, 1.0);

    // Ease-in-out cubic: smoothstep
    const t = progress * progress * (3 - 2 * progress);
    state.dimOpacity = state._dimAnimFrom + t * (state.dimOpacityTarget - state._dimAnimFrom);

    redraw();

    if (progress < 1.0) {
        state.dimAnimHandle = requestAnimationFrame(animateDimOpacity);
    } else {
        state.dimOpacity = state.dimOpacityTarget;
        state._dimAnimFrom = state.dimOpacityTarget;
        state.dimAnimHandle = null;
        state._dimAnimStart = null;
    }
}

export function startDimAnimation(targetOpacity) {
    if (state.editingStrokeIndex !== null && targetOpacity === 1.0) {
        targetOpacity = 0.28;
    }
    if (state.dimOpacityTarget === targetOpacity) return;
    state.dimOpacityTarget = targetOpacity;

    state._dimAnimStart = null;
    state._dimAnimFrom = state.dimOpacity;

    if (!state.dimAnimHandle) {
        state.dimAnimHandle = requestAnimationFrame(animateDimOpacity);
    }
}

// ─── Main Redraw ──────────────────────────────────────────────────────────────

/**
 * Clear and repaint everything in the correct order:
 * grid → axes → images → strokes → overlays → current stroke
 */
export function redraw() {
    state.ctx.clearRect(0, 0, state.canvas.width, state.canvas.height);
    state.ctx.globalAlpha = 1.0;

    drawGrid();
    drawAxes();
    renderOverlayImages();

    const focusIdx = state.hoveredStrokeIndex !== null ? state.hoveredStrokeIndex : state.editingStrokeIndex;
    const isAnyHovered = focusIdx !== null;

    for (let i = 0; i < state.strokes.length; i++) {
        const isFocused = (i === focusIdx);
        state.ctx.globalAlpha = (isAnyHovered && !isFocused) ? state.dimOpacity : 1.0;

        const stroke = state.strokes[i];
        if (stroke.snapped && stroke.snappedPoints) {
            renderSnappedStroke(stroke);
        } else if (stroke.isCSV) {
            renderSplineCurve(stroke);
            renderCSVDots(stroke);
        } else {
            renderStroke(stroke);
        }
    }

    state.ctx.globalAlpha = 1.0;

    renderSelectionOverlay();
    renderEndpointIndicators();
    renderKeyPoints();

    if (state.currentStroke) renderStroke(state.currentStroke);
    if (state.isEnteringPoints) renderManualPointsEntry();
}
