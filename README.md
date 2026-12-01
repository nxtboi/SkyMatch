# SkyMatch — Visual Drone Localization Web App

SkyMatch estimates a drone's geographic position on an interactive Leaflet map from two optical camera views—a downward oblique aerial view and a forward street-level view—without relying on GPS. The app combines TensorFlow.js MobileNet embeddings, Tesseract.js sign-text OCR, inverse-variance multi-branch fusion, and a 2D constant-velocity Kalman filter with outlier jump rejection, then renders the result as a dropped pin with decimal + DMS coordinates, a confidence-colored uncertainty region, and top-5 candidate satellite tile outlines.

> **Disclaimer:** Experimental research tool. Not a certified navigation system. Accuracy depends on imagery age, altitude, lighting, and coverage.

---

## File Structure & Data Flow

### Data Flow (Input Frames to Dropped Map Pin)

```text
  [Downward Oblique Aerial Frame]             [Forward Street-Level Frame]
                 │                                         │
                 │                                         ▼
                 │                         src/pipeline/streetview.ts
                 │                         • Tesseract.js OCR extracts visible
                 │                           sign text ("EXPRESS PARK VIEW",
                 │                           "NIMBUS REALTY")
                 │                         • Matches georeferenced landmarks to
                 │                           narrow the search window
                 │                         • Embeds frame vs Street View panoramas
                 │                                         │
                 ▼                                         │
    src/pipeline/matcher.ts                                │
    • Builds 7×7 XYZ satellite tile grid                   │
      (49 tiles) around search centre                      │
    • Embeds aerial frame + tiles via                      │
      TensorFlow.js MobileNet (embedder.ts)                │
    • Ranks by cosine similarity                           │
    • Softmax-averages top 5 tiles                         │
                 │                                         │
                 └────────────────────┬────────────────────┘
                                      ▼
                         src/pipeline/fusion.ts
                         • Inverse-variance & confidence fusion
                         • 2D constant-velocity Kalman filter with
                           real elapsed time (dt)
                         • Rejects outlier jumps > max(50 m, 4σ + 2·v·dt)
                                      │
                                      ▼
                         src/pipeline/result.ts
                         • Canonical SkyMatchResult:
                           { lat, lon, uncertainty_m, confidence,
                             sources_used, top_tiles, timestamp }
                         • Pass/fail scoring vs reference (≤ 50 m = PASS)
                         • RFC 4180 CSV export
                                      │
                                      ▼
                     src/components/MapView.tsx
                     • Dropped pin (Decimal Degrees + DMS)
                     • Confidence-colored uncertainty circle
                       (>0.7 green, 0.4–0.7 amber, <0.4 red)
                     • Top-5 outlined candidate satellite tiles with scores
                     • Reference pins & meter-labeled error line
```

### Key Source Files

- `server.ts` — Express server mounting Vite middleware in dev and server-side `/api/streetview`, `/api/satellite-static`, and `/api/config` proxy routes (reads `GOOGLE_MAPS_API_KEY` strictly from server environment variables).
- `src/pipeline/embedder.ts` — Pretrained TensorFlow.js MobileNet v2 image embedder with automatic deterministic local 2-layer Conv2D fallback.
- `src/pipeline/matcher.ts` — Step 1: 7×7 satellite tile grid builder, tile fetcher, cosine similarity ranking, and top-5 softmax-weighted localization.
- `src/pipeline/streetview.ts` — Step 2: Tesseract.js OCR sign reader, fuzzy landmark narrowing, and Street View panorama embedding matcher.
- `src/pipeline/fusion.ts` — Step 3: Multi-branch precision fusion and 2D constant-velocity Kalman filter (`ConstantVelocityKalman2D`) with jump gate `max(50, 4*sigma + 2*v*dt)`.
- `src/pipeline/result.ts` — Step 4: Canonical `SkyMatchResult` builder, `<= 50 m` pass/fail scorer, and CSV exporter.
- `src/pipeline/testFixture.ts` — Express Park View / Nimbus Realty test fixture metadata, reference coordinates, and imagery paths.
- `src/pipeline/pipeline.test.ts` — Unit tests for geo/DMS math, 7×7 coarse matching, OCR landmark matching, Kalman fusion + jump rejection, pass/fail scoring, and CSV export.
- `src/hooks/useSkyMatchPipeline.ts` — React state orchestrator for Test Mode and pipeline runs (session memory only; no `localStorage`, `sessionStorage`, or `IndexedDB`).
- `src/hooks/useMapState.ts` — React state for map layers, basemap selection, follow/re-center, start point, and flight history.
- `src/components/MapView.tsx` — Interactive Leaflet map with dropped pin (DD + DMS), confidence uncertainty circle, top-5 candidate tile outlines, reference pins, error line, legend, scale bar, and cursor readout.
- `src/components/TestModePanel.tsx` — Test fixture switcher, custom image upload / live camera snapshot, provider controls, PASS/FAIL score readout, and CSV export.

