/**
 * app.js — Draw2Function entry point
 *
 * Owns:
 *   • DOM element population into state
 *   • Canvas pointer events
 *   • Keyboard shortcuts
 *   • Resize observer
 *   • init()
 *
 * All mutable state lives in state.js and is shared via the `state` object.
 * Dependency order: state.js ← math.js ← renderer.js ← ui.js ← app.js
 *
 * Usage in index.html:
 *   <script type="module" src="app.js"></script>
 */

import { state, newImgId } from './state.js';

import {
	normalizeStroke,
	resampleStroke,
	buildCatmullRomSpline,
	classifyCurve,
	recognizeExplicitForm,
	buildSnappedPoints,
	generateEquationStrings,
	eqToTypable,
} from './math.js';

import {
	redraw,
	resizeCanvas,
	startDimAnimation,
	findHoveredKeyPoint,
	screenToWorld,
	worldToScreen,
	getScreenPoint,
	getSelectionWorldBBox,
	getHandleCursor,
	cssW,
	cssH,
	pointInImage,
	pointInSelectionBox,
} from './renderer.js';

import {
	pushHistory,
	pushHistorySnapshot,
	serializeImage,
	renderEquationPanel,
	renderSelectionPanel,
	renderImagePanel,
	setMode,
	setActiveColor,
	applyZoom,
	updateZoomDisplay,
	updateStrokeCount,
	updateHint,
	markInteracted,
	eraseAt,
	erasePartialAt,
	findNearestEndpoint,
	findNearestSegment,
	findNearestKnot,
	findStrokeAtScreenPoint,
	findHitHandle,
	findImageHandle,
	deepCopySelectedStrokes,
	openPlotBar,
	closePlotBar,
	openPointEntryBar,
	closePointEntryBar,
	addManualPoint,
	commitManualPoints,
	cancelPanAnimation,
	rebuildPlottedStrokes,
	updateHistoryButtons,
	ZOOM_STEP,
	initUI,
} from './ui.js';

// ─── Populate DOM refs into state ─────────────────────────────────────────────
// Must happen before any imported function runs, since they all read from state.

function populateState() {
	const el = (id) => document.getElementById(id);

	state.canvas = el('drawing-canvas');
	if (state.canvas) state.ctx = state.canvas.getContext('2d');

	state.colorPicker = el('color-picker');
	state.colorSwatch = el('color-swatch');
	state.paletteDots = document.querySelectorAll('.palette-dot');
	state.brushSlider = el('brush-size');
	state.undoBtn = el('undo-btn');
	state.redoBtn = el('redo-btn');
	state.clearBtn = el('clear-btn');
	state.strokeCount = el('stroke-count');
	state.coordsDisplay = el('coords-display');
	state.segmentDisplay = el('segment-display');
	state.zoomDisplay = el('zoom-display');
	state.canvasHint = el('canvas-hint');

	state.leftPaneContainer = el('left-pane-container');
	state.equationList = el('equation-list');
	state.leftPane = el('left-pane');
	state.paneResizer = el('pane-resizer');
	state.toggleBtn = el('toggle-left-pane');

	state.modeDrawBtn = el('mode-draw');
	state.modeEraseBtn = el('mode-erase');
	state.modeCursorBtn = el('mode-cursor');
	state.zoomInBtn = el('zoom-in-btn');
	state.zoomOutBtn = el('zoom-out-btn');
	state.zoomResetBtn = el('zoom-reset-btn');
	state.eraseSubmodeEl = el('erase-submode');
	state.eraseFullBtn = el('erase-full');
	state.erasePartialBtn = el('erase-partial');

	state.csvUploadBtn = el('csv-upload-btn');
	state.csvFileInput = el('csv-file-input');

	state.plotBar = el('plot-bar');
	state.plotInput = el('plot-input');
	state.plotBtn = el('plot-btn');
	state.plotCloseBtn = el('plot-close-btn');

	state.palette = el('palette');
	state.brushControl = el('brush-control');
	state.colorBtn = el('color-btn');
	state.brushBtn = el('brush-btn');

	state.pointEntryBar = el('point-entry-bar');
	state.pointInput = el('point-input');
	state.pointAddBtn = el('point-add-btn');
	state.pointDoneBtn = el('point-done-btn');

	// Initialise collection types
	state.activePointers = new Map();
	state.selectedIndices = new Set();
}

// ─── Canvas Pointer Events ────────────────────────────────────────────────────

