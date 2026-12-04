# SkyMatch — Visual Drone & Image Localization Web App

SkyMatch estimates exact geographic coordinates on an interactive Leaflet map from aerial or street-level photos using **Tiny Fish API** agentic browser mapping/web scraping, **ChatGPT (GPT-4o)** vision matching, and real-world satellite tile correlation.

> **Disclaimer:** Experimental research tool. Not a certified navigation system. Accuracy depends on imagery age, altitude, lighting, and coverage.

---

## Key Features

- **Tiny Fish API Agentic Mapping**: Automatically runs automated browser navigation and web scraping on map services (Google Maps / OpenStreetMap) around the search center to locate the exact real-time coordinates of uploaded images.
- **ChatGPT Vision Integration**: Leverages OpenAI GPT-4o vision to inspect image content, extract signage, landmarks, and spatial clues, and match them against Earth satellite map tiles.
- **High-Precision Pin Placement**: Automatically centers the Leaflet map and drops an interactive glowing pin with exact decimal degrees and DMS coordinates at zoom level 19.
- **Reverse Geocoding**: Automatically looks up real-world addresses and place names via OSM Nominatim and Esri World Geocoder.
- **Zero Client-Side Secrets**: All third-party API calls (Tiny Fish, OpenAI, Google Maps, satellite tiles) are securely proxied via server-side Express routes.

---

## Setup & Configuration

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure environment variables** (copy `.env.example` to `.env`):
   ```bash
   cp .env.example .env
   ```
   - `TINY_FISH_API_KEY` — Tiny Fish API key (`sk-tinyfish-...`) used for agentic web scraping and map matching.
   - `OPENAI_API_KEY` — OpenAI API key (`sk-proj-...`) for vision analysis.
   - `GOOGLE_MAPS_API_KEY` — Optional server-side key for Google Maps Static API / Street View.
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

## Running Unit Tests & Checks

```bash
npm test          # Runs geo math, camera input, and matching tests
npm run lint      # TypeScript type-check (tsc --noEmit)
npm run build     # Production Vite bundle
```

