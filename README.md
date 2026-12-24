# PolySketch

**[Live demo → manivardhan-k.github.io/PolySketch](https://manivardhan-k.github.io/PolySketch/)**

Draw a curve freehand — get its equation. Type an equation — watch it appear. PolySketch runs entirely in the browser: no server, no build step, no dependencies to install beyond a single `npm install` for the dev server.

It started as a curiosity project to see how far pure least-squares fitting could go in the browser. It ended up with full conic recognition, polynomial regression up to degree 8, Gemini-powered image tracing, and a physically-based liquid glass UI.

---

## Features

| | |
|---|---|
| **Freehand recognition** | Draw lines, parabolas, circles, ellipses, cubics, and higher-degree polynomials — equations appear in real time |
| **Equation plotting** | Type any expression (`sin(x) + x^2/3`, `x^2 + y^2 = 25`, `y = log(x)`) and plot it on the canvas |
| **Implicit curves** | Marching-squares isoline tracer handles arbitrary `f(x, y) = g(x, y)` |
| **Key points** | Roots, vertex, intercepts, and extrema rendered as labelled dots on the canvas |
| **Image tracing** | Import a photo → click Trace → Gemini 3.5 Flash-Lite extracts curves as equations |
| **Manual point entry** | Type or click coordinates to define a curve from exact points |
| **CSV import / export** | Round-trip strokes as CSV; Catmull-Rom spline interpolation preserves exact knots |
| **Canvas export** | Save the full canvas (strokes + images) as JSON and reload it later |
| **Infinite canvas** | Pan, zoom, and pinch-to-zoom; plotted curves rebuild on every viewport change |
| **Liquid glass UI** | Physically-based refractive glass effect on toolbar and panels (Chromium only; blur fallback elsewhere) |

---

## Tech Stack

| Layer | Technology |
|---|---|
| Language | Vanilla ES2022 (no framework, no transpiler) |
| Module system | Native ES modules — `<script type="module">` |
| Math parsing | [mathjs 13](https://mathjs.org/) via `esm.sh` CDN |
| AI tracing | [Google Gemini API](https://ai.google.dev/) — `gemini-3.5-flash-lite` via `@google/genai` |
| Rendering | HTML5 Canvas 2D API |
| Glass effect | SVG `<feDisplacementMap>` + `backdrop-filter: url(#…)` (Chromium-only) |
| Build tooling | None — served as static files |
| Dev server | Any static file server (Python `http.server`, `npx serve`, etc.) |

---

## Architecture

Four plain ES modules with a strict one-way dependency chain:

```
state.js  ←  math.js  ←  renderer.js  ←  ui.js  ←  app.js
```

| Module | Responsibility |
|---|---|
| `state.js` | Single shared mutable object — every module imports the same reference |
| `math.js` | Pure computation: fitting, classification, spline building. No DOM, no side effects |
| `renderer.js` | Everything that touches `<canvas>`. Reads state, never writes it |
| `ui.js` | Panels, mode switching, history, plot bar, image import, Gemini tracing |
| `app.js` | Entry point — wires up DOM refs, pointer events, keyboard shortcuts |

---

## Setup

### 1. Clone

```bash
git clone https://github.com/manivardhan-k/PolySketch.git
cd PolySketch
```

### 2. Install dependencies

```bash
npm install
```

### 3. Serve locally

The app uses ES modules and must be served over HTTP, not opened as a local file.

```bash
# Python
python3 -m http.server 8080

# Node
npx serve .
```

Open `http://localhost:8080` in Chrome.

> Chrome is required for the liquid glass UI. Drawing, recognition, and plotting work in all modern browsers.

### 4. Gemini API key (optional — image tracing only)

1. Create a dedicated key in [Google AI Studio](https://aistudio.google.com/api-keys). To stay on the free tier, verify the project shows **Free tier** and leave billing disabled.
2. Open **Settings**, paste your own key and select **Save**. The key stays in this tab’s `sessionStorage`. Never add a key to the source files.

Drawing and plotting work without a key. Only **Trace curves** sends the selected image to Google. Each click makes one request with interaction storage disabled and no automatic retries.

---

## How It Works

### Stroke recognition pipeline

When you lift the pen, `math.js` runs this pipeline:

**1. Normalize** — remove near-duplicate points (< 0.1 world units apart).

**2. Arc-length resample** — place evenly-spaced samples along the true arc length so the math sees shape, not drawing speed.

**3. Catmull-Rom spline** — fit a centripetal Catmull-Rom spline through resampled knots. Each segment is stored as four cubic polynomial coefficients (`ax`, `ay`) for fast evaluation.

**4. Classify** — decide the curve family:
- `closed` — start and end within 4% of bounding box diagonal
- `function` — x is monotone (≤ 1 direction change) → `y = f(x)` orientation
- `parametric` — multiple x-direction reversals → parametric form

**5. Recognise explicit form** — in order: horizontal line → vertical line → line → circle/ellipse → polynomial (degree 1–3 for drawn strokes, up to 8 for exact inputs). Each candidate is accepted only when the RMSE falls below an adaptive threshold.

**6. Key points** — roots, vertex, intercepts, and local extrema computed analytically from the fitted coefficients.

**7. Snap** — `snappedPoints` regenerated from the exact mathematical curve (200 samples), replacing the raw stroke for rendering.

### Least-squares solver

The app builds a Vandermonde design matrix and solves the normal equations `AᵀA · c = Aᵀb` using Gaussian elimination with partial pivoting for numerical stability.

### Equation plotting

`parseExpressionInput` classifies input as explicit `y = f(x)`, explicit `x = f(y)`, or implicit `f(x,y) = g(x,y)`, then compiles it with mathjs.

- **Explicit** — adaptive subdivision sampling across the visible viewport, recursing where curvature exceeds a threshold.
- **Implicit** — marching-squares isoline tracer on a ~300×300 grid, with 4-iteration bisection refinement per crossing and singularity masking near poles.

Plotted strokes rebuild on every zoom or pan event.

### Image tracing (Gemini)

1. Import any PNG or JPEG.
2. Click **Trace** — the image is encoded as base64 and sent to `gemini-3.5-flash-lite` with a structured prompt requesting a JSON array of curves.
3. Gemini returns `{"kind":"explicit","equation":"y = …"}` or `{"kind":"implicit","cx":…,"ry":…}` objects.
4. Each is parsed and plotted via the standard pipeline.

### Liquid glass UI

A 512×512 displacement map is generated at startup by simulating a squircle lens:
- For each pixel, evaluate the squircle SDF to find distance from the lens edge.
- Compute the surface normal from the SDF gradient.
- Calculate refraction displacement using a smoothstep falloff.
- Encode into R/G channels (128 = no displacement).

The map drives an SVG `<feDisplacementMap>` applied via `backdrop-filter: url(#glass-distortion)`, distorting only the content behind each panel. The displacement `scale` animates from 55 → 75 on hover.

> `backdrop-filter` with SVG filter references is Chromium-only. Safari and Firefox receive a standard `backdrop-filter: blur()` fallback.

---

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `D` | Draw mode |
| `E` | Erase mode |
| `V` | Select / cursor mode |
| `F` | Toggle plot bar |
| `P` | Toggle point entry |
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` | Redo |
| `Ctrl+A` | Select all |
| `Delete` / `Backspace` | Delete selected |
| `Space` + drag | Pan |
| Scroll | Zoom |
| `+` / `-` | Zoom in / out |
| `0` | Reset zoom |
| `Escape` | Deselect / close panel |

---

## Browser Support

| Browser | Drawing + equations | Liquid glass UI |
|---|---|---|
| Chrome / Edge | Full | Full |
| Safari | Full | Blur fallback |
| Firefox | Full | Blur fallback |

---

## Credits

- **[mathjs](https://mathjs.org/)** — expression parsing and evaluation (MIT)
- **[Google Gemini API](https://ai.google.dev/)** — image-to-equation tracing via `gemini-3.5-flash-lite`
- **Liquid glass displacement map** — squircle lens refraction math adapted from [kube.io — Liquid Glass in CSS/SVG](https://kube.io/blog/liquid-glass-css-svg) and [rdev/liquid-glass-react](https://github.com/rdev/liquid-glass-react)
- **Glass UI layer architecture** — backdrop-filter layering pattern from [Snipzy liquid glass sidebar](https://snipzy.dev/snippets/liquid-glass-sidebar.html)

---

## License

MIT — see [LICENSE](LICENSE).
