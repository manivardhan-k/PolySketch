/**
 * state.js — single shared mutable state object
 *
 * Every module imports this and reads/writes the same object.
 * Because ES modules are singletons, all imports share the exact same reference.
 *
 * DOM refs are populated by app.js after DOMContentLoaded and stored here
 * so renderer.js and ui.js can access them without querying the DOM themselves.
 */

export const state = {
    // ── Stroke state ──────────────────────────────────────────────────────────
    strokes: [],
    currentStroke: null,
    isDrawing: false,
    activeColor: '#515f74',
    brushWidth: 3,
    activeStrokeStyle: 'solid', // 'solid' | 'double' | 'dashed' | 'dotted'

    // ── Viewport ──────────────────────────────────────────────────────────────
    scale: 1,
    xOffset: 0,
    yOffset: 0,

    // ── Mode ──────────────────────────────────────────────────────────────────
    mode: 'draw',   // 'draw' | 'erase' | 'cursor'
    eraseMode: 'full',   // 'full' | 'partial'

    hasInteracted: false,

    panStart: null,
    panOffsetStart: null,

    // ── Pinch / hover ─────────────────────────────────────────────────────────
    activePointers: null,   // Map — set in app.js init
    lastPinchDist: 0,
    lastPinchMid: null,
    hoveredSegment: null,
    hoveredStrokeIndex: null,
    continuationTarget: null,
    editingStrokeIndex: null,
    isPartialErasing: false,
    _panAnimHandle: null,

    // ── Dim animation ─────────────────────────────────────────────────────────
    dimOpacity: 1.0,
    dimOpacityTarget: 1.0,
    dimAnimHandle: null,
    DIM_DURATION_MS: 180,
    _dimAnimStart: null,
    _dimAnimFrom: 1.0,

    // ── History ───────────────────────────────────────────────────────────────
    undoStack: [],
    redoStack: [],
    MAX_HISTORY: 50,

    // ── Selection ─────────────────────────────────────────────────────────────
    selectedIndices: null,   // Set — set in app.js init
    selectionDragState: null,
    _selPanelRevealTimer: null,
    _plotBarCloseTimer: null,
    _isDoubleClickPending: false,
    hoveredKeyPoint: null,

    // ── Image overlay ─────────────────────────────────────────────────────────
    overlayImages: [],
    selectedImageIndex: null,
    imageDragState: null,
    _imgIdCounter: 0,

    // ── Color picker transient ────────────────────────────────────────────────
    isPickingColor: false,
    activeDotForColorPicker: null,

    // ── DOM references (populated by app.js before any module uses them) ──────
    canvas: null,
    ctx: null,
    colorPicker: null,
    colorSwatch: null,
    paletteDots: null,
    brushSlider: null,
    undoBtn: null,
    redoBtn: null,
    clearBtn: null,
    strokeCount: null,
    coordsDisplay: null,
    segmentDisplay: null,
    zoomDisplay: null,
    canvasHint: null,

    leftPaneContainer: null,
    equationList: null,
    leftPane: null,
    paneResizer: null,
    toggleBtn: null,

    modeDrawBtn: null,
    modeEraseBtn: null,
    modeCursorBtn: null,
    zoomInBtn: null,
    zoomOutBtn: null,
    zoomResetBtn: null,
    eraseSubmodeEl: null,
    eraseFullBtn: null,
    erasePartialBtn: null,

    csvUploadBtn: null,
    csvFileInput: null,

    plotBar: null,
    plotInput: null,
    plotBtn: null,
    plotCloseBtn: null,

    palette: null,
    brushControl: null,
    colorBtn: null,
    brushBtn: null,

    // ── Manual point entry ──
    manualPoints: [],
    isEnteringPoints: false,
    pointEntryBar: null,
    pointInput: null,
    pointAddBtn: null,
    pointDoneBtn: null,

    // ── Numerics feature flags (debug-toggleable) ─────────────────────────────
    numericsFlags: {
        useQR: true,            // QR vs normal-equations Gaussian elimination
        useRidge: false,        // Tikhonov damping for noisy fits (opt-in)
        useBIC: false,          // BIC degree selection (uses Chebyshev basis internally)
        useFitzgibbon: true,    // Direct ellipse fit vs bbox heuristic
        useCompanionRoots: true, // Companion-matrix vs bisection root finder
        ridgeLambda: 1e-4,      // Damping strength when useRidge=true
    },
};

/** Convenience: generate a unique image id */
export function newImgId() {
    return `img_${++state._imgIdCounter}`;
}