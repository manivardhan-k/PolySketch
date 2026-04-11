/**
 * ui.js — Draw2Function UI layer
 *
 * Panels, mode switching, history, erase, plot bar, import/export, image
 * handling, toast, and all DOM-mutating functions that are not event listeners.
 * Event listeners live in app.js.
 *
 * Reads and mutates global state declared in app.js.
 * Calls rendering via redraw() from renderer.js.
 * Calls math pipeline functions from math.js.
 *
 * Dependency order: math.js ← renderer.js ← ui.js ← app.js
 */

import { state, newImgId } from './state.js';
import * as mathjs from 'https://esm.sh/mathjs@13';

import {
    normalizeStroke,
    resampleStroke,
    buildCSVSamples,
    buildCatmullRomSpline,
    classifyCurve,
    recognizeExplicitForm,
    buildSnappedPoints,
    generateEquationStrings,
    eqToTypable,
    evaluatePolynomial,
    assertSplineInterpolates,
} from './math.js';

import {
    redraw,
    startDimAnimation,
    findHoveredKeyPoint,
    screenToWorld,
    worldToScreen,
    getScreenPoint,
    cssW,
    cssH,
    getSelectionWorldBBox,
    getHandleScreenPositions,
    getHandleCursor,
    getImageHandlePositions,
    pointInImage,
    pointInSelectionBox,
} from './renderer.js';

// ─── Exit Animation Helper ───────────────────────────────────────────────────

/** Plays the popupExit animation on `el`, then calls `done`. Re-entrant-safe. */
function animateOut(el, done) {
    if (!el || el.classList.contains('closing')) return;
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        el.classList.remove('closing');
        done();
    };
    el.classList.add('closing');
    el.addEventListener('animationend', finish, { once: true });
    setTimeout(finish, 250); // fallback in case animationend doesn't fire
}

// ─── Toast Notifications ─────────────────────────────────────────────────────

/**
 * Show a glassmorphism toast notification.
 * @param {string} message
 * @param {'info'|'success'|'error'|'warning'} type
 * @param {number} duration  ms before auto-dismiss
 */
export function showToast(message, type = 'info', duration = 4000) {
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.style.cssText = [
            'position:fixed', 'bottom:58px', 'left:50%', 'transform:translateX(-50%)',
            'display:flex', 'flex-direction:column-reverse', 'align-items:center',
            'gap:8px', 'z-index:9999', 'pointer-events:none',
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
        'display:flex', 'align-items:flex-start', 'gap:10px',
        'padding:11px 16px 11px 13px',
        `background:${c.bg}`,
        'backdrop-filter:blur(20px) saturate(160%)',
        '-webkit-backdrop-filter:blur(20px) saturate(160%)',
        `border:1px solid ${c.border}`,
        'border-radius:13px',
        'box-shadow:0 4px 28px rgba(0,0,0,0.16),inset 0 1px 0 rgba(255,255,255,0.18)',
        'font-family:var(--font-ui,Inter,sans-serif)', 'font-size:13px',
        'font-weight:500', 'line-height:1.45',
        'color:var(--text-primary,#1a2433)',
        'pointer-events:auto', 'cursor:default',
        'max-width:380px', 'min-width:200px',
        'opacity:0', 'transform:translateY(10px) scale(0.97)',
        'transition:opacity 0.2s ease,transform 0.2s ease',
        'white-space:pre-wrap', 'word-break:break-word',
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
        'background:none', 'border:none', 'cursor:pointer', 'padding:0',
        'margin-top:-1px', 'font-size:16px', 'line-height:1',
        'opacity:0.4', 'color:inherit', 'flex-shrink:0',
        'pointer-events:auto', 'transition:opacity 0.15s',
    ].join(';');
    closeEl.addEventListener('mouseenter', () => { closeEl.style.opacity = '0.8'; });
    closeEl.addEventListener('mouseleave', () => { closeEl.style.opacity = '0.4'; });
    closeEl.addEventListener('click', dismiss);

    toast.appendChild(iconEl);
    toast.appendChild(msgEl);
    toast.appendChild(closeEl);
    container.appendChild(toast);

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

// ─── History ──────────────────────────────────────────────────────────────────

/** Save current strokes AND images to undo stack. Call BEFORE making any change. */
export function pushHistory() {
    state.undoStack.push({
        strokes: JSON.parse(JSON.stringify(state.strokes)),
        images: state.overlayImages.map(serializeImage),
    });
    if (state.undoStack.length > state.MAX_HISTORY) state.undoStack.shift();
    state.redoStack = [];
    updateHistoryButtons();
}

/**
 * Push an already-serialized snapshot directly onto the undo stack.
 * @param {{ strokes: object[], images: object[] }} snapshot
 */
export function pushHistorySnapshot(snapshot) {
    state.undoStack.push(snapshot);
    if (state.undoStack.length > state.MAX_HISTORY) state.undoStack.shift();
    state.redoStack = [];
    updateHistoryButtons();
}

/** Serialise one overlayImage (omitting the live HTMLImageElement). */
export function serializeImage(oi) {
    return {
        id: oi.id, src: oi.src,
        worldX: oi.worldX, worldY: oi.worldY,
        worldW: oi.worldW, worldH: oi.worldH,
        opacity: oi.opacity,
    };
}

/** Rehydrate a serialised image record back to a live overlayImage entry. Returns a Promise. */
export function rehydrateImage(ser) {
    return new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve({ ...ser, img });
        img.onerror = () => resolve(null);
        img.src = ser.src;
    });
}

/** Restore a snapshot into strokes[] + overlayImages[] and re-run display pipeline. */
export function restoreSnapshot(snapshot) {
    const strokeSnap = Array.isArray(snapshot) ? snapshot : (snapshot.strokes || []);
    const imageSnap = Array.isArray(snapshot) ? [] : (snapshot.images || []);

    state.strokes = strokeSnap.map(s => {
        normalizeStroke(s);
        if (s.isCSV) buildCSVSamples(s); else resampleStroke(s);
        buildCatmullRomSpline(s);
        classifyCurve(s);
        recognizeExplicitForm(s);
        buildSnappedPoints(s);
        generateEquationStrings(s);
        return s;
    });

    state.selectedIndices.clear();
    state.selectionDragState = null;
    state.selectedImageIndex = null;
    state.imageDragState = null;

    // Reuse already-decoded HTMLImageElement objects where possible
    const srcToImg = new Map(state.overlayImages.map(oi => [oi.src, oi.img]));
    const resolved = imageSnap.map(ser => {
        const cached = srcToImg.get(ser.src);
        if (cached && cached.complete && cached.naturalWidth > 0) return { ...ser, img: cached };
        return null;
    });

    if (resolved.every(r => r !== null)) {
        state.overlayImages = resolved;
        _finishRestore();
    } else {
        state.overlayImages = [];
        _finishRestore();
        Promise.all(imageSnap.map((ser, i) =>
            resolved[i] ? Promise.resolve(resolved[i]) : rehydrateImage(ser)
        )).then(loaded => {
            state.overlayImages = loaded.filter(Boolean);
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

export function updateHistoryButtons() {
    state.undoBtn.disabled = state.undoStack.length === 0;
    state.redoBtn.disabled = state.redoStack.length === 0;
    state.undoBtn.style.opacity = state.undoStack.length === 0 ? '0.35' : '';
    state.redoBtn.style.opacity = state.redoStack.length === 0 ? '0.35' : '';
}

// ─── Image Overlay Helpers ────────────────────────────────────────────────────


/** Return index of the image handle hit at screen (px, py), or -1. */
export function findImageHandle(oi, px, py) {
    const handles = getImageHandlePositions(oi);
    for (let i = 0; i < handles.length; i++) {
        if (Math.hypot(handles[i].x - px, handles[i].y - py) < 10) return i;
    }
    return -1;
}


/** Show/hide the image panel and sync slider to the selected image. */
export function renderImagePanel() {
    const panel = document.getElementById('image-panel');
    if (!panel) return;
    if (state.mode !== 'cursor' || state.selectedImageIndex === null || !state.overlayImages[state.selectedImageIndex]) {
        animateOut(panel, () => panel.classList.add('hidden'));
        return;
    }
    panel.classList.remove('closing');
    panel.classList.remove('hidden');
    const oi = state.overlayImages[state.selectedImageIndex];
    const slider = document.getElementById('img-opacity-slider');
    const label = document.getElementById('img-opacity-value');
    if (slider) slider.value = Math.round(oi.opacity * 100);
    if (label) label.textContent = `${Math.round(oi.opacity * 100)}%`;
}

// ─── Status / Hint ────────────────────────────────────────────────────────────

export function updateStrokeCount() {
    const n = state.strokes.length;
    state.strokeCount.textContent = n === 0 ? '0 strokes' : n === 1 ? '1 stroke' : `${n} strokes`;
}

export function updateHint() {
    if (state.hasInteracted) { state.canvasHint.classList.add('hidden'); return; }
    if (state.strokes.length > 0) state.canvasHint.classList.add('hidden');
    else state.canvasHint.classList.remove('hidden');
}

/** Dismiss the instructional hint text on the first canvas interaction. */
export function markInteracted() {
    if (state.hasInteracted) return;
    state.hasInteracted = true;
    state.canvasHint.classList.add('hidden');
}

// ─── Zoom ─────────────────────────────────────────────────────────────────────

export const MIN_SCALE = 2;
export const MAX_SCALE = 250;
export const ZOOM_STEP = 1.5;

export function updateZoomDisplay() {
    const initScale = Math.min(cssW(), cssH()) / 20;
    const pct = initScale > 0 ? Math.round((state.scale / initScale) * 100) : Math.round(state.scale * 100);
    state.zoomDisplay.textContent = `${pct}%`;
}

/**
 * Zoom in/out keeping the visual point at (pivotSX, pivotSY) stable.
 */
export function applyZoom(factor, pivotSX, pivotSY) {
    const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, state.scale * factor));
    if (newScale === state.scale) return;

    cancelPanAnimation();
    markInteracted();

    const worldPivot = screenToWorld(pivotSX, pivotSY);
    state.scale = newScale;
    state.xOffset = pivotSX - worldPivot.x * state.scale;
    state.yOffset = pivotSY - worldPivot.y * state.scale;

    const tooltip = document.getElementById('key-point-tooltip');
    if (tooltip) tooltip.classList.remove('visible');

    updateZoomDisplay();
    rebuildPlottedStrokes();
    redraw();
}

// ─── Mode Switching ───────────────────────────────────────────────────────────

export function setEraseMode(em) {
    state.eraseMode = em;
    state.eraseFullBtn.classList.toggle('active', em === 'full');
    state.erasePartialBtn.classList.toggle('active', em === 'partial');
    state.eraseFullBtn.setAttribute('aria-pressed', String(em === 'full'));
    state.erasePartialBtn.setAttribute('aria-pressed', String(em === 'partial'));
    state.canvas.classList.remove('mode-erase', 'mode-erase-partial');
    state.canvas.classList.add(em === 'partial' ? 'mode-erase-partial' : 'mode-erase');
}

export function setMode(newMode) {
    state.mode = newMode;

    state.modeDrawBtn.classList.toggle('active', state.mode === 'draw');
    state.modeEraseBtn.classList.toggle('active', state.mode === 'erase');
    state.modeCursorBtn.classList.toggle('active', state.mode === 'cursor');
    state.modeDrawBtn.setAttribute('aria-pressed', String(state.mode === 'draw'));
    state.modeEraseBtn.setAttribute('aria-pressed', String(state.mode === 'erase'));
    state.modeCursorBtn.setAttribute('aria-pressed', String(state.mode === 'cursor'));

    if (state.mode === 'erase') {
        state.eraseSubmodeEl.classList.remove('closing');
        state.eraseSubmodeEl.classList.remove('hidden');
    } else {
        animateOut(state.eraseSubmodeEl, () => state.eraseSubmodeEl.classList.add('hidden'));
    }

    state.canvas.classList.remove('mode-draw', 'mode-erase', 'mode-erase-partial', 'mode-cursor');
    if (state.mode === 'erase') {
        state.canvas.classList.add(state.eraseMode === 'partial' ? 'mode-erase-partial' : 'mode-erase');
    } else {
        state.canvas.classList.add(`mode-${state.mode}`);
    }

    if (state.mode !== 'cursor') {
        if (state.selectedIndices.size > 0) {
            state.selectedIndices.clear();
            state.selectionDragState = null;
            renderEquationPanel();
            renderSelectionPanel();
        }
        if (state.selectedImageIndex !== null) {
            state.selectedImageIndex = null;
            state.imageDragState = null;
        }
    }
    renderImagePanel();

    const hints = {
        draw: 'Click and drag to draw',
        erase: state.eraseMode === 'partial' ? 'Drag to brush-erase points' : 'Click a stroke to erase it',
        cursor: 'Click a curve to select  ·  Drag empty space to pan',
    };
    state.canvasHint.textContent = hints[state.mode];
    if (state.strokes.length > 0) state.canvasHint.classList.add('hidden');

    redraw();
}

export function setActiveColor(hex) {
    state.activeColor = hex;
    state.colorSwatch.style.background = hex;
    state.colorPicker.value = hex;
    state.paletteDots.forEach(dot => {
        dot.classList.toggle('active', dot.dataset.color === hex);
    });
}

// ─── Erase ────────────────────────────────────────────────────────────────────

export const ERASE_RADIUS_FULL = 15; // screen px
export const ERASE_RADIUS_PARTIAL = 15; // screen px
export const ENDPOINT_SNAP_RADIUS = 20; // screen px

/** Screen-space distance from (sx, sy) to the closest point on a stroke. */
export function strokeScreenDistance(stroke, sx, sy) {
    let minD2 = Infinity;
    const pts = (stroke.snapped && stroke.snappedPoints?.length > 0)
        ? stroke.snappedPoints : stroke.points;
    for (const pt of pts) {
        const { x: px, y: py } = worldToScreen(pt.x, pt.y);
        const d2 = (px - sx) ** 2 + (py - sy) ** 2;
        if (d2 < minD2) minD2 = d2;
    }
    return Math.sqrt(minD2);
}

/** Find the nearest spline segment to a screen point, within 40 px. */
export function findNearestSegment(sx, sy) {
    const SNAP_RADIUS = 40;
    let best = null, bestD = Infinity;

    for (const stroke of state.strokes) {
        if (stroke.isPlotted) continue;
        const spline = stroke.spline;
        if (!spline || spline.segments.length === 0) continue;
        const segs = spline.segments;
        for (let si = 0; si < segs.length; si++) {
            const seg = segs[si];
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

/** Find the nearest knot to a screen point across all spline strokes, within 30 px. */
export function findNearestKnot(sx, sy) {
    const SNAP_RADIUS = 30;
    let best = null, bestD = Infinity;

    for (const stroke of state.strokes) {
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
 * Find the nearest open endpoint of any non-closed stroke within ENDPOINT_SNAP_RADIUS.
 * Returns { strokeIdx, end, point } or null.
 */
export function findNearestEndpoint(sx, sy) {
    let best = null, bestD = Infinity;

    for (let i = 0; i < state.strokes.length; i++) {
        const stroke = state.strokes[i];
        if (stroke.curveType === 'closed') continue;
        const pts = (stroke.snapped && stroke.snappedPoints && stroke.snappedPoints.length > 0)
            ? stroke.snappedPoints : stroke.points;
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

/** Full-stroke erase: remove the nearest stroke within threshold. */
export function eraseFullAt(sx, sy) {
    let closest = -1, closestDist = Infinity;
    for (let i = 0; i < state.strokes.length; i++) {
        const d = strokeScreenDistance(state.strokes[i], sx, sy);
        if (d < ERASE_RADIUS_FULL && d < closestDist) { closestDist = d; closest = i; }
    }
    if (closest !== -1) {
        pushHistory();
        state.strokes.splice(closest, 1);
        state.strokes.forEach(s => generateEquationStrings(s));
        updateStrokeCount();
        updateHint();
        renderEquationPanel();
        redraw();
    }
}

/**
 * Partial erase: split strokes at erased points into contiguous segments.
 */
export function erasePartialAt(sx, sy) {
    const worldRadius = ERASE_RADIUS_PARTIAL / state.scale;
    const wp = screenToWorld(sx, sy);
    const r2 = worldRadius * worldRadius;

    let changed = false;
    const newStrokes = [];

    for (const stroke of state.strokes) {
        const erasePts = (stroke.snapped && stroke.snappedPoints?.length > 0)
            ? stroke.snappedPoints : stroke.points;
        const keep = erasePts.map(pt => {
            const dx = pt.x - wp.x, dy = pt.y - wp.y;
            return dx * dx + dy * dy > r2;
        });

        if (!keep.some(k => !k)) { newStrokes.push(stroke); continue; }

        changed = true;
        const srcPts = (stroke.snapped && stroke.snappedPoints?.length > 0)
            ? stroke.snappedPoints : stroke.points;
        let segment = [];
        for (let i = 0; i < srcPts.length; i++) {
            if (keep[i]) {
                segment.push(srcPts[i]);
            } else {
                if (segment.length >= 1) newStrokes.push({ color: stroke.color, width: stroke.width, style: stroke.style, points: segment });
                segment = [];
            }
        }
        if (segment.length >= 1) newStrokes.push({ color: stroke.color, width: stroke.width, style: stroke.style, points: segment });
    }

    if (changed) {
        if (!state.isPartialErasing) pushHistory();
        state.strokes = newStrokes;
        state.strokes.forEach(s => {
            normalizeStroke(s);
            resampleStroke(s);
            buildCatmullRomSpline(s);
            classifyCurve(s);
            recognizeExplicitForm(s);
            buildSnappedPoints(s);
            generateEquationStrings(s);
        });
        updateStrokeCount();
        updateHint();
        renderEquationPanel();
        redraw();
    }
}

/** Dispatch to the correct erase handler based on current eraseMode. */
export function eraseAt(sx, sy) {
    if (state.eraseMode === 'partial') erasePartialAt(sx, sy);
    else eraseFullAt(sx, sy);
}

// ─── Selection Helpers ────────────────────────────────────────────────────────


/** Deep-copy points of all selected strokes for pre-drag snapshot. */
export function deepCopySelectedStrokes() {
    const copies = new Map();
    for (const idx of state.selectedIndices) {
        const s = state.strokes[idx];
        if (!s) continue;
        copies.set(idx, {
            points: s.points.map(p => ({ x: p.x, y: p.y })),
            snappedPoints: s.snappedPoints ? s.snappedPoints.map(p => ({ x: p.x, y: p.y })) : null,
            snapped: s.snapped,
            style: s.style,
            explicitForm: s.explicitForm ? JSON.parse(JSON.stringify(s.explicitForm)) : null,
        });
    }
    return copies;
}

/**
 * Return screen positions for the 8 bbox handles.
 * Layout:  0─1─2
 *          7   3
 *          6─5─4
 */

/** Hit-test the 8 handles; returns handle index or -1. */
export function findHitHandle(sx, sy) {
    if (state.selectedIndices.size === 0) return -1;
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
export function findStrokeAtScreenPoint(sx, sy, radius = 14) {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < state.strokes.length; i++) {
        const d = strokeScreenDistance(state.strokes[i], sx, sy);
        if (d < radius && d < bestD) { bestD = d; best = i; }
    }
    return best;
}

export function setActiveStrokeStyle(style) {
    state.activeStrokeStyle = style;
    const dots = document.querySelectorAll('.style-dot');
    dots.forEach(d => d.classList.toggle('active', d.dataset.style === style));

    const styleBtnSvg = document.querySelector('#style-btn svg');
    if (styleBtnSvg) {
        if (style === 'solid') {
            styleBtnSvg.innerHTML = '<line x1="3" y1="12" x2="21" y2="12" />';
        } else if (style === 'double') {
            styleBtnSvg.innerHTML = '<line x1="3" y1="9" x2="21" y2="9" /><line x1="3" y1="15" x2="21" y2="15" />';
        } else if (style === 'dashed') {
            styleBtnSvg.innerHTML = '<line x1="3" y1="12" x2="8" y2="12" /><line x1="13" y1="12" x2="16" y2="12" /><line x1="21" y1="12" x2="22" y2="12" />';
        } else if (style === 'dotted') {
            // Using stroke-width for dots as in DOT definition
            styleBtnSvg.innerHTML = '<line x1="4" y1="12" x2="4.01" y2="12" /><line x1="12" y1="12" x2="12.01" y2="12" /><line x1="20" y1="12" x2="20.01" y2="12" />';
            styleBtnSvg.setAttribute('stroke-width', '3');
        }
        if (style !== 'dotted') styleBtnSvg.setAttribute('stroke-width', '2');
    }
}

export function applyStrokeStyleToSelection(style) {
    if (state.selectedIndices.size === 0) return;
    pushHistory();
    for (const idx of state.selectedIndices) {
        if (state.strokes[idx]) state.strokes[idx].style = style;
    }
    redraw();
}

export function updateSelectionStyleActive(style) {
    const btns = document.querySelectorAll('.sel-style-options .style-btn');
    btns.forEach(b => b.classList.toggle('active', b.dataset.style === style));
}


/**
 * Show or hide the selection contextual panel.
 * Populates color swatches and brush slider from first selected stroke.
 */
export function renderSelectionPanel() {
    const panel = document.getElementById('selection-panel');
    if (!panel) return;
    if (state.selectedIndices.size === 0) { animateOut(panel, () => panel.classList.add('hidden')); return; }
    panel.classList.remove('closing');
    panel.classList.remove('hidden');

    const swatchContainer = document.getElementById('sel-color-swatches');
    if (swatchContainer && swatchContainer.childElementCount === 0) {
        const PALETTE = ['#b22222', '#00113a', '#046307', '#5b0080', '#5c4033', '#d4af37', '#333333', '#515f74'];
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

    const firstIdx = [...state.selectedIndices][0];
    const firstStroke = state.strokes[firstIdx];
    if (firstStroke) {
        updateSelectionSwatchActive(firstStroke.color);
        const slider = document.getElementById('sel-brush-size');
        const label = document.getElementById('sel-brush-value');
        if (slider) slider.value = firstStroke.width;
        if (label) label.textContent = `${firstStroke.width}px`;
        
        const style = firstStroke.style || 'solid';
        updateSelectionStyleActive(style);
        if (state.selectedIndices.size === 1) {
            setActiveStrokeStyle(style);
        }
    }
}

export function updateSelectionSwatchActive(color) {
    document.querySelectorAll('.sel-swatch-dot').forEach(d => {
        d.classList.toggle('active', d.style.background === color || d.title === color);
    });
}

export function applyColorToSelection(color) {
    if (state.selectedIndices.size === 0) return;
    pushHistory();
    for (const idx of state.selectedIndices) {
        if (state.strokes[idx]) state.strokes[idx].color = color;
    }
    renderEquationPanel();
    redraw();
}

// ─── Equation Panel ───────────────────────────────────────────────────────────

/**
 * Rebuild the left pane equation list from the current strokes array.
 * Diffs against existing cards to avoid unnecessary DOM churn.
 */
export function renderEquationPanel() {
    const placeholder = document.getElementById('equation-placeholder');

    const existingCards = new Map();
    state.equationList.querySelectorAll('.eq-card').forEach(el => {
        const idx = parseInt(el.getAttribute('data-stroke-index'), 10);
        if (!isNaN(idx)) existingCards.set(idx, el);
    });

    const validIndices = new Set();
    let validCount = 0;

    state.strokes.forEach((stroke, idx) => {
        if (!stroke.equationStrings) return;
        validCount++;
        validIndices.add(idx);

        if (existingCards.has(idx)) {
            // ── Update existing card in-place ──
            const card = existingCards.get(idx);
            card.setAttribute('data-stroke-index', idx);
            card.classList.toggle('editing', state.editingStrokeIndex === idx);
            card.classList.toggle('selected', state.selectedIndices.has(idx));

            const swatch = card.querySelector('.eq-swatch');
            if (swatch) swatch.style.background = stroke.color || '#7c3aed';

            const body = card.querySelector('.eq-body');
            if (body) {
                const eqStr = JSON.stringify(stroke.equationStrings);
                if (body.dataset.eqStr !== eqStr) {
                    body.dataset.eqStr = eqStr;
                    _buildEqBody(body, stroke);
                }
            }

            const snapToggle = card.querySelector('.snap-toggle');
            if (snapToggle && stroke.explicitForm) {
                const snappedStr = String(stroke.snapped);
                if (snapToggle.dataset.snapped !== snappedStr) {
                    snapToggle.dataset.snapped = snappedStr;
                    snapToggle.title = stroke.snapped ? 'Show original' : 'Snap to curve';
                    snapToggle.innerHTML = _snapToggleSVG(stroke.snapped);
                }
            }
        } else {
            // ── Create new card ──
            const card = _buildEqCard(stroke, idx);
            state.equationList.appendChild(card);
        }
    });

    existingCards.forEach((card, idx) => {
        if (!validIndices.has(idx)) card.remove();
    });

    if (placeholder) placeholder.style.display = validCount === 0 ? '' : 'none';
}

function _snapToggleSVG(snapped) {
    return snapped
        ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2z"/><path d="M8 12h8M12 8v8"/></svg>`
        : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>`;
}

function _buildEqBody(body, stroke) {
    body.innerHTML = '';
    if (stroke.equationStrings.explicit) {
        const line = document.createElement('div');
        line.className = 'eq-line';
        line.textContent = stroke.equationStrings.explicit;
        body.appendChild(line);
    } else {
        for (const key of ['x', 'y']) {
            if (stroke.equationStrings[key]) {
                const line = document.createElement('div');
                line.className = 'eq-line';
                line.textContent = stroke.equationStrings[key];
                body.appendChild(line);
            }
        }
    }
    if (stroke.equationStrings.note) {
        stroke.equationStrings.note.split('\n').forEach(text => {
            const line = document.createElement('div');
            line.className = 'eq-line';
            line.style.color = 'var(--text-muted)';
            line.style.fontSize = '0.78rem';
            line.textContent = text;
            body.appendChild(line);
        });
    }
}

function _buildEqCard(stroke, idx) {
    const card = document.createElement('div');
    card.className = 'eq-card eq-card-new';
    card.setAttribute('data-stroke-index', idx);
    if (state.editingStrokeIndex === idx) card.classList.add('editing');
    if (state.selectedIndices.has(idx)) card.classList.add('selected');

    card.addEventListener('mouseenter', () => {
        state.hoveredStrokeIndex = idx;
        startDimAnimation(0.28);
    });
    card.addEventListener('mouseleave', () => {
        startDimAnimation(1.0);
        const clearIdx = idx;
        setTimeout(() => {
            if (state.hoveredStrokeIndex === clearIdx) state.hoveredStrokeIndex = null;
        }, state.DIM_DURATION_MS + 20);
    });

    card.addEventListener('click', (e) => {
        if (e.target.closest('.snap-toggle')) return;
        e.preventDefault();
        if (e.shiftKey) {
            if (state.selectedIndices.has(idx)) state.selectedIndices.delete(idx);
            else state.selectedIndices.add(idx);
        } else {
            if (state.mode !== 'cursor') setMode('cursor');
            state.selectedIndices = new Set([idx]);
            if (state.selectedImageIndex !== null) { state.selectedImageIndex = null; state.imageDragState = null; renderImagePanel(); }
        }
        renderEquationPanel();
        _panToStrokeIfNecessary(idx);
        clearTimeout(state._selPanelRevealTimer);
        state._selPanelRevealTimer = setTimeout(() => {
            if (!state._isDoubleClickPending) {
                if (!state.plotBar.classList.contains('hidden')) closePlotBar();
                renderSelectionPanel();
            }
        }, 220);
        redraw();
    });

    card.addEventListener('dblclick', (e) => {
        if (e.target.closest('.snap-toggle')) return;
        state._isDoubleClickPending = true;
        clearTimeout(state._selPanelRevealTimer);
        state._selPanelRevealTimer = null;

        state.selectedIndices.clear();
        state.selectionDragState = null;
        if (state.selectedImageIndex !== null) { state.selectedImageIndex = null; state.imageDragState = null; renderImagePanel(); }
        renderSelectionPanel();

        const expr = _getEditExpr(stroke);
        document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
        card.classList.add('editing');

        if (!state.plotBar.classList.contains('hidden')) {
            state.editingStrokeIndex = idx;
            state.plotInput.value = expr;
            state.plotInput.focus();
            state.plotInput.select();
            startDimAnimation(0.28);
        } else {
            openPlotBar(expr, idx);
        }
        renderEquationPanel();
        redraw();
        setTimeout(() => { state._isDoubleClickPending = false; }, 0);
    });

    const swatch = document.createElement('div');
    swatch.className = 'eq-swatch';
    swatch.style.background = stroke.color || '#7c3aed';
    card.appendChild(swatch);

    const body = document.createElement('div');
    body.className = 'eq-body';
    body.dataset.eqStr = JSON.stringify(stroke.equationStrings);
    _buildEqBody(body, stroke);
    card.appendChild(body);

    if (stroke.explicitForm) {
        const toggleSnap = document.createElement('button');
        toggleSnap.className = 'snap-toggle';
        toggleSnap.dataset.snapped = String(stroke.snapped);
        toggleSnap.title = stroke.snapped ? 'Show original' : 'Snap to curve';
        toggleSnap.innerHTML = _snapToggleSVG(stroke.snapped);
        toggleSnap.addEventListener('click', (e) => {
            e.stopPropagation();
            pushHistory();
            stroke.snapped = !stroke.snapped;
            renderEquationPanel();
            redraw();
        });
        card.appendChild(toggleSnap);
    }

    return card;
}

function _getEditExpr(stroke) {
    if (stroke.explicitForm?.raw) return stroke.explicitForm.raw;
    if (stroke.explicitForm?.eq) {
        const orientation = stroke.explicitForm.type?.endsWith('-x') ? 'yx' : 'xy';
        return eqToTypable(stroke.explicitForm.eq, orientation);
    }
    if (stroke.equationStrings?.explicit) return eqToTypable(stroke.equationStrings.explicit, 'xy');
    return '';
}

// ─── Plot Bar ─────────────────────────────────────────────────────────────────

/**
 * Compile a mathjs expression string into a fast JS function of one variable.
 * Returns the function or null on failure.
 * varName: 'x' or 'y'
 */
function _compileMathExpr(exprStr, varName) {
    try {
        const scope = { x: 0, y: 0 };
        const compiled = mathjs.compile(exprStr);
        // Validate it evaluates to a number
        scope[varName] = 1;
        const test = compiled.evaluate(scope);
        if (typeof test !== 'number' && !mathjs.isUnit(test)) return null;
        return (v) => {
            scope[varName] = v;
            try {
                const r = compiled.evaluate(scope);
                return typeof r === 'number' ? r : NaN;
            } catch { return NaN; }
        };
    } catch { return null; }
}

/**
 * Prettify a mathjs expression for display: unicode superscripts, · for *, π for pi.
 */
function _prettifyExpr(s) {
    const SUP = { '2': '\u00b2', '3': '\u00b3', '4': '\u2074', '5': '\u2075', '6': '\u2076', '7': '\u2077', '8': '\u2078', '9': '\u2079' };
    return s
        .replace(/\^([2-9])(?!\d)/g, (_, n) => SUP[n] || ('^' + n))
        .replace(/\*/g, '\u00b7')
        .replace(/\bpi\b/gi, '\u03c0')
        .trim();
}

/**
 * Parse a user-entered function string into { orientation, fn }.
 * Accepts "y = expr" or "x = expr". Returns null on failure.
 * Uses mathjs for robust parsing: handles sinx, 2x, |x|, log2(x), etc.
 */
export function parseExpressionInput(raw) {
    const str = raw.trim();
    let orientation, exprStr;

    const yMatch = str.match(/^y\s*=\s*(.+)$/i);
    const xMatch = str.match(/^x\s*=\s*(.+)$/i);

    if (yMatch) { orientation = 'xy'; exprStr = yMatch[1].trim(); }
    else if (xMatch) { orientation = 'yx'; exprStr = xMatch[1].trim(); }
    else {
        if (str.includes('=')) {
            const imp = _parseImplicitEquation(str);
            if (imp) return imp;
        }
        orientation = 'xy'; exprStr = str;
    }

    const varName = orientation === 'xy' ? 'x' : 'y';
    const fn = _compileMathExpr(exprStr, varName);
    if (!fn) return null;

    const prefix = orientation === 'xy' ? 'y = ' : 'x = ';
    const formatted = prefix + _prettifyExpr(cleanDisplayExpression(exprStr));

    return { orientation, fn, raw: str, formatted };
}

/**
 * Clean up a mathematical expression for human-readable display.
 * Resolves redundant signs (+-, --, etc.) and normalises spacing.
 */
export function cleanDisplayExpression(raw) {
    let s = raw.trim();

    // 1. Double signs (recursive to handle things like +--+)
    let prev;
    do {
        prev = s;
        s = s.replace(/\+\+/g, '+')
             .replace(/\-\-/g, '+')
             .replace(/\+\-/g, '-')
             .replace(/\-\+/g, '-');
    } while (s !== prev);

    // 2. Normalise spacing
    // Remove all spaces first
    s = s.replace(/\s+/g, '');

    // Inject spaces around operators: = + - * / ^
    // We'll use a placeholder for ** if it exists (though user usually types ^)
    s = s.replace(/\*\*/g, '@@');
    s = s.replace(/([=+\-*\/^])/g, ' $1 ');
    s = s.replace(/@@/g, ' ** ');

    // 3. Cleanup multiple spaces
    s = s.replace(/\s+/g, ' ').trim();

    // 4. Fix unary minus/plus
    // Unary minus at the very start: "- x" -> "-x"
    s = s.replace(/^- /g, '-');
    // Unary plus at the very start: "+ x" -> "x" (optional, but cleaner)
    s = s.replace(/^\+ /g, '');

    // Unary after an operator or parenthesis: "( - x" -> "(-x)", "* - x" -> "* -x"
    // Note: step 1 already resolved binary +- to binary -, so we only care about * - or / - or ^ - or ( -
    s = s.replace(/([=(\[+\-*\/^])\s+([-+])\s+/g, '$1 $2');

    // 5. Final polish: remove spaces around power/exponent operator if preferred,
    // but user asked for "cleaning up spacing", usually y = x^2 is cleaner than y = x ^ 2.
    // However, let's keep it consistent for now. If we want x^2:
    s = s.replace(/\s+\^\s+/g, '^');

    return s;
}

// ─── Implicit Equation Engine ─────────────────────────────────────────────────

/**
 * Compile a two-variable mathjs expression into a fast F(x,y) function.
 * Returns the function or null on failure.
 */
function _compileImplicitFn(lhsStr, rhsStr) {
    try {
        const scope = { x: 0, y: 0 };
        const lhsC = mathjs.compile(lhsStr);
        const rhsC = mathjs.compile(rhsStr);
        // Validate
        const test = lhsC.evaluate(scope) - rhsC.evaluate(scope);
        if (!isFinite(test)) return null;
        return (x, y) => {
            scope.x = x; scope.y = y;
            try {
                const l = lhsC.evaluate(scope);
                const r = rhsC.evaluate(scope);
                if (typeof l !== 'number' || typeof r !== 'number') return NaN;
                return l - r;
            } catch { return NaN; }
        };
    } catch { return null; }
}

/**
 * Try to parse an implicit equation "lhs = rhs" where both sides can contain x and y.
 * Returns { type:'implicit', fn:(x_math,y_math)=>number, raw, formatted } or null.
 * Uses mathjs — handles sinx, 2x, |x|, log2(x), abs(), etc.
 */
function _parseImplicitEquation(str) {
    // Locate the first '=' not inside parentheses
    let depth = 0, eqIdx = -1;
    for (let i = 0; i < str.length; i++) {
        if (str[i] === '(') depth++;
        else if (str[i] === ')') depth--;
        else if (str[i] === '=' && depth === 0) { eqIdx = i; break; }
    }
    if (eqIdx < 0) return null;

    const lhs = str.slice(0, eqIdx).trim();
    const rhs = str.slice(eqIdx + 1).trim();
    if (!lhs || !rhs) return null;

    const fn = _compileImplicitFn(lhs, rhs);
    if (!fn) return null;

    const formatted = `${_prettifyExpr(lhs)} = ${_prettifyExpr(rhs)}`;
    return { type: 'implicit', fn, raw: str, formatted };
}

/**
 * Marching squares: find all zero-contours of F(x,y) over the current viewport.
 * Returns an array of stroke objects — one per connected component of the curve.
 *
 * Coordinate convention:
 *   • fn(x, y_math) uses standard math orientation (y positive = up).
 *   • Grid is sampled in world space; y_world = −y_math, so we pass −y_world to fn.
 *   • Output points are in world space ({x, y} with y_world = −y_math).
 */
function buildImplicitStrokes(parsed, color, width, style) {
    const W = cssW(), H = cssH();
    const xMin = screenToWorld(0, 0).x;
    const xMax = screenToWorld(W, 0).x;
    const yMin = screenToWorld(0, 0).y;   // world top  (smallest world y)
    const yMax = screenToWorld(0, H).y;   // world bottom (largest world y)

    const fn = parsed.fn;

    // Resolution: ~3 grid cells per CSS pixel, clamped to [150, 400]
    const RES = Math.min(400, Math.max(150, Math.floor(Math.min(W, H) / 3)));
    const COLS = RES, ROWS = RES;
    const dx = (xMax - xMin) / COLS;
    const dy = (yMax - yMin) / ROWS;

    // ── 1. Sample F on a (ROWS+1) × (COLS+1) grid ───────────────────────────
    // Singularity threshold: discard values that are unreasonably large
    // (avoids spurious zero-crossings near poles like 1/x at x=0)
    const SINGULARITY_THRESH = 1e6;
    const vals = new Float64Array((ROWS + 1) * (COLS + 1));
    for (let r = 0; r <= ROWS; r++) {
        const yMath = -(yMin + r * dy);   // flip world y → math y
        for (let c = 0; c <= COLS; c++) {
            const v = fn(xMin + c * dx, yMath);
            vals[r * (COLS + 1) + c] = (isFinite(v) && Math.abs(v) < SINGULARITY_THRESH) ? v : NaN;
        }
    }

    // ── 2. Find crossing points on each grid edge ────────────────────────────
    // Horizontal edge (r, c)–(r, c+1):  key = r * COLS + c
    // Vertical   edge (r, c)–(r+1, c): key = VB + r * (COLS+1) + c
    const VB = (ROWS + 1) * COLS;
    const crossPt = new Map();

    // Bisect along an edge to refine the zero crossing (3 iterations ~ 12.5% of cell)
    function refineHoriz(r, c, t0) {
        const yMath = -(yMin + r * dy);
        let lo = 0, hi = 1, t = t0;
        for (let iter = 0; iter < 4; iter++) {
            const mid = (lo + hi) / 2;
            const vm = fn(xMin + (c + mid) * dx, yMath);
            if (!isFinite(vm) || Math.abs(vm) >= SINGULARITY_THRESH) break;
            const v0 = fn(xMin + (c + lo) * dx, yMath);
            if ((v0 > 0) !== (vm > 0)) { hi = mid; } else { lo = mid; }
            t = mid;
        }
        return t;
    }
    function refineVert(r, c, t0) {
        const xW = xMin + c * dx;
        let lo = 0, hi = 1, t = t0;
        for (let iter = 0; iter < 4; iter++) {
            const mid = (lo + hi) / 2;
            const vm = fn(xW, -(yMin + (r + mid) * dy));
            if (!isFinite(vm) || Math.abs(vm) >= SINGULARITY_THRESH) break;
            const v0 = fn(xW, -(yMin + (r + lo) * dy));
            if ((v0 > 0) !== (vm > 0)) { hi = mid; } else { lo = mid; }
            t = mid;
        }
        return t;
    }

    for (let r = 0; r <= ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const v0 = vals[r * (COLS + 1) + c];
            const v1 = vals[r * (COLS + 1) + c + 1];
            if (isFinite(v0) && isFinite(v1) && (v0 > 0) !== (v1 > 0)) {
                const t = refineHoriz(r, c, v0 / (v0 - v1));
                crossPt.set(r * COLS + c, { x: xMin + (c + t) * dx, y: yMin + r * dy });
            }
        }
    }
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c <= COLS; c++) {
            const v0 = vals[r * (COLS + 1) + c];
            const v1 = vals[(r + 1) * (COLS + 1) + c];
            if (isFinite(v0) && isFinite(v1) && (v0 > 0) !== (v1 > 0)) {
                const t = refineVert(r, c, v0 / (v0 - v1));
                crossPt.set(VB + r * (COLS + 1) + c, { x: xMin + c * dx, y: yMin + (r + t) * dy });
            }
        }
    }

    // ── 3. Pair crossings within each cell into segments ─────────────────────
    const segs = [];
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const cellPts = [];
            const b  = crossPt.get(r * COLS + c);                  if (b)  cellPts.push(b);
            const ri = crossPt.get(VB + r * (COLS + 1) + c + 1);   if (ri) cellPts.push(ri);
            const t  = crossPt.get((r + 1) * COLS + c);            if (t)  cellPts.push(t);
            const l  = crossPt.get(VB + r * (COLS + 1) + c);       if (l)  cellPts.push(l);

            if (cellPts.length === 2) {
                segs.push(cellPts);
            } else if (cellPts.length === 4) {
                // Saddle point: disambiguate using the cell-centre sign
                const cv  = fn(xMin + (c + 0.5) * dx, -(yMin + (r + 0.5) * dy));
                const v00 = vals[r * (COLS + 1) + c];
                if (isFinite(cv) && (cv > 0) === (v00 > 0)) {
                    segs.push([cellPts[0], cellPts[3]]);
                    segs.push([cellPts[1], cellPts[2]]);
                } else {
                    segs.push([cellPts[0], cellPts[1]]);
                    segs.push([cellPts[2], cellPts[3]]);
                }
            }
        }
    }
    if (segs.length === 0) return [];

    // ── 4. Chain segments into ordered paths with an O(n) hash-map walk ──────
    // Use integer grid indices as keys instead of float strings — exact, no precision loss
    const ptKey = p => {
        const ci = Math.round((p.x - xMin) / dx);
        const ri = Math.round((p.y - yMin) / dy);
        return `${ci},${ri}`;
    };
    const adj = new Map();
    for (let i = 0; i < segs.length; i++) {
        const ka = ptKey(segs[i][0]), kb = ptKey(segs[i][1]);
        if (!adj.has(ka)) adj.set(ka, []); adj.get(ka).push({ i, end: 0 });
        if (!adj.has(kb)) adj.set(kb, []); adj.get(kb).push({ i, end: 1 });
    }

    const used = new Uint8Array(segs.length);
    const chains = [];
    for (let s = 0; s < segs.length; s++) {
        if (used[s]) continue;
        used[s] = 1;
        const chain = [segs[s][0], segs[s][1]];

        // Extend forward from chain tail
        for (;;) {
            const neighbors = adj.get(ptKey(chain[chain.length - 1]));
            if (!neighbors) break;
            let grew = false;
            for (const { i, end } of neighbors) {
                if (used[i]) continue;
                used[i] = 1;
                chain.push(end === 0 ? segs[i][1] : segs[i][0]);
                grew = true; break;
            }
            if (!grew) break;
        }
        // Extend backward from chain head
        for (;;) {
            const neighbors = adj.get(ptKey(chain[0]));
            if (!neighbors) break;
            let grew = false;
            for (const { i, end } of neighbors) {
                if (used[i]) continue;
                used[i] = 1;
                chain.unshift(end === 1 ? segs[i][0] : segs[i][1]);
                grew = true; break;
            }
            if (!grew) break;
        }

        if (chain.length >= 2) chains.push(chain);
    }

    // ── 5. Build stroke objects (points are already in world space) ───────────
    return chains.map(pts => ({
        color: color || state.activeColor,
        width: width || state.brushWidth,
        style: style || state.activeStrokeStyle || 'solid',
        points: pts,
        isPlotted: true,
        isImplicit: true,
        plottedExpr: parsed.formatted,
        plottedRaw: parsed.raw,
    }));
}

/**
 * Sample a parsed function over the visible world range and build a stroke.
 * Returns the stroke or null if too few valid points were produced.
 */
export function buildPlottedStroke(parsed, color, width, style) {
    const W = cssW(), H = cssH();
    const points = [];

    // Adaptive sampling: start with coarse grid, subdivide where curvature is high
    function adaptiveSample(getPoint, tMin, tMax, maxDepth) {
        const pts = [];
        function subdivide(t0, p0, t2, p2, depth) {
            const t1 = (t0 + t2) / 2;
            const p1 = getPoint(t1);
            if (!p1) { pts.push(p0); return; }
            if (depth >= maxDepth) { pts.push(p0); return; }
            // Check if midpoint is close to the chord — if not, subdivide
            const mx = (p0.x + p2.x) / 2;
            const my = (p0.y + p2.y) / 2;
            const dist2 = (p1.x - mx) ** 2 + (p1.y - my) ** 2;
            if (dist2 > 0.01) { // 0.1 world units threshold
                subdivide(t0, p0, t1, p1, depth + 1);
                subdivide(t1, p1, t2, p2, depth + 1);
            } else {
                pts.push(p0);
            }
        }
        const COARSE = 200;
        const coarse = [];
        for (let i = 0; i <= COARSE; i++) {
            const t = tMin + (i / COARSE) * (tMax - tMin);
            const p = getPoint(t);
            if (p) coarse.push({ t, p });
        }
        for (let i = 0; i < coarse.length - 1; i++) {
            subdivide(coarse[i].t, coarse[i].p, coarse[i + 1].t, coarse[i + 1].p, 0);
        }
        if (coarse.length > 0) pts.push(coarse[coarse.length - 1].p);
        return pts;
    }

    if (parsed.orientation === 'xy') {
        const xMin = screenToWorld(0, 0).x;
        const xMax = screenToWorld(W, 0).x;
        const getPoint = (x) => {
            const yMath = parsed.fn(x);
            if (!isFinite(yMath)) return null;
            const y = -yMath;
            const s = worldToScreen(x, y);
            if (s.y < -H * 2 || s.y > H * 3) return null;
            return { x, y };
        };
        points.push(...adaptiveSample(getPoint, xMin, xMax, 6));
    } else {
        const yWorldMin = screenToWorld(0, H).y;
        const yWorldMax = screenToWorld(0, 0).y;
        const getPoint = (yWorld) => {
            const x = parsed.fn(-yWorld);
            if (!isFinite(x)) return null;
            const s = worldToScreen(x, yWorld);
            if (s.x < -W * 2 || s.x > W * 3) return null;
            return { x, y: yWorld };
        };
        points.push(...adaptiveSample(getPoint, yWorldMin, yWorldMax, 6));
    }

    if (points.length < 2) return null;
    return {
        color: color || state.activeColor,
        width: width || state.brushWidth,
        style: style || state.activeStrokeStyle || 'solid',
        points,
        isPlotted: true,
        plottedExpr: parsed.formatted,
        plottedRaw: parsed.raw,
    };
}

/**
 * Rebuild all plotted strokes based on the current viewport.
 * Call after zoom or pan so curves always fill the visible area.
 */
export function rebuildPlottedStrokes() {
    if (!state.strokes.some(s => s.isPlotted)) return;

    const newArray = [];
    const seen = new Set();

    for (const stroke of state.strokes) {
        if (!stroke.isPlotted || !stroke.plottedRaw) {
            newArray.push(stroke);
            continue;
        }
        if (seen.has(stroke.plottedRaw)) continue; // duplicate component — handled on first occurrence
        seen.add(stroke.plottedRaw);

        const parsed = parseExpressionInput(stroke.plottedRaw);
        if (!parsed) { newArray.push(stroke); continue; }

        if (stroke.isImplicit) {
            const chains = buildImplicitStrokes(parsed, stroke.color, stroke.width, stroke.style);
            if (!chains.length) { newArray.push(stroke); continue; }
            chains.forEach(ns => {
                normalizeStroke(ns); resampleStroke(ns); buildCatmullRomSpline(ns);
                classifyCurve(ns); recognizeExplicitForm(ns);
                ns.explicitForm = { type: 'plotted', eq: ns.plottedExpr, rmse: 0, raw: ns.plottedRaw };
                buildSnappedPoints(ns);
                ns.equationStrings = { explicit: ns.plottedExpr, x: null, y: null, note: '' };
                newArray.push(ns);
            });
        } else {
            const rebuilt = buildPlottedStroke(parsed, stroke.color, stroke.width, stroke.style);
            if (!rebuilt) { newArray.push(stroke); continue; }
            // Preserve metadata not produced by buildPlottedStroke
            normalizeStroke(rebuilt); resampleStroke(rebuilt); buildCatmullRomSpline(rebuilt);
            classifyCurve(rebuilt); recognizeExplicitForm(rebuilt);
            rebuilt.explicitForm = { type: 'plotted', eq: rebuilt.plottedExpr, rmse: 0, raw: rebuilt.plottedRaw };
            buildSnappedPoints(rebuilt);
            rebuilt.equationStrings = stroke.equationStrings;
            newArray.push(rebuilt);
        }
    }

    state.strokes = newArray;

    // Fix out-of-bounds selection
    if (state.selectedIndices) {
        [...state.selectedIndices].forEach(i => { if (i >= state.strokes.length) state.selectedIndices.delete(i); });
    }
    if (state.editingStrokeIndex !== null && state.editingStrokeIndex >= state.strokes.length) {
        state.editingStrokeIndex = null;
    }
}

/**
 * Run the full pipeline on a plotted stroke and push to strokes[].
 * Replaces editingStrokeIndex if set.
 */
export function commitPlottedStroke(stroke) {
    normalizeStroke(stroke);
    resampleStroke(stroke);
    buildCatmullRomSpline(stroke);
    classifyCurve(stroke);
    recognizeExplicitForm(stroke);
    stroke.explicitForm = { type: 'plotted', eq: stroke.plottedExpr, rmse: 0, raw: stroke.plottedRaw };
    buildSnappedPoints(stroke);
    stroke.equationStrings = { explicit: stroke.plottedExpr, x: null, y: null, note: '' };

    pushHistory();
    if (state.editingStrokeIndex !== null && state.strokes[state.editingStrokeIndex]) {
        state.strokes[state.editingStrokeIndex] = stroke;
    } else {
        state.strokes.push(stroke);
        state.editingStrokeIndex = state.strokes.length - 1;
    }

    updateStrokeCount();
    markInteracted();
    updateHint();
    renderEquationPanel();
    redraw();
}

export function openPlotBar(prefillExpr, strokeIdx) {
    const alreadyOpen = !state.plotBar.classList.contains('hidden');
    state.editingStrokeIndex = strokeIdx !== undefined ? strokeIdx : null;
    state.plotInput.value = prefillExpr || '';

    if (alreadyOpen) {
        state.plotInput.focus();
        state.plotInput.select();
    } else {
        state.plotBar.classList.remove('closing');
        state.plotBar.classList.remove('hidden');
        state.plotInput.focus();
        state.plotInput.select();
    }

    const addFnBtn = document.getElementById('add-fn-btn');
    if (addFnBtn && state.editingStrokeIndex === null) addFnBtn.classList.add('active');
    if (state.editingStrokeIndex !== null) startDimAnimation(0.28);
}

export function closePlotBar() {
    const wasEditing = state.editingStrokeIndex !== null;
    animateOut(state.plotBar, () => state.plotBar.classList.add('hidden'));
    state.plotInput.value = '';
    state.editingStrokeIndex = null;
    document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
    const addFnBtn = document.getElementById('add-fn-btn');
    if (addFnBtn) addFnBtn.classList.remove('active');
    if (wasEditing) {
        if (state.hoveredStrokeIndex === null) startDimAnimation(1.0);
        else startDimAnimation(0.28);
    }
}

export function tryPlot() {
    const raw = state.plotInput.value.trim();
    if (!raw) return;

    const parsed = parseExpressionInput(raw);
    if (!parsed) {
        state.plotInput.style.color = 'var(--danger)';
        setTimeout(() => { state.plotInput.style.color = ''; }, 800);
        return;
    }

    let color = state.activeColor, width = state.brushWidth, style = state.activeStrokeStyle;
    if (state.editingStrokeIndex !== null && state.strokes[state.editingStrokeIndex]) {
        color = state.strokes[state.editingStrokeIndex].color;
        width = state.strokes[state.editingStrokeIndex].width;
        style = state.strokes[state.editingStrokeIndex].style || 'solid';
    }

    // ── Implicit equations: marching squares → one stroke per connected component
    if (parsed.type === 'implicit') {
        const chains = buildImplicitStrokes(parsed, color, width, style);
        if (!chains || chains.length === 0) {
            state.plotInput.style.color = 'var(--danger)';
            setTimeout(() => { state.plotInput.style.color = ''; }, 800);
            return;
        }
        // Single history entry covers all components
        pushHistory();
        const replaceIdx = (state.editingStrokeIndex !== null && state.strokes[state.editingStrokeIndex])
            ? state.editingStrokeIndex : null;

        chains.forEach((stroke, i) => {
            normalizeStroke(stroke);
            resampleStroke(stroke);
            buildCatmullRomSpline(stroke);
            classifyCurve(stroke);
            recognizeExplicitForm(stroke);
            stroke.explicitForm = { type: 'plotted', eq: stroke.plottedExpr, rmse: 0, raw: stroke.plottedRaw };
            buildSnappedPoints(stroke);
            stroke.equationStrings = { explicit: stroke.plottedExpr, x: null, y: null, note: '' };

            if (i === 0 && replaceIdx !== null) {
                state.strokes[replaceIdx] = stroke;
            } else {
                state.strokes.push(stroke);
            }
        });

        state.editingStrokeIndex = null;
        closePlotBar();
        updateStrokeCount();
        markInteracted();
        updateHint();
        renderEquationPanel();
        redraw();
        return;
    }

    // ── Explicit y = f(x) or x = f(y)
    const stroke = buildPlottedStroke(parsed, color, width, style);
    if (!stroke) {
        state.plotInput.style.color = 'var(--danger)';
        setTimeout(() => { state.plotInput.style.color = ''; }, 800);
        return;
    }
    commitPlottedStroke(stroke);
    closePlotBar();
}

// ─── Import / Export ──────────────────────────────────────────────────────────

export function getStrokes() {
    return JSON.parse(JSON.stringify(state.strokes));
}

export function exportCanvas() {
    if (state.strokes.length === 0 && state.overlayImages.length === 0) return;
    const payload = state.strokes.map(s => {
        const entry = {
            color: s.color,
            width: s.width,
            style: s.style || 'solid',
            points: s.points.filter(p => isFinite(p.x) && isFinite(p.y)),
        };
        if (s.isCSV) entry.isCSV = true;
        if (s.isPlotted) entry.isPlotted = true;
        if (s.plottedRaw) entry.plottedRaw = s.plottedRaw;
        return entry;
    });
    const blob = new Blob(
        [JSON.stringify({ strokes: payload, images: state.overlayImages.map(serializeImage) }, null, 2)],
        { type: 'application/json' }
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'canvas.json';
    a.click();
    URL.revokeObjectURL(a.href);
}

export function importCanvas(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
        let payload;
        try {
            payload = JSON.parse(e.target.result);
        } catch {
            console.warn('[Draw2Function] importCanvas: invalid JSON.');
            return;
        }

        const strokePayload = Array.isArray(payload) ? payload : (payload.strokes || []);
        const imagePayload = Array.isArray(payload) ? [] : (payload.images || []);

        if (strokePayload.length === 0 && imagePayload.length === 0) {
            console.warn('[Draw2Function] importCanvas: empty payload.');
            return;
        }

        pushHistory();

        for (const entry of strokePayload) {
            if (!Array.isArray(entry.points) || entry.points.length === 0) continue;
            const s = {
                color: entry.color || '#515f74',
                width: typeof entry.width === 'number' ? entry.width : 3,
                style: entry.style || 'solid',
                points: entry.points.filter(p => isFinite(p.x) && isFinite(p.y)),
            };
            if (!s.points.length) continue;

            if (entry.isPlotted && entry.plottedRaw) {
                const parsed = parseExpressionInput(entry.plottedRaw);
                if (parsed) {
                    const expr = parsed.formatted || entry.plottedRaw;
                    if (parsed.type === 'implicit') {
                        // Rebuild each connected component from the implicit equation
                        const chains = buildImplicitStrokes(parsed, s.color, s.width, s.style);
                        chains.forEach(stroke => {
                            normalizeStroke(stroke); resampleStroke(stroke);
                            buildCatmullRomSpline(stroke); classifyCurve(stroke);
                            recognizeExplicitForm(stroke);
                            stroke.explicitForm = { type: 'plotted', eq: expr, rmse: 0, raw: entry.plottedRaw };
                            buildSnappedPoints(stroke);
                            stroke.equationStrings = { explicit: expr, x: null, y: null, note: '' };
                            state.strokes.push(stroke);
                        });
                        if (chains.length > 0) continue;
                    } else {
                        const rebuilt = buildPlottedStroke(parsed, s.color, s.width, s.style);
                        if (rebuilt) {
                            normalizeStroke(rebuilt); resampleStroke(rebuilt);
                            buildCatmullRomSpline(rebuilt); classifyCurve(rebuilt);
                            recognizeExplicitForm(rebuilt);
                            rebuilt.explicitForm = { type: 'plotted', eq: expr, rmse: 0, raw: entry.plottedRaw };
                            buildSnappedPoints(rebuilt);
                            rebuilt.equationStrings = { explicit: expr, x: null, y: null, note: '' };
                            state.strokes.push(rebuilt);
                            continue;
                        }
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
            state.strokes.push(s);
        }

        Promise.all(imagePayload.map(rehydrateImage)).then(loaded => {
            state.overlayImages.push(...loaded.filter(Boolean));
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

// ─── Manual Point Entry ──────────────────────────────────────────────────────

export function openPointEntryBar() {
    if (state.pointEntryBar) {
        closePlotBar();
        state.pointEntryBar.classList.remove('closing');
        state.pointEntryBar.classList.remove('hidden');
        state.isEnteringPoints = true;
        state.manualPoints = [];
        state.pointInput.focus();
        const addPtsBtn = document.getElementById('add-pts-btn');
        if (addPtsBtn) addPtsBtn.classList.add('active');
    }
}

export function closePointEntryBar() {
    if (state.pointEntryBar) {
        animateOut(state.pointEntryBar, () => state.pointEntryBar.classList.add('hidden'));
        state.isEnteringPoints = false;
        state.manualPoints = [];
        state.pointInput.value = '';
        const addPtsBtn = document.getElementById('add-pts-btn');
        if (addPtsBtn) addPtsBtn.classList.remove('active');
        redraw();
    }
}

export function addManualPoint(manualCoord) {
    if (manualCoord) {
        state.manualPoints.push({ x: manualCoord.x, y: manualCoord.y });
        state.pointInput.focus();
        redraw();
        return;
    }

    const raw = state.pointInput.value.trim();
    if (!raw) return;

    // Parse coordinates: handles "1, 2", "(1, 2)", "1 2"
    const cleaned = raw.replace(/[()]/g, '');
    const parts = cleaned.split(/[\s,]+/).filter(Boolean);
    if (parts.length < 2) {
        state.pointInput.style.color = 'var(--danger)';
        setTimeout(() => { state.pointInput.style.color = ''; }, 800);
        return;
    }

    const x = parseFloat(parts[0]);
    const yMath = parseFloat(parts[1]);
    if (!isFinite(x) || !isFinite(yMath)) {
        state.pointInput.style.color = 'var(--danger)';
        setTimeout(() => { state.pointInput.style.color = ''; }, 800);
        return;
    }

    // Standard math convention: y is up, but standard world points: y is down
    const y = -yMath;
    state.manualPoints.push({ x, y });
    state.pointInput.value = '';
    state.pointInput.focus();
    redraw();
}

export function commitManualPoints() {
    if (state.manualPoints.length < 2) {
        if (state.manualPoints.length === 0) {
            closePointEntryBar();
        } else {
            state.pointInput.placeholder = "Need at least 2 points";
            setTimeout(() => { state.pointInput.placeholder = "e.g. 5, -2"; }, 1500);
        }
        return;
    }

    pushHistory();
    const stroke = {
        color: state.activeColor,
        width: state.brushWidth,
        style: state.activeStrokeStyle,
        points: [...state.manualPoints],
        isManualPoints: true
    };

    normalizeStroke(stroke);
    resampleStroke(stroke);
    buildCatmullRomSpline(stroke);
    classifyCurve(stroke);
    recognizeExplicitForm(stroke);
    buildSnappedPoints(stroke);
    generateEquationStrings(stroke);

    state.strokes.push(stroke);
    closePointEntryBar();
    updateStrokeCount();
    updateHint();
    renderEquationPanel();
    redraw();
}

export function exportLastStrokeAsCSV() {
    const stroke = state.strokes[state.strokes.length - 1];
    if (!stroke) return;

    const exportPts = (stroke.snapped && stroke.snappedPoints && stroke.snappedPoints.length > 0)
        ? stroke.snappedPoints : stroke.points;
    if (!exportPts || exportPts.length === 0) return;

    const validPts = exportPts.filter(p => isFinite(p.x) && isFinite(p.y));
    if (validPts.length === 0) return;

    const meta = `# style:${stroke.style || 'solid'},width:${stroke.width},color:${stroke.color}`;
    const rows = validPts.map(p => `${p.x.toFixed(1)},${(-p.y).toFixed(1)}`);
    const blob = new Blob([[meta, ...rows].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'stroke.csv';
    a.click();
    URL.revokeObjectURL(a.href);
}

// ─── Image Tracing (Gemini) ───────────────────────────────────────────────────

export async function traceImageCurves() {
    const oi = state.overlayImages[state.selectedImageIndex];
    if (!oi) return;

    const btn = document.getElementById('img-trace-btn');
    if (btn) { btn.textContent = 'Detecting…'; btn.disabled = true; }

    const offscreen = document.createElement('canvas');
    offscreen.width = oi.img.naturalWidth;
    offscreen.height = oi.img.naturalHeight;
    offscreen.getContext('2d').drawImage(oi.img, 0, 0);
    const base64 = offscreen.toDataURL('image/jpeg', 0.85).split(',')[1];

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
                role: 'user', parts: [
                    { text: TRACE_PROMPT },
                    { inlineData: { mimeType: 'image/jpeg', data: base64 } },
                ]
            }],
        });

        const curves = JSON.parse((result.text || '').replace(/```json|```/g, '').trim());
        if (!Array.isArray(curves) || curves.length === 0) throw new Error('No curves detected in this image.');

        pushHistory();
        const TRACE_COLORS = ['#b22222', '#046307', '#5b0080', '#00113a', '#d4af37', '#5c4033'];
        let added = 0;

        curves.forEach((curve, i) => {
            const color = TRACE_COLORS[i % TRACE_COLORS.length];

            if (curve.kind === 'explicit') {
                const expr = (curve.equation || '').trim();
                if (!expr) return;
                const parsed = parseExpressionInput(expr);
                if (!parsed) { console.warn('[Trace] Could not parse expression:', expr); return; }

                const W = cssW(), H = cssH(), SAMPLES = 400;
                const points = [];
                if (parsed.orientation === 'xy') {
                    const xMin = screenToWorld(0, 0).x, xMax = screenToWorld(W, 0).x;
                    for (let s = 0; s <= SAMPLES; s++) {
                        const x = xMin + (s / SAMPLES) * (xMax - xMin);
                        const yMath = parsed.fn(x);
                        if (!isFinite(yMath)) continue;
                        const y = -yMath;
                        if (worldToScreen(x, y).y < -H * 2 || worldToScreen(x, y).y > H * 3) continue;
                        points.push({ x, y });
                    }
                } else {
                    const yWorldMin = screenToWorld(0, H).y, yWorldMax = screenToWorld(0, 0).y;
                    for (let s = 0; s <= SAMPLES; s++) {
                        const yWorld = yWorldMin + (s / SAMPLES) * (yWorldMax - yWorldMin);
                        const x = parsed.fn(-yWorld);
                        if (!isFinite(x)) continue;
                        if (worldToScreen(x, yWorld).x < -W * 2 || worldToScreen(x, yWorld).x > W * 3) continue;
                        points.push({ x, y: yWorld });
                    }
                }
                if (points.length < 2) return;

                const stroke = { color, width: 2, points, isPlotted: true, plottedExpr: expr, plottedRaw: expr };
                normalizeStroke(stroke); resampleStroke(stroke); buildCatmullRomSpline(stroke);
                classifyCurve(stroke); recognizeExplicitForm(stroke);
                stroke.explicitForm = {
                    type: stroke.explicitForm?.type || curve.type || 'plotted',
                    eq: expr, rmse: stroke.explicitForm?.rmse ?? 0, raw: expr,
                };
                buildSnappedPoints(stroke); generateEquationStrings(stroke);
                state.strokes.push(stroke); added++;
                return;
            }

            if (curve.kind === 'implicit') {
                const cx = Number(curve.cx ?? 0), cy = Number(curve.cy ?? 0);
                const rx = Math.abs(Number(curve.rx ?? 1)), ry = Math.abs(Number(curve.ry ?? 1));
                if (!isFinite(cx) || !isFinite(cy) || rx < 1e-6 || ry < 1e-6) return;
                const points = [];
                for (let s = 0; s <= 200; s++) {
                    const theta = (s / 200) * Math.PI * 2;
                    points.push({ x: cx + rx * Math.cos(theta), y: -(cy + ry * Math.sin(theta)) });
                }
                const stroke = { color, width: 2, points };
                normalizeStroke(stroke); resampleStroke(stroke); buildCatmullRomSpline(stroke);
                classifyCurve(stroke); recognizeExplicitForm(stroke);
                buildSnappedPoints(stroke); generateEquationStrings(stroke);
                state.strokes.push(stroke); added++;
            }
        });

        if (added === 0) throw new Error('Detected curves could not be plotted — check the console for details.');
        updateStrokeCount(); updateHint(); renderEquationPanel(); redraw();

    } catch (err) {
        console.error('[Draw2Function] traceImageCurves error:', err);
        const msg = (err.message || '').toLowerCase();
        const errStr = String(err).toLowerCase();
        const status = err.status || err.statusCode || err.code || 0;
        const isNoKey = msg.includes('no gemini api key set');
        const isInvalidKey = status === 400 || status === 401 ||
            msg.includes('api_key_invalid') || msg.includes('invalid api key') ||
            msg.includes('api key not valid') || msg.includes('api_key') ||
            msg.includes('invalid_api_key') || msg.includes('unauthorized') ||
            msg.includes('unauthenticated') || errStr.includes('api_key_invalid') ||
            errStr.includes('invalid_api_key') || errStr.includes('api key') ||
            errStr.includes('[400]') || errStr.includes('[401]');

        if (!isNoKey) {
            let toastMsg, toastType;
            if (isInvalidKey) {
                toastMsg = 'Invalid API key. Please check your Gemini key in Settings.';
                toastType = 'error';
                setTimeout(() => document.getElementById('settings-btn')?.click(), 400);
            } else if (status === 403 || msg.includes('permission') || msg.includes('forbidden') || msg.includes('quota') || errStr.includes('[403]')) {
                toastMsg = 'API access denied or quota exceeded. Check your Gemini key permissions.'; toastType = 'error';
            } else if (status === 429 || msg.includes('rate limit') || msg.includes('resource_exhausted') || msg.includes('too many requests') || errStr.includes('[429]')) {
                toastMsg = 'Rate limit reached. Wait a moment and try again.'; toastType = 'warning';
            } else if (status >= 500 || msg.includes('internal') || msg.includes('server error') || msg.includes('unavailable')) {
                toastMsg = 'Gemini service error. Please try again in a moment.'; toastType = 'warning';
            } else if (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('network')) {
                toastMsg = 'Network error. Check your internet connection and try again.'; toastType = 'warning';
            } else if (msg.includes('no curves detected')) {
                toastMsg = 'No curves detected in this image. Try uploading a clearer graph.'; toastType = 'info';
            } else if (msg.includes('could not be plotted')) {
                toastMsg = 'Curves were detected but could not be plotted. Check the console for details.'; toastType = 'warning';
            } else if (msg.includes('json') || msg.includes('parse') || msg.includes('unexpected token')) {
                toastMsg = 'Unexpected response from Gemini. Please try again.'; toastType = 'warning';
            } else {
                toastMsg = 'Curve detection failed: ' + (err.message || 'Unknown error'); toastType = 'error';
            }
            showToast(toastMsg, toastType, 6000);
        }
    } finally {
        if (btn) { btn.textContent = 'Trace curves'; btn.disabled = false; }
    }
}

// ─── Init ─────────────────────────────────────────────────────────────────────

/**
 * Wire up all UI event listeners and perform initial render.
 * Called once from app.js after DOM is ready.
 */
export function initUI() {
    // Initial UI state
    setActiveStrokeStyle(state.activeStrokeStyle || 'solid');
    // Plot bar
    if (state.plotBtn) state.plotBtn.addEventListener('click', tryPlot);
    if (state.plotInput) {
        state.plotInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); tryPlot(); }
            if (e.key === 'Escape') closePlotBar();
        });
    }
    if (state.plotCloseBtn) state.plotCloseBtn.addEventListener('click', closePlotBar);

    // Add-function button
    const addFnBtn = document.getElementById('add-fn-btn');
    if (addFnBtn) {
        addFnBtn.addEventListener('click', () => {
            if (state.plotBar && !state.plotBar.classList.contains('hidden') && state.editingStrokeIndex === null) {
                closePlotBar();
            } else {
                if (state.selectedIndices.size > 0 || state.selectedImageIndex !== null) {
                    state.selectedIndices.clear(); state.selectedImageIndex = null; state.imageDragState = null;
                    renderEquationPanel(); renderSelectionPanel(); renderImagePanel(); redraw();
                }
                state.editingStrokeIndex = null;
                document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
                openPlotBar();
            }
        });
    }

    // Add-points button
    const addPtsBtn = document.getElementById('add-pts-btn');
    if (addPtsBtn) {
        addPtsBtn.addEventListener('click', () => {
            if (state.pointEntryBar && !state.pointEntryBar.classList.contains('hidden')) {
                closePointEntryBar();
            } else {
                openPointEntryBar();
            }
        });
    }

    // Point entry bar listeners
    if (state.pointInput) {
        state.pointInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (state.pointInput.value.trim() === '') {
                    commitManualPoints();
                } else {
                    addManualPoint();
                }
            }
            if (e.key === 'Escape') closePointEntryBar();
        });
    }
    if (state.pointAddBtn) state.pointAddBtn.addEventListener('click', addManualPoint);
    if (state.pointDoneBtn) state.pointDoneBtn.addEventListener('click', commitManualPoints);

    // Global click listener for auto-committing manual points if clicking outside
    document.addEventListener('mousedown', (e) => {
        if (!state.isEnteringPoints) return;
        
        const bar = state.pointEntryBar;
        const addPtsBtn = document.getElementById('add-pts-btn');
        const canvas = state.canvas;
        
        // If we click outside the bar, not on the toggle button, AND not on the canvas
        if (bar && !bar.contains(e.target) && 
            addPtsBtn && !addPtsBtn.contains(e.target) &&
            canvas && !canvas.contains(e.target)) {
            
            if (state.manualPoints.length > 0) {
                commitManualPoints();
            } else {
                closePointEntryBar();
            }
        }
    });

    // Mode buttons
    if (state.modeDrawBtn) state.modeDrawBtn.addEventListener('click', () => setMode('draw'));
    if (state.modeEraseBtn) state.modeEraseBtn.addEventListener('click', () => setMode('erase'));
    if (state.modeCursorBtn) state.modeCursorBtn.addEventListener('click', () => setMode('cursor'));
    if (state.eraseFullBtn) state.eraseFullBtn.addEventListener('click', () => setEraseMode('full'));
    if (state.erasePartialBtn) state.erasePartialBtn.addEventListener('click', () => setEraseMode('partial'));

    // Zoom buttons
    if (state.zoomInBtn) state.zoomInBtn.addEventListener('click', () => applyZoom(ZOOM_STEP, cssW() / 2, cssH() / 2));
    if (state.zoomOutBtn) state.zoomOutBtn.addEventListener('click', () => applyZoom(1 / ZOOM_STEP, cssW() / 2, cssH() / 2));
    if (state.zoomResetBtn) state.zoomResetBtn.addEventListener('click', () => {
        state.scale = Math.min(cssW(), cssH()) / 20;
        state.xOffset = cssW() / 2;
        state.yOffset = cssH() / 2;
        updateZoomDisplay();
        redraw();
    });

    // History
    if (state.undoBtn) {
        state.undoBtn.addEventListener('click', () => {
            if (state.undoStack.length === 0) return;
            const currentSnapshot = { strokes: JSON.parse(JSON.stringify(state.strokes)), images: state.overlayImages.map(serializeImage) };
            state.redoStack.push(currentSnapshot);
            if (state.redoStack.length > state.MAX_HISTORY) state.redoStack.shift();
            const snapshot = state.undoStack.pop();
            const snapStrokes = Array.isArray(snapshot) ? snapshot : snapshot.strokes;
            if (state.editingStrokeIndex !== null && state.editingStrokeIndex >= snapStrokes.length) closePlotBar();
            restoreSnapshot(snapshot);
            updateHistoryButtons();
        });
    }

    if (state.redoBtn) {
        state.redoBtn.addEventListener('click', () => {
            if (state.redoStack.length === 0) return;
            state.undoStack.push({ strokes: JSON.parse(JSON.stringify(state.strokes)), images: state.overlayImages.map(serializeImage) });
            if (state.undoStack.length > state.MAX_HISTORY) state.undoStack.shift();
            const snapshot = state.redoStack.pop();
            const snapStrokes = Array.isArray(snapshot) ? snapshot : snapshot.strokes;
            if (state.editingStrokeIndex !== null && state.editingStrokeIndex >= snapStrokes.length) closePlotBar();
            restoreSnapshot(snapshot);
            updateHistoryButtons();
        });
    }

    if (state.clearBtn) {
        state.clearBtn.addEventListener('click', () => {
            if (state.strokes.length === 0 && !state.currentStroke && state.overlayImages.length === 0) return;
            closePlotBar();
            pushHistory();
            state.strokes = []; state.currentStroke = null; state.isDrawing = false;
            state.selectedIndices.clear(); state.selectionDragState = null;
            state.overlayImages = []; state.selectedImageIndex = null; state.imageDragState = null;
            updateStrokeCount(); updateHint();
            renderEquationPanel(); renderSelectionPanel(); renderImagePanel();
            redraw();
        });
    }

    // Export / Import
    const exportCSVBtn = document.getElementById('export-csv-btn');
    if (exportCSVBtn) exportCSVBtn.addEventListener('click', exportLastStrokeAsCSV);

    const exportCanvasBtn = document.getElementById('export-canvas-btn');
    if (exportCanvasBtn) exportCanvasBtn.addEventListener('click', exportCanvas);

    const importCanvasBtn = document.getElementById('import-canvas-btn');
    const importCanvasInput = document.getElementById('import-canvas-input');
    if (importCanvasBtn && importCanvasInput) {
        importCanvasBtn.addEventListener('click', () => {
            importCanvasInput.click();
        });
        importCanvasInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) importCanvas(file);
            e.target.value = '';
        });
    }

    // CSV upload
    if (state.csvUploadBtn && state.csvFileInput) {
        state.csvUploadBtn.addEventListener('click', () => state.csvFileInput.click());
        state.csvFileInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = (event) => {
                const lines = event.target.result.split('\n');
                const points = [];
                let color = state.activeColor, width = state.brushWidth, style = state.activeStrokeStyle;
                
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed) continue;
                    
                    if (trimmed.startsWith('#')) {
                        const mStyle = trimmed.match(/style:([a-z]+)/);
                        if (mStyle) style = mStyle[1];
                        const mWidth = trimmed.match(/width:([0-9.]+)/);
                        if (mWidth) width = parseFloat(mWidth[1]);
                        const mColor = trimmed.match(/color:(#[0-9a-fA-F]+)/);
                        if (mColor) color = mColor[1];
                        continue;
                    }
                    
                    const parts = trimmed.split(',');
                    if (parts.length < 2) continue;
                    const x = parseFloat(parts[0]), y = parseFloat(parts[1]);
                    if (!isFinite(x) || !isFinite(y)) continue;
                    points.push({ x, y: -y });
                }
                if (points.length === 0) {
                    console.warn('[Draw2Function] CSV: no valid finite numeric points found.');
                    e.target.value = '';
                    return;
                }
                pushHistory();
                const csvStroke = { color, width, style, points, isCSV: true };
                normalizeStroke(csvStroke);
                buildCSVSamples(csvStroke);
                buildCatmullRomSpline(csvStroke);
                assertSplineInterpolates(csvStroke);
                classifyCurve(csvStroke);
                recognizeExplicitForm(csvStroke);
                buildSnappedPoints(csvStroke);
                generateEquationStrings(csvStroke);
                state.strokes.push(csvStroke);
                updateStrokeCount(); updateHint(); renderEquationPanel(); redraw();
                e.target.value = '';
            };
            reader.readAsText(file);
        });
    }

    // Color picker
    if (state.colorPicker) {
        state.colorPicker.addEventListener('input', (e) => {
            if (state.activeDotForColorPicker) {
                state.activeDotForColorPicker.dataset.color = e.target.value;
                state.activeDotForColorPicker.style.background = e.target.value;
                setActiveColor(e.target.value);
            } else {
                setActiveColor(e.target.value);
            }
        });
        state.colorPicker.addEventListener('change', () => { state.activeDotForColorPicker = null; });
    }

    state.paletteDots.forEach(dot => {
        dot.addEventListener('click', () => setActiveColor(dot.dataset.color));
        dot.addEventListener('dblclick', () => {
            state.isPickingColor = true;
            state.activeDotForColorPicker = dot;
            state.colorPicker.click();
        });
    });

    const flyoutHide = (el) => { if (el) animateOut(el, () => el.classList.remove('visible')); };
    const flyoutShow = (el) => { if (el) { el.classList.remove('closing'); el.classList.add('visible'); } };
    const flyoutToggle = (el) => {
        if (!el) return;
        (el.classList.contains('visible') && !el.classList.contains('closing')) ? flyoutHide(el) : flyoutShow(el);
    };

    if (state.colorBtn && state.palette) {
        state.colorBtn.addEventListener('click', (e) => {
            if (e.target.closest('.flyout-panel')) return;
            flyoutToggle(state.palette);
            flyoutHide(state.brushControl);
            flyoutHide(document.getElementById('style-control'));
        });
    }
    if (state.brushBtn && state.brushControl) {
        state.brushBtn.addEventListener('click', (e) => {
            if (e.target.closest('.flyout-panel')) return;
            flyoutToggle(state.brushControl);
            flyoutHide(state.palette);
            flyoutHide(document.getElementById('style-control'));
        });
    }

    const styleBtn = document.getElementById('style-btn');
    const styleControl = document.getElementById('style-control');
    if (styleBtn && styleControl) {
        styleBtn.addEventListener('click', (e) => {
            if (e.target.closest('.flyout-panel')) return;
            flyoutToggle(styleControl);
            flyoutHide(state.palette);
            flyoutHide(state.brushControl);
        });
    }

    const styleDots = document.querySelectorAll('.style-dot');
    styleDots.forEach(dot => {
        dot.addEventListener('click', () => {
            setActiveStrokeStyle(dot.dataset.style);
            flyoutHide(styleControl);
        });
    });

    const selStyleBtns = document.querySelectorAll('.style-btn');
    selStyleBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const style = btn.dataset.style;
            applyStrokeStyleToSelection(style);
            updateSelectionStyleActive(style);
        });
    });
    document.addEventListener('click', (e) => {
        if (state.palette && state.colorBtn && !state.colorBtn.contains(e.target)) { state.isPickingColor = false; flyoutHide(state.palette); }
        if (state.brushControl && state.brushBtn && !state.brushBtn.contains(e.target)) flyoutHide(state.brushControl);
        const styleBtn = document.getElementById('style-btn');
        const styleControl = document.getElementById('style-control');
        if (styleControl && styleBtn && !styleBtn.contains(e.target)) flyoutHide(styleControl);
    });

    if (state.brushSlider) {
        state.brushSlider.addEventListener('input', (e) => {
            state.brushWidth = Number(e.target.value);
            const circle = document.getElementById('brush-icon-circle');
            if (circle) circle.setAttribute('r', Math.min(8, Math.max(1.5, state.brushWidth / 2)));
        });
    }

    // Selection panel controls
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
            if (!_selWidthPending) { pushHistory(); _selWidthPending = true; }
            for (const idx of state.selectedIndices) { if (state.strokes[idx]) state.strokes[idx].width = w; }
            redraw();
        });
        selBrushSize.addEventListener('change', () => { _selWidthPending = false; });
    }
    if (selDeleteBtn) {
        selDeleteBtn.addEventListener('click', () => {
            if (state.selectedIndices.size === 0) return;
            pushHistory();
            [...state.selectedIndices].sort((a, b) => b - a).forEach(idx => state.strokes.splice(idx, 1));
            state.selectedIndices.clear(); state.selectionDragState = null;
            updateStrokeCount(); updateHint();
            renderEquationPanel(); renderSelectionPanel(); redraw();
        });
    }
    if (selColorCustomBtn && selColorPickerEl) {
        selColorCustomBtn.addEventListener('click', () => selColorPickerEl.click());
        selColorPickerEl.addEventListener('input', (e) => {
            applyColorToSelection(e.target.value);
            updateSelectionSwatchActive(e.target.value);
        });
    }

    // Image upload
    const imgUploadBtn = document.getElementById('img-upload-btn');
    const imgFileInput = document.getElementById('img-file-input');
    if (imgUploadBtn && imgFileInput) {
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
                    const wW = 20, wH = wW * (img.naturalHeight / img.naturalWidth);
                    const wX = screenToWorld(cssW() / 2, cssH() / 2).x - wW / 2;
                    const wY = screenToWorld(cssW() / 2, cssH() / 2).y - wH / 2;
                    state.overlayImages.push({ id: newImgId(), img, src, worldX: wX, worldY: wY, worldW: wW, worldH: wH, opacity: 1.0 });
                    state.selectedImageIndex = state.overlayImages.length - 1;
                    setMode('cursor');
                    markInteracted();
                    renderImagePanel();
                    redraw();
                };
                img.src = src;
            };
            reader.readAsDataURL(file);
            e.target.value = '';
        });
    }

    // Image panel controls
    const imgOpacitySlider = document.getElementById('img-opacity-slider');
    const imgOpacityLabel = document.getElementById('img-opacity-value');
    const imgDeleteBtn = document.getElementById('img-delete-btn');
    const imgTraceBtn = document.getElementById('img-trace-btn');
    let _opacityPending = false;

    if (imgOpacitySlider) {
        imgOpacitySlider.addEventListener('input', () => {
            const oi = state.overlayImages[state.selectedImageIndex];
            if (!oi) return;
            if (!_opacityPending) { pushHistory(); _opacityPending = true; }
            oi.opacity = Number(imgOpacitySlider.value) / 100;
            if (imgOpacityLabel) imgOpacityLabel.textContent = `${imgOpacitySlider.value}%`;
            redraw();
        });
        imgOpacitySlider.addEventListener('change', () => { _opacityPending = false; });
    }
    if (imgDeleteBtn) {
        imgDeleteBtn.addEventListener('click', () => {
            if (state.selectedImageIndex === null || !state.overlayImages[state.selectedImageIndex]) return;
            pushHistory();
            state.overlayImages.splice(state.selectedImageIndex, 1);
            state.selectedImageIndex = null; state.imageDragState = null;
            renderImagePanel(); redraw();
        });
    }
    if (imgTraceBtn) imgTraceBtn.addEventListener('click', traceImageCurves);

    // Pane resizer
    const SOFT_COLLAPSE_THRESHOLD = 150;
    const HARD_COLLAPSE_THRESHOLD = 60;
    let isResizingPane = false;

    if (state.paneResizer && state.leftPane) {
        state.paneResizer.addEventListener('pointerdown', (e) => {
            isResizingPane = true;
            state.paneResizer.setPointerCapture(e.pointerId);
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            state.leftPane.style.transition = 'none';
            state.paneResizer.classList.add('dragging');
        });
        state.paneResizer.addEventListener('pointermove', (e) => {
            if (!isResizingPane) return;
            const maxW = window.innerWidth - 60;
            const newWidth = Math.min(Math.max(e.clientX, 0), maxW);
            if (newWidth <= HARD_COLLAPSE_THRESHOLD) {
                state.leftPane.style.transition = 'width 0.25s ease';
                state.leftPaneContainer.classList.add('collapsed');
                state.leftPane.style.width = '0px';
                isResizingPane = false;
                state.paneResizer.releasePointerCapture(e.pointerId);
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                state.paneResizer.classList.remove('dragging');
                setTimeout(() => { state.leftPane.style.transition = ''; }, 250);
            } else {
                state.leftPane.style.width = newWidth + 'px';
            }
        });
        const stopResize = (e) => {
            if (!isResizingPane) return;
            isResizingPane = false;
            state.paneResizer.releasePointerCapture(e.pointerId);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            state.paneResizer.classList.remove('dragging');
            if (state.leftPane.getBoundingClientRect().width < SOFT_COLLAPSE_THRESHOLD) {
                state.leftPane.style.transition = 'width 0.3s ease';
                state.leftPaneContainer.classList.add('collapsed');
                state.leftPane.style.width = '0px';
                setTimeout(() => { state.leftPane.style.transition = ''; }, 300);
            } else {
                state.leftPane.style.transition = '';
            }
        };
        state.paneResizer.addEventListener('pointerup', stopResize);
        state.paneResizer.addEventListener('pointercancel', stopResize);
    }

    state.toggleBtn.addEventListener('click', () => {
        state.leftPaneContainer.classList.remove('collapsed');
        state.leftPane.style.transition = 'width 0.3s ease';
        state.leftPane.style.width = '280px';
        setTimeout(() => { state.leftPane.style.transition = ''; }, 300);
    });

    // Settings modal
    const modal = document.getElementById('settings-modal');
    const settingsBtn = document.getElementById('settings-btn');
    const settingsClose = document.getElementById('settings-close');
    const keyInput = document.getElementById('gemini-key-input');
    const keySaveBtn = document.getElementById('gemini-key-save');

    if (modal && settingsBtn) {
        const settingsCard = document.getElementById('settings-card');
        keyInput.value = '';
        settingsBtn.addEventListener('click', () => {
            keyInput.value = '';
            if (settingsCard) settingsCard.classList.remove('closing');
            modal.classList.remove('backdrop-exit');
            modal.classList.remove('hidden');
            setTimeout(() => keyInput.focus(), 50);
        });
        const closeModal = () => {
            modal.classList.add('backdrop-exit');
            animateOut(settingsCard, () => {
                modal.classList.remove('backdrop-exit');
                modal.classList.add('hidden');
            });
        };
        settingsClose.addEventListener('click', closeModal);
        modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
        keySaveBtn.addEventListener('click', () => {
            const key = keyInput.value.trim();
            if (key) {
                sessionStorage.setItem('gemini_api_key', key);
                keyInput.value = '';
                closeModal();
                showToast('API key saved for this session.', 'success');
            } else {
                keyInput.style.borderColor = 'rgba(178,34,34,0.6)';
                setTimeout(() => { keyInput.style.borderColor = ''; }, 1200);
                showToast('Please enter a valid API key.', 'warning');
            }
        });
        keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') keySaveBtn.click(); });
    }

    // Global click: deselect on click outside
    document.addEventListener('click', (e) => {
        const isPlotBar = e.target.closest('#plot-bar');
        const isEqCard = e.target.closest('.eq-card');
        const isCanvas = e.target.closest('#drawing-canvas');
        const isSelectionPanel = e.target.closest('#selection-panel');
        const isImagePanel = e.target.closest('#image-panel');
        const isCanvasStrokeHit = isCanvas && state.mode === 'cursor' && (() => {
            const sp = { x: e.clientX - state.canvas.getBoundingClientRect().left, y: e.clientY - state.canvas.getBoundingClientRect().top };
            return findStrokeAtScreenPoint(sp.x, sp.y) !== -1;
        })();

        if (!isPlotBar && !isEqCard && !e.target.closest('#add-fn-btn') && !state.plotBar.classList.contains('hidden') && !isCanvasStrokeHit) {
            clearTimeout(state._selPanelRevealTimer);
            state._selPanelRevealTimer = setTimeout(() => {
                if (!state._isDoubleClickPending) closePlotBar();
            }, 220);
        }

        if (isEqCard || isCanvas || e.target.closest('.toolbar') || isPlotBar || e.target.closest('button') || isSelectionPanel || isImagePanel) return;

        let cleared = false;
        if (state.selectedIndices.size > 0 || state.selectedImageIndex !== null) {
            state.selectedIndices.clear(); state.selectedImageIndex = null; state.imageDragState = null;
            cleared = true;
        }
        if (cleared) { renderEquationPanel(); renderSelectionPanel(); renderImagePanel(); redraw(); }
    });

    // Shortcuts popup
    const shortcutsPopup = document.getElementById('shortcuts-popup');
    const shortcutsClose = document.getElementById('shortcuts-close');
    const appNameChip = document.getElementById('app-name-chip');
    if (appNameChip && shortcutsPopup && shortcutsClose) {
        appNameChip.style.cursor = 'pointer';
        const hideShortcuts = () => animateOut(shortcutsPopup, () => shortcutsPopup.classList.add('hidden'));
        appNameChip.addEventListener('click', (e) => {
            if (e.target.closest('#shortcuts-popup')) return;
            e.stopPropagation();
            if (shortcutsPopup.classList.contains('hidden') || shortcutsPopup.classList.contains('closing')) {
                shortcutsPopup.classList.remove('closing');
                shortcutsPopup.classList.remove('hidden');
            } else {
                hideShortcuts();
            }
        });
        shortcutsClose.addEventListener('click', (e) => { e.stopPropagation(); hideShortcuts(); });
        document.addEventListener('click', (e) => { if (!appNameChip.contains(e.target)) hideShortcuts(); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideShortcuts(); });
    }

}

/** Determine if stroke is currently visible in viewport. If not, pan to center it. */
function _panToStrokeIfNecessary(idx) {
    const stroke = state.strokes[idx];
    if (!stroke || !stroke.points.length) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of stroke.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }

    const sMin = worldToScreen(minX, minY);
    const sMax = worldToScreen(maxX, maxY);

    const W = cssW(), H = cssH();
    const pad = 40; // Screen-pixel padding for "already on screen" check
    const isVisible = (
        sMin.x >= pad &&
        sMin.y >= pad &&
        sMax.x <= W - pad &&
        sMax.y <= H - pad
    );

    if (!isVisible) {
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        const targetX = W / 2 - (centerX * state.scale);
        const targetY = H / 2 - (centerY * state.scale);
        animatePanTo(targetX, targetY);
    }
}

/** Smoothly animate state.xOffset/yOffset to target values. */
export function animatePanTo(targetX, targetY, duration = 400) {
    cancelPanAnimation();

    const startX = state.xOffset;
    const startY = state.yOffset;
    const startTime = performance.now();

    function step(now) {
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / duration, 1);
        
        // Quad ease-out
        const t = progress * (2 - progress);
        
        state.xOffset = startX + (targetX - startX) * t;
        state.yOffset = startY + (targetY - startY) * t;
        
        redraw();

        if (progress < 1) {
            state._panAnimHandle = requestAnimationFrame(step);
        } else {
            state._panAnimHandle = null;
            rebuildPlottedStrokes();
            redraw();
        }
    }
    state._panAnimHandle = requestAnimationFrame(step);
}

/** Stop any active pan animation. To be called on user interaction. */
export function cancelPanAnimation() {
    if (state._panAnimHandle) {
        cancelAnimationFrame(state._panAnimHandle);
        state._panAnimHandle = null;
    }
}