function initCanvasListeners() {
	if (!state.canvas) return;

	state.canvas.addEventListener('pointerdown', (e) => {
		cancelPanAnimation();
		e.preventDefault();
		state.canvas.setPointerCapture(e.pointerId);
		state.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

	markInteracted();

	state.isPickingColor = false;
	if (state.palette) state.palette.classList.remove('visible');
	if (state.brushControl) state.brushControl.classList.remove('visible');

	const sp = getScreenPoint(e);
	const wp = screenToWorld(sp.x, sp.y);

	// Manual Point Entry mode: clicks on canvas add points directly.
	if (state.isEnteringPoints) {
		e.preventDefault();
		// Automatically close plot bar if it's open
		if (state.plotBar && !state.plotBar.classList.contains('hidden')) {
			closePlotBar();
		}
		
		addManualPoint(wp); // Optional: addManualPoint could accept an object
		return;
	}

	if (state.mode === 'draw') {
		const wp = screenToWorld(sp.x, sp.y);
		if (!isFinite(wp.x) || !isFinite(wp.y)) {
			console.warn('[Draw2Function] pointerdown: non-finite world point, ignoring.');
			return;
		}
		state.isDrawing = true;

		const ep = findNearestEndpoint(sp.x, sp.y);
		if (ep) {
			const targetStroke = state.strokes[ep.strokeIdx];
			const snapPts = (targetStroke.snapped && targetStroke.snappedPoints?.length > 0)
				? targetStroke.snappedPoints : targetStroke.points;
			const snapPoint = ep.end === 'first' ? snapPts[0] : snapPts[snapPts.length - 1];

			const rawPts = targetStroke.points;
			const dFirst = Math.hypot(snapPoint.x - rawPts[0].x, snapPoint.y - rawPts[0].y);
			const dLast = Math.hypot(snapPoint.x - rawPts[rawPts.length - 1].x, snapPoint.y - rawPts[rawPts.length - 1].y);
			const rawEnd = dFirst <= dLast ? 'first' : 'last';

			state.currentStroke = {
				color: targetStroke.color,
				width: targetStroke.width,
				style: targetStroke.style || 'solid',
				points: [snapPoint],
				_continueFrom: { ...ep, point: snapPoint, rawEnd },
			};
		} else {
			state.currentStroke = {
				color: state.activeColor,
				width: state.brushWidth,
				style: state.activeStrokeStyle,
				points: [wp]
			};
		}
		state.continuationTarget = null;
		redraw();

	} else if (state.mode === 'erase') {
		if (state.eraseMode === 'partial') {
			state.isPartialErasing = true;
			pushHistory();
			erasePartialAt(sp.x, sp.y);
		} else {
			eraseAt(sp.x, sp.y);
		}

	} else if (state.mode === 'cursor') {
		if (state.activePointers.size > 1) return;

		// 1. Stroke resize handle
		const hi = findHitHandle(sp.x, sp.y);
		if (hi !== -1) {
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
			state.selectionDragState = {
				type: 'handle', handleIdx: hi, bbox,
				refWorld: refPoints[hi], anchorWorld: anchorPoints[hi],
				origStrokes: deepCopySelectedStrokes(), hasMoved: false,
			};
			return;
		}

		// 2. Stroke body
		const hitIdx = findStrokeAtScreenPoint(sp.x, sp.y);
		if (hitIdx !== -1) {
			if (e.shiftKey) {
				if (state.selectedIndices.has(hitIdx)) state.selectedIndices.delete(hitIdx);
				else state.selectedIndices.add(hitIdx);
			} else {
				if (!state.selectedIndices.has(hitIdx)) {
					state.selectedIndices = new Set([hitIdx]);
				}
			}
			state.selectedImageIndex = null;
			const wp2 = screenToWorld(sp.x, sp.y);
			state.selectionDragState = {
				type: 'move', startWorldX: wp2.x, startWorldY: wp2.y,
				origStrokes: deepCopySelectedStrokes(), hasMoved: false,
			};
			renderEquationPanel();
			clearTimeout(state._selPanelRevealTimer);
			state._selPanelRevealTimer = setTimeout(() => {
				if (!state._isDoubleClickPending) {
					if (!state.plotBar.classList.contains('hidden')) closePlotBar();
					renderSelectionPanel();
				}
			}, 220);
			renderImagePanel();
			redraw();
			return;
		}

		// 3. Image resize handle
		if (state.selectedImageIndex !== null && state.overlayImages[state.selectedImageIndex]) {
			const oi = state.overlayImages[state.selectedImageIndex];
			const imgHi = findImageHandle(oi, sp.x, sp.y);
			if (imgHi !== -1) {
				state.imageDragState = {
					type: 'handle', handleIdx: imgHi,
					origImg: serializeImage(oi),
					preSnapshot: {
						strokes: JSON.parse(JSON.stringify(state.strokes)),
						images: state.overlayImages.map(serializeImage),
					},
					hasMoved: false,
				};
				return;
			}
		}

		// 4. Image body
		let hitImgIdx = -1;
		for (let i = state.overlayImages.length - 1; i >= 0; i--) {
			if (pointInImage(state.overlayImages[i], sp.x, sp.y)) { hitImgIdx = i; break; }
		}
		if (hitImgIdx !== -1) {
			state.selectedImageIndex = hitImgIdx;
			state.selectedIndices.clear();
			const oi = state.overlayImages[hitImgIdx];
			const wp2 = screenToWorld(sp.x, sp.y);
			state.imageDragState = {
				type: 'move', origImg: serializeImage(oi),
				startWX: wp2.x, startWY: wp2.y,
				preSnapshot: {
					strokes: JSON.parse(JSON.stringify(state.strokes)),
					images: state.overlayImages.map(serializeImage),
				},
				hasMoved: false,
			};
			renderEquationPanel();
			renderSelectionPanel();
			renderImagePanel();
			redraw();
			return;
		}

		// 5. Selection box hit-test (Group drag)
		if (state.selectedIndices.size > 0 && pointInSelectionBox(sp.x, sp.y)) {
			const wp2 = screenToWorld(sp.x, sp.y);
			state.selectionDragState = {
				type: 'move', startWorldX: wp2.x, startWorldY: wp2.y,
				origStrokes: deepCopySelectedStrokes(), hasMoved: false,
			};
			// Re-render panels in case selection was just made (though rare here)
			renderEquationPanel();
			renderSelectionPanel();
			renderImagePanel();
			redraw();
			return;
		}

		// 6. Empty canvas — clear selection, start pan
		if (!e.shiftKey && (state.selectedIndices.size > 0 || state.selectedImageIndex !== null)) {
			state.selectedIndices.clear();
			state.selectedImageIndex = null;
			state.imageDragState = null;
			renderEquationPanel();
			renderSelectionPanel();
			renderImagePanel();
			redraw();
		}
		if (state.activePointers.size === 1) {
			state.panStart = sp;
			state.panOffsetStart = { x: state.xOffset, y: state.yOffset };
			state.selectionDragState = { type: 'pan' };
			state.canvas.classList.add('panning');
		}
	}
});

state.canvas.addEventListener('pointermove', (e) => {
	if (state.activePointers.has(e.pointerId)) {
		state.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
	}

	const sp = getScreenPoint(e);
	const wp = screenToWorld(sp.x, sp.y);

	if (isFinite(wp.x) && isFinite(wp.y)) {
		state.coordsDisplay.textContent = `x: ${wp.x.toFixed(1)}  y: ${(-wp.y).toFixed(1)}`;
	}

	// Key point hover
	const kpHit = findHoveredKeyPoint(sp.x, sp.y);
	if (kpHit !== state.hoveredKeyPoint) {
		state.hoveredKeyPoint = kpHit;
		const tooltip = document.getElementById('key-point-tooltip');
		if (tooltip) {
			if (kpHit) {
				tooltip.innerHTML =
					`<span class="kp-tooltip-label">${kpHit.label}</span>` +
					`<span class="kp-tooltip-coords">(${kpHit.worldX.toFixed(1)}, ${(-kpHit.worldY).toFixed(1)})</span>`;
				tooltip.style.left = e.clientX + 'px';
				tooltip.style.top = e.clientY + 'px';
				tooltip.classList.add('visible');
			} else {
				tooltip.classList.remove('visible');
			}
		}
	} else if (kpHit) {
		const tooltip = document.getElementById('key-point-tooltip');
		if (tooltip) { tooltip.style.left = e.clientX + 'px'; tooltip.style.top = e.clientY + 'px'; }
	}

	// Segment + knot hover
	const nearSeg = findNearestSegment(sp.x, sp.y);
	const nearKnot = findNearestKnot(sp.x, sp.y);
	if (nearSeg) {
		const prev = state.hoveredSegment;
		state.hoveredSegment = nearSeg;
		if (!prev || prev.seg !== nearSeg.seg) redraw();
		let info = `seg ${nearSeg.si + 1}/${nearSeg.segCount}  t=${nearSeg.t.toFixed(1)}`;
		if (nearKnot) info += `  knot ${nearKnot.ki}  (${nearKnot.knot.x.toFixed(1)}, ${(-nearKnot.knot.y).toFixed(1)})`;
		state.segmentDisplay.textContent = info;
	} else {
		if (state.hoveredSegment) { state.hoveredSegment = null; redraw(); }
		state.segmentDisplay.textContent = '';
	}

	// Endpoint snap preview
	if (state.mode === 'draw' && !state.isDrawing) {
		const ep = findNearestEndpoint(sp.x, sp.y);
		if (ep !== state.continuationTarget) { state.continuationTarget = ep; redraw(); }
	}

	// Pinch-to-zoom
	if (state.activePointers.size === 2) {
		e.preventDefault();
		const [a, b] = [...state.activePointers.values()];
		const dist = Math.hypot(a.x - b.x, a.y - b.y);
		const rect = state.canvas.getBoundingClientRect();
		const midX = (a.x + b.x) / 2 - rect.left;
		const midY = (a.y + b.y) / 2 - rect.top;
		if (state.lastPinchDist > 0) {
			applyZoom(dist / state.lastPinchDist, midX, midY);
			if (state.lastPinchMid) {
				state.xOffset += midX - state.lastPinchMid.x;
				state.yOffset += midY - state.lastPinchMid.y;
				redraw();
			}
		}
		state.lastPinchDist = dist;
		state.lastPinchMid = { x: midX, y: midY };
		return;
	}
	state.lastPinchDist = 0;
	state.lastPinchMid = null;

	// Draw
	if (state.mode === 'draw' && state.isDrawing && state.currentStroke) {
		e.preventDefault();
		if (state.continuationTarget !== null) { state.continuationTarget = null; redraw(); }
		if (!isFinite(wp.x) || !isFinite(wp.y)) return;
		const last = state.currentStroke.points[state.currentStroke.points.length - 1];
		const dx = wp.x - last.x, dy = wp.y - last.y;
		if (dx * dx + dy * dy < (1.5 / state.scale) ** 2) return;
		state.currentStroke.points.push(wp);
		redraw();

		// Erase
	} else if (state.mode === 'erase' && state.activePointers.has(e.pointerId)) {
		e.preventDefault();
		eraseAt(sp.x, sp.y);

		// Cursor
	} else if (state.mode === 'cursor') {

		if (state.imageDragState) {
			e.preventDefault();
			const oi = state.overlayImages[state.selectedImageIndex];
			if (!oi) { state.imageDragState = null; return; }

			if (state.imageDragState.type === 'move') {
				const dx = wp.x - state.imageDragState.startWX;
				const dy = wp.y - state.imageDragState.startWY;
				if (!state.imageDragState.hasMoved && (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05)) {
					state.imageDragState.hasMoved = true;
				}
				if (state.imageDragState.hasMoved) {
					const orig = state.imageDragState.origImg;
					oi.worldX = orig.worldX + dx;
					oi.worldY = orig.worldY + dy;
					redraw();
				}

			} else if (state.imageDragState.type === 'handle') {
				const orig = state.imageDragState.origImg;
				const hi = state.imageDragState.handleIdx;
				const oppositeMap = [4, 5, 6, 7, 0, 1, 2, 3];
				const origHandles = [
					{ x: orig.worldX, y: orig.worldY },
					{ x: orig.worldX + orig.worldW / 2, y: orig.worldY },
					{ x: orig.worldX + orig.worldW, y: orig.worldY },
					{ x: orig.worldX + orig.worldW, y: orig.worldY + orig.worldH / 2 },
					{ x: orig.worldX + orig.worldW, y: orig.worldY + orig.worldH },
					{ x: orig.worldX + orig.worldW / 2, y: orig.worldY + orig.worldH },
					{ x: orig.worldX, y: orig.worldY + orig.worldH },
					{ x: orig.worldX, y: orig.worldY + orig.worldH / 2 },
				];
				const anchor = origHandles[oppositeMap[hi]];
				const movesX = (hi !== 1 && hi !== 5);
				const movesY = (hi !== 3 && hi !== 7);
				let newX = orig.worldX, newY = orig.worldY, newW = orig.worldW, newH = orig.worldH;
				if (movesX) { newW = Math.max(0.5, Math.abs(wp.x - anchor.x)); newX = Math.min(wp.x, anchor.x); }
				if (movesY) { newH = Math.max(0.5, Math.abs(wp.y - anchor.y)); newY = Math.min(wp.y, anchor.y); }
				oi.worldX = newX; oi.worldY = newY; oi.worldW = newW; oi.worldH = newH;
				state.imageDragState.hasMoved = true;
				redraw();
			}
			return;
		}

		if (state.selectionDragState) {
			e.preventDefault();
			const { type } = state.selectionDragState;

			if (type === 'move') {
				const dx = wp.x - state.selectionDragState.startWorldX;
				const dy = wp.y - state.selectionDragState.startWorldY;
				if (!state.selectionDragState.hasMoved && (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05)) {
					state.selectionDragState.hasMoved = true;
					clearTimeout(state._selPanelRevealTimer);
					if (!state.plotBar.classList.contains('hidden')) closePlotBar();
					document.getElementById('selection-panel')?.classList.add('hidden');
				}
				if (state.selectionDragState.hasMoved) {
					for (const [idx, orig] of state.selectionDragState.origStrokes) {
						const s = state.strokes[idx];
						if (!s) continue;
						s.points = orig.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
						if (orig.snappedPoints) s.snappedPoints = orig.snappedPoints.map(p => ({ x: p.x + dx, y: p.y + dy }));
						if (s.spline) s.spline.controlPoints = orig.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
						s.snapped = orig.snapped !== undefined ? orig.snapped : s.snapped;
						s.explicitForm = orig.explicitForm || s.explicitForm;
					}
					redraw();
				}

			} else if (type === 'handle') {
				const { anchorWorld, refWorld } = state.selectionDragState;
				const dxRef = refWorld.x - anchorWorld.x;
				const dyRef = refWorld.y - anchorWorld.y;
				if (!state.selectionDragState.hasMoved) {
					clearTimeout(state._selPanelRevealTimer);
					if (!state.plotBar.classList.contains('hidden')) closePlotBar();
					document.getElementById('selection-panel')?.classList.add('hidden');
				}
				const scaleX = Math.abs(dxRef) > 1e-6 ? Math.max(0.01, (wp.x - anchorWorld.x) / dxRef) : 1;
				const scaleY = Math.abs(dyRef) > 1e-6 ? Math.max(0.01, (wp.y - anchorWorld.y) / dyRef) : 1;
				for (const [idx, orig] of state.selectionDragState.origStrokes) {
					const s = state.strokes[idx];
					if (!s) continue;
					s.points = orig.points.map(p => ({
						x: anchorWorld.x + (p.x - anchorWorld.x) * scaleX,
						y: anchorWorld.y + (p.y - anchorWorld.y) * scaleY,
					}));
					if (orig.snappedPoints) s.snappedPoints = orig.snappedPoints.map(p => ({
						x: anchorWorld.x + (p.x - anchorWorld.x) * scaleX,
						y: anchorWorld.y + (p.y - anchorWorld.y) * scaleY,
					}));
					if (s.spline) s.spline.controlPoints = orig.points.map(p => ({
						x: anchorWorld.x + (p.x - anchorWorld.x) * scaleX,
						y: anchorWorld.y + (p.y - anchorWorld.y) * scaleY,
					}));
					s.snapped = orig.snapped !== undefined ? orig.snapped : s.snapped;
					s.explicitForm = orig.explicitForm || s.explicitForm;
				}
				state.selectionDragState.hasMoved = true;
				// Refresh equation strings live so panel stays in sync
				for (const [idx] of state.selectionDragState.origStrokes) {
					const s = state.strokes[idx];
					if (s) generateEquationStrings(s);
				}
				renderEquationPanel();
				redraw();

			} else if (type === 'pan') {
				e.preventDefault();
				state.xOffset = state.panOffsetStart.x + (sp.x - state.panStart.x);
				state.yOffset = state.panOffsetStart.y + (sp.y - state.panStart.y);
				redraw();
			}

		} else {
			// Cursor feedback
			if (state.selectedImageIndex !== null && state.overlayImages[state.selectedImageIndex]) {
				const hi = findImageHandle(state.overlayImages[state.selectedImageIndex], sp.x, sp.y);
				if (hi !== -1) { state.canvas.style.cursor = 'nwse-resize'; return; }
			}
			for (let i = state.overlayImages.length - 1; i >= 0; i--) {
				if (pointInImage(state.overlayImages[i], sp.x, sp.y)) { state.canvas.style.cursor = 'move'; return; }
			}
			const hh = findHitHandle(sp.x, sp.y);
			if (hh !== -1) {
				state.canvas.style.cursor = getHandleCursor(hh);
			} else if (state.selectedIndices.size > 0 && pointInSelectionBox(sp.x, sp.y)) {
				state.canvas.style.cursor = 'move';
			} else if (findStrokeAtScreenPoint(sp.x, sp.y) !== -1) {
				state.canvas.style.cursor = 'pointer';
			} else {
				state.canvas.style.cursor = '';
			}
		}
	}
});

state.canvas.addEventListener('pointerup', (e) => {
	state.activePointers.delete(e.pointerId);
	state.lastPinchDist = 0;
	state.lastPinchMid = null;

	if (state.mode === 'draw' && state.isDrawing) {
		state.isDrawing = false;

		if (state.currentStroke && state.currentStroke.points.length >= 1) {
			const rawPts = state.currentStroke.points;
			const snap = (v) => Math.round(v * 10) / 10;
			rawPts[0] = { x: snap(rawPts[0].x), y: snap(rawPts[0].y) };
			if (rawPts.length >= 2) {
				const li = rawPts.length - 1;
				rawPts[li] = { x: snap(rawPts[li].x), y: snap(rawPts[li].y) };
			}

			if (state.currentStroke._continueFrom) {
				pushHistory();
				const { strokeIdx, rawEnd } = state.currentStroke._continueFrom;
				const target = state.strokes[strokeIdx];
				const newPts = state.currentStroke.points.slice(1);
				if (newPts.length > 0) {
					const STRIP = 2;
					if (rawEnd === 'first') {
						target.points = [...newPts.reverse(), ...target.points.slice(STRIP)];
					} else {
						target.points = [...target.points.slice(0, target.points.length - STRIP), ...newPts];
					}
					target.snapped = false;
					target.snappedPoints = null;
					target.explicitForm = null;
					normalizeStroke(target);
					resampleStroke(target);
					buildCatmullRomSpline(target);
					classifyCurve(target);
					recognizeExplicitForm(target);
					buildSnappedPoints(target);
					generateEquationStrings(target);
				}
			} else {
				pushHistory();
				normalizeStroke(state.currentStroke);
				resampleStroke(state.currentStroke);
				buildCatmullRomSpline(state.currentStroke);
				classifyCurve(state.currentStroke);
				recognizeExplicitForm(state.currentStroke);
				buildSnappedPoints(state.currentStroke);
				generateEquationStrings(state.currentStroke);
				state.strokes.push(state.currentStroke);
			}
			state.continuationTarget = null;
		}

		state.currentStroke = null;
		updateStrokeCount();
		updateHint();
		renderEquationPanel();
		redraw();

	} else if (state.mode === 'cursor') {
		if (state.imageDragState) {
			if (state.imageDragState.hasMoved) pushHistorySnapshot(state.imageDragState.preSnapshot);
			state.imageDragState = null;
			state.canvas.style.cursor = '';
			redraw();
		}

		if (state.selectionDragState) {
			const { type, hasMoved } = state.selectionDragState;

			if ((type === 'move' || type === 'handle') && hasMoved) {
				const { origStrokes } = state.selectionDragState;
				const preSnapshot = JSON.parse(JSON.stringify(state.strokes)).map((s, i) => {
					if (origStrokes.has(i)) {
						const orig = origStrokes.get(i);
						return Object.assign({}, s, {
							points: orig.points.map(p => ({ x: p.x, y: p.y })),
							snappedPoints: orig.snappedPoints ? orig.snappedPoints.map(p => ({ x: p.x, y: p.y })) : null,
							snapped: orig.snapped,
							style: orig.style,
							explicitForm: orig.explicitForm ? JSON.parse(JSON.stringify(orig.explicitForm)) : null,
						});
					}
					return s;
				});
				pushHistorySnapshot({ strokes: preSnapshot, images: state.overlayImages.map(serializeImage) });

				for (const [idx] of origStrokes) {
					const s = state.strokes[idx];
					if (!s) continue;
					s.snapped = false; s.snappedPoints = null; s.explicitForm = null;
					normalizeStroke(s); resampleStroke(s); buildCatmullRomSpline(s);
					classifyCurve(s); recognizeExplicitForm(s); buildSnappedPoints(s);
					generateEquationStrings(s);
				}
				updateStrokeCount();
				renderEquationPanel();
				renderSelectionPanel();

			} else if (type === 'pan') {
				state.canvas.classList.remove('panning');
				state.panStart = null;
				state.panOffsetStart = null;
				rebuildPlottedStrokes();
			}

			state.selectionDragState = null;
			state.canvas.style.cursor = '';
			redraw();
		}
	}

	if (state.isPartialErasing) state.isPartialErasing = false;
});

state.canvas.addEventListener('pointercancel', (e) => {
	state.activePointers.delete(e.pointerId);
	state.lastPinchDist = 0;
	state.lastPinchMid = null;
	state.isDrawing = false;
	state.currentStroke = null;
	state.panStart = null;
	state.panOffsetStart = null;
	state.isPartialErasing = false;
	state.selectionDragState = null;
	state.imageDragState = null;
	state.canvas.classList.remove('panning');
	state.canvas.style.cursor = '';
	redraw();
});

state.canvas.addEventListener('dblclick', (e) => {
	if (state.mode !== 'cursor') return;
	const sp = getScreenPoint(e);
	const hitIdx = findStrokeAtScreenPoint(sp.x, sp.y);
	if (hitIdx === -1) return;

	const stroke = state.strokes[hitIdx];
	state._isDoubleClickPending = true;
	clearTimeout(state._selPanelRevealTimer);
	state._selPanelRevealTimer = null;

	state.selectedIndices.clear();
	state.selectionDragState = null;
	if (state.selectedImageIndex !== null) {
		state.selectedImageIndex = null;
		state.imageDragState = null;
		renderImagePanel();
	}
	renderSelectionPanel();

	let expr = '';
	if (stroke.explicitForm?.raw) {
		expr = stroke.explicitForm.raw;
	} else if (stroke.explicitForm?.eq) {
		expr = eqToTypable(stroke.explicitForm.eq, stroke.explicitForm.type?.endsWith('-x') ? 'yx' : 'xy');
	} else if (stroke.equationStrings?.explicit) {
		expr = eqToTypable(stroke.equationStrings.explicit, 'xy');
	}

	document.querySelectorAll('.eq-card.editing').forEach(c => c.classList.remove('editing'));
	document.querySelectorAll('.eq-card').forEach(c => {
		if (parseInt(c.getAttribute('data-stroke-index'), 10) === hitIdx) c.classList.add('editing');
	});

	if (!state.plotBar.classList.contains('hidden')) {
		state.editingStrokeIndex = hitIdx;
		state.plotInput.value = expr;
		state.plotInput.focus();
		state.plotInput.select();
		startDimAnimation(0.28);
	} else {
		openPlotBar(expr, hitIdx);
	}
	renderEquationPanel();
	redraw();
	setTimeout(() => { state._isDoubleClickPending = false; }, 0);
});

state.canvas.addEventListener('pointerleave', () => {
	if (!state.isDrawing && !state.panStart) state.coordsDisplay.textContent = '';
	state.hoveredKeyPoint = null;
	const tooltip = document.getElementById('key-point-tooltip');
	if (tooltip) tooltip.classList.remove('visible');
});

// ─── Wheel Zoom ───────────────────────────────────────────────────────────────

let _wheelPanRebuildTimer = null;
state.canvas.addEventListener('wheel', (e) => {
	e.preventDefault();
	const sp = getScreenPoint(e);
	const modeScale = e.deltaMode === 2 ? 600 : e.deltaMode === 1 ? 16 : 1;
	if (e.ctrlKey) {
		const factor = Math.min(1.10, Math.max(1 / 1.10, Math.exp(-e.deltaY * modeScale * 0.015)));
		applyZoom(factor, sp.x, sp.y);
	} else {
		cancelPanAnimation();
		state.xOffset -= e.deltaX * modeScale;
		state.yOffset -= e.deltaY * modeScale;
		document.getElementById('key-point-tooltip')?.classList.remove('visible');
		markInteracted();
		redraw();
		clearTimeout(_wheelPanRebuildTimer);
		_wheelPanRebuildTimer = setTimeout(() => { rebuildPlottedStrokes(); redraw(); }, 150);
	}
	});
}

