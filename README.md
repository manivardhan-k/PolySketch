# PolySketch

**[Live demo → manivardhan-k.github.io/PolySketch](https://manivardhan-k.github.io/PolySketch/)**

Draw a curve to see its equation, or type an equation to plot it. PolySketch fits freehand strokes in your browser. Drawing, fitting and plotting run without an API key. Only optional image tracing calls Gemini.

**Try a tilted ellipse.** Draw a long oval at about 45° and close the loop. The canvas marks its center, extreme points and axis intercepts. Double-click the equation to edit it, or use the snap button to compare the fitted curve with your original stroke.

---

## Features

| | |
|---|---|
| **Freehand recognition** | Draw lines, parabolas, circles, axis-aligned **and rotated** ellipses, cubics — equations appear in real time |
| **Equation plotting** | Type any expression (`sin(x) + x^2/3`, `x^2 + y^2 = 25`, `y = log(x)`) and plot it on the canvas |
| **Implicit curves** | Marching-squares isoline tracer handles arbitrary `f(x, y) = g(x, y)` |
| **Key points** | Roots, vertex, intercepts, and extrema rendered as labelled dots — refit every frame so they track edits and resizes in real time |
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

The six browser modules have the following main dependencies. Arrows point to the imported modules.

```
state.js, numerics.js  ←  math.js  ←  renderer.js  ←  ui.js  ←  app.js
```

| Module | Responsibility |
|---|---|
| `state.js` | Single shared mutable object — every module imports the same reference |
| `numerics.js` | Pure linear-algebra primitives (QR, Chebyshev, ridge, companion-matrix roots, Fitzgibbon ellipse fit, BIC). `Float64Array` I/O, no DOM, no state — unit-tested in isolation |
| `math.js` | Recognition pipeline: fitting, classification, spline building, snapping, key-point computation |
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

### 2. Run the math tests

```bash
npm install
npm test
```

The Vitest suite runs locally without credentials. You can skip this step to use the static site.

### 3. Serve locally

Serve the ES modules over HTTP with either command below.

```bash
# Python
python3 -m http.server 8080

# Node
npx serve . -l 8080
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

**2. Resample by arc length.** Evenly spaced samples reduce the extra weight given to sections drawn slowly. CSV and manual inputs keep their original points for fitting.

**3. Build a spline.** A centripetal Catmull–Rom spline connects the knots. Each segment stores cubic coefficients for x and y.

**4. Classify the stroke.** Endpoints close together suggest a closed loop. Changes in horizontal direction help distinguish functions from parametric paths.

**5. Fit a curve.** Try lines, then circles and ellipses for closed strokes. Polynomial fitting goes up to degree 3 for freehand strokes and degree 8 for manual or CSV points. A small fitting error favors a simple equation. A stroke can still be displayed as a spline when no equation fits well.

**6. Snap and mark key points.** The fitted curve is sampled over 200 intervals. For tilted ellipses the app finds horizontal and vertical extrema from the rotated curve and solves a quadratic for each axis. It recalculates visible points as the user moves or resizes the curve.

### Numerics

The default fitting and intercept algorithms run in [numerics.js](numerics.js) without DOM access.

- **Householder QR** solves least squares directly. Forming the normal equations would square the condition number of the design matrix, amplifying roundoff for some polynomials.
- **Direct ellipse fitting** uses the Fitzgibbon constraint on the quadratic terms to recover the center, rotation and two radii. The fit is checked against the stroke. The older axis-aligned estimate remains available as a fallback.
- **Polynomial intercepts** come from the eigenvalues of the companion matrix. A shifted QR iteration handles real and complex pairs. The canvas marks real roots inside the stroke’s domain, including tangencies that a sign-change search can miss.

Two experiments are off by default. `?debug=1&useBIC=1` compares polynomial degrees using the Bayesian information criterion with a Chebyshev basis on [−1, 1]. Separately, `?debug=1&useRidge=1&ridgeLambda=0.0001` applies a ridge penalty to the least-squares coefficients.

### Reproducible checks

- [Ellipse tests](tests/smoke.test.js) use a synthetic ellipse with radii 5 and 2 at 36 angles, from 0° through 175° in 5° steps. The tests check angle and radii on clean points and repeat with seeded noise. These fixtures cover one shape, so they cannot estimate accuracy on real handwriting.
- [Root tests](tests/numerics.test.js) cover symmetric polynomials and check residuals on 1,200 seeded polynomials of degrees 3 through 8.
- [Recognition tests](tests/recognition.test.js) cover snapping, tilted ellipse extrema, boundary and tangent intercepts, and quartic intercepts.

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