---

## Setup Steps

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Optional environment variables** (copy `.env.example` to `.env` if you want live Google Static Maps / Street View API proxies):
   ```bash
   cp .env.example .env
   ```
   - `GOOGLE_MAPS_API_KEY` — Optional server-side API key used exclusively by `/api/streetview` and `/api/satellite-static`. Never hardcoded in frontend code or stored in browser storage.
   - `SATELLITE_TILE_URL` — Optional custom XYZ tile URL template (`{z}/{x}/{y}`). By default, SkyMatch uses public Esri World Imagery XYZ tiles for satellite matching and OpenStreetMap for the default basemap.
3. **Run the development server** (port `3000`):
   ```bash
   npm run dev
   ```
4. **Build for production**:
   ```bash
   npm run build
   npm start
   ```

---

## Running Test Mode

1. Open the app in your browser — **Test Mode** loads automatically with the bundled Express Park View fixture:
   - **Downward aerial reference**: `28.43221131, 77.50436162` (oblique ~35° residential aerial view with turquoise swimming pool, rooftop solar panels, rooftop markings, and curved service roads).
   - **Forward street-level reference**: `28.43148779, 77.50395282` (switchable between the `"EXPRESS PARK VIEW"` gate sign and `"NIMBUS REALTY"` roadside board, or upload custom photos / snap live camera frames).
2. Click **Run Pipeline** in the top bar (or sidebar) to execute all four pipeline stages:
   - Inspect the dropped pin on the map (showing both decimal degrees and DMS, e.g. `28°25'53.35"N 77°30'14.21"E`).
   - Inspect the translucent uncertainty circle colored by confidence (`> 0.70` green, `0.40–0.70` amber, `< 0.40` red) and the 5 outlined satellite candidate tiles labeled with similarity scores.
   - Review the error line connecting the estimated pin to the active reference pin and check the **PASS (≤ 50 m)** / **FAIL (> 50 m)** score.
3. Click **Export CSV** in the Test Mode panel to download all scored session runs (`timestamp,estimate,reference,error_m,confidence,sources_used`).
4. Toggle **Test OCR no-text fallback** or switch providers to Google Static / Street View without a configured key to verify non-crashing error messages that identify the failing source.

---

## Running Unit Tests & Checks

```bash
npm test          # Runs geo math, camera input, CNN matcher, fusion/Kalman, and pass/fail scoring tests
npm run lint      # TypeScript type-check (tsc --noEmit)
npm run build     # Production Vite bundle
```

---

## Limitations

- **Experimental research tool**: Not a certified navigation or safety-of-life aviation system.
- **Imagery age & seasonal drift**: Satellite tiles and Street View panoramas may lag behind recent construction, tree foliage changes, parked vehicles, or repainted signage.
- **Altitude & oblique perspective**: Extreme camera tilt (> 45°), low altitude (< 100 m), or high altitude (> 1 km) alters apparent scale relative to nadir satellite tiles.
- **Lighting & weather**: Night flights, glare, motion blur, fog, or heavy shadows degrade both MobileNet visual embeddings and Tesseract.js OCR accuracy.
- **Coverage & API rate limits**: Rural or restricted areas may lack Street View panoramas or high-zoom satellite tiles; third-party tile/static APIs may enforce CORS or rate limits.
- **No persistent client storage**: All session state, run history, and settings stay strictly in React memory (`localStorage`, `sessionStorage`, and `IndexedDB` are not used).