// ─── Keyboard Shortcuts ───────────────────────────────────────────────────────

function initKeyboardListeners() {
	document.addEventListener('keydown', (e) => {
	const inInput = e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA';

	if (!e.ctrlKey && !e.metaKey && !e.altKey) {
		const key = e.key.toLowerCase();
		if (key === 'f') {
			const isOpen = !state.plotBar.classList.contains('hidden');
			if (!inInput || isOpen) {
				e.preventDefault();
				if (isOpen) closePlotBar(); else openPlotBar();
				return;
			}
		}
		if (key === 'p') {
			const isOpen = !state.pointEntryBar.classList.contains('hidden');
			if (!inInput || isOpen) {
				e.preventDefault();
				if (isOpen) commitManualPoints(); else openPointEntryBar();
				return;
			}
		}
	}

	if (inInput) return;

	if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); state.undoBtn.click(); }
	if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); state.redoBtn.click(); }

	if (!e.ctrlKey && !e.metaKey && !e.altKey) {
		switch (e.key.toLowerCase()) {
			case 'd': setMode('draw'); break;
			case 'e': setMode('erase'); break;
			case ' ': e.preventDefault(); setMode('cursor'); break;
			case '=': case '+': applyZoom(ZOOM_STEP, cssW() / 2, cssH() / 2); break;
			case '-': case '_': applyZoom(1 / ZOOM_STEP, cssW() / 2, cssH() / 2); break;
			case '0': state.zoomResetBtn.click(); break;
			case 'backspace':
				if (state.selectedImageIndex !== null && state.overlayImages[state.selectedImageIndex]) {
					e.preventDefault();
					pushHistory();
					state.overlayImages.splice(state.selectedImageIndex, 1);
					state.selectedImageIndex = null;
					state.imageDragState = null;
					renderImagePanel();
					redraw();
				} else if (state.selectedIndices.size > 0) {
					e.preventDefault();
					document.getElementById('sel-delete-btn')?.click();
				}
				break;
		}
	}
	});
}

// ─── Resize Handling ──────────────────────────────────────────────────────────

// ─── Resize Handling ──────────────────────────────────────────────────────────
// (Observer set up inside init() after state.canvas is populated)
window.addEventListener('resize', resizeCanvas);

// ─── Init ─────────────────────────────────────────────────────────────────────

(function init() {
	populateState();

	const params = new URLSearchParams(window.location.search);
	if (params.get('debug') === '1') {
		for (const k of Object.keys(state.numericsFlags)) {
			const v = params.get(k);
			if (v === '1' || v === 'true') state.numericsFlags[k] = true;
			else if (v === '0' || v === 'false') state.numericsFlags[k] = false;
			else if (v !== null && !isNaN(parseFloat(v))) state.numericsFlags[k] = parseFloat(v);
		}
		console.log('[numerics] flags:', state.numericsFlags);
	}

	// Initial canvas sizing
	const dpr = window.devicePixelRatio || 1;
	if (state.canvas && state.ctx) {
		state.canvas.width = Math.floor(state.canvas.parentElement.clientWidth * dpr);
		state.canvas.height = Math.floor(state.canvas.parentElement.clientHeight * dpr);
		state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	}

	// Initial viewport — world range [−10, 10] visible
	state.scale = Math.min(cssW(), cssH()) / 20;
	state.xOffset = cssW() / 2;
	state.yOffset = cssH() / 2;

	if (state.plotBar) state.plotBar.classList.add('hidden');
	if (state.canvasHint) state.canvasHint.classList.add('hidden');

	if (state.canvas) {
		const resizeObserver = new ResizeObserver(() => resizeCanvas());
		resizeObserver.observe(state.canvas.parentElement);
	}

	initCanvasListeners();
	initKeyboardListeners();

	// Wire all UI listeners (buttons, panels, import/export, images, etc.)
	initUI();

	// Must come after initUI() since setActiveColor touches DOM refs
	setActiveColor(state.activeColor);

	if (state.brushSlider) state.brushSlider.value = state.brushWidth;
	const circle = document.getElementById('brush-icon-circle');
	if (circle) circle.setAttribute('r', Math.min(8, Math.max(1.5, state.brushWidth / 2)));

	setMode('draw');
	updateHint();
	updateStrokeCount();
	updateZoomDisplay();
	redraw();

	if (state.paletteDots) {
		state.paletteDots.forEach(dot => {
			if (dot.dataset.color === state.activeColor) dot.classList.add('active');
		});
	}

	updateHistoryButtons();
	console.log('[Draw2Function] ready. Scale:', state.scale.toFixed(2), 'px/unit');
})();