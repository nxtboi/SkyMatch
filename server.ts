import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GeminiMatchHttpError,
  runGeminiImageSearchAndMapMatch,
  type GeminiMatchMapRequest,
} from './server/geminiMapMatcher';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  if (!process.env.TINY_FISH_API_KEY?.trim()) {
    process.env.TINY_FISH_API_KEY = 'sk-tinyfish-DT0X_iJjinFKp8U3CGZmZnwjVxpCvx6L';
  }

  app.get('/api/config', (_req, res) => {
    res.json({
      hasGoogleMapsKey: Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim()),
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      hasTinyFishKey: Boolean(process.env.TINY_FISH_API_KEY?.trim()),
      satelliteTileTemplate: process.env.SATELLITE_TILE_URL?.trim() || null,
    });
  });

  // Server-side Gemini image search (Google Search grounding) + Earth tile visual matching
  app.post('/api/gemini/match-map', async (req, res) => {
    try {
      const payload = (req.body ?? {}) as GeminiMatchMapRequest;
      const result = await runGeminiImageSearchAndMapMatch(payload);
      res.json(result);
    } catch (err) {
      if (err instanceof GeminiMatchHttpError) {
        res.status(err.status).json({
          code: err.code,
          error: err.message,
        });
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Unexpected error during Gemini visual map match.';
      res.status(500).json({
        code: 'INTERNAL_ERROR',
        error: message,
      });
    }
  });

  // Server-side proxy for Google Street View Static API (keeps API key strictly server-side)
  app.get('/api/streetview', async (req, res) => {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
    if (!apiKey) {
      res.status(503).json({
        source: 'streetview_api',
        code: 'MISSING_API_KEY',
        error:
          'Google Street View Static API key is not configured on the server (set GOOGLE_MAPS_API_KEY in environment).',
      });
      return;
    }

    const lat = parseFiniteNumber(req.query.lat);
    const lon = parseFiniteNumber(req.query.lon);
    const heading = parseFiniteNumber(req.query.heading) ?? 0;
    const fov = Math.max(20, Math.min(120, parseFiniteNumber(req.query.fov) ?? 90));

    if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      res.status(400).json({
        source: 'streetview_api',
        code: 'INVALID_PARAMS',
        error: 'Valid lat and lon query parameters are required.',
      });
      return;
    }

    const upstream = new URL('https://maps.googleapis.com/maps/api/streetview');
    upstream.searchParams.set('size', '400x300');
    upstream.searchParams.set('location', `${lat.toFixed(6)},${lon.toFixed(6)}`);
    upstream.searchParams.set('heading', String(((heading % 360) + 360) % 360));
    upstream.searchParams.set('fov', String(fov));
    upstream.searchParams.set('return_error_code', 'true');
    upstream.searchParams.set('key', apiKey);

    try {
      const response = await fetch(upstream.toString());
      if (!response.ok) {
        res.status(response.status).json({
          source: 'streetview_api',
          code: 'UPSTREAM_ERROR',
          error: `Google Street View Static API returned HTTP ${response.status}.`,
        });
        return;
      }
      const contentType = response.headers.get('content-type') || 'image/jpeg';
      const arrayBuf = await response.arrayBuffer();
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(Buffer.from(arrayBuf));
    } catch {
      res.status(502).json({
        source: 'streetview_api',
        code: 'NETWORK_ERROR',
        error: 'Unable to reach Google Street View Static API.',
      });
    }
  });

  // Server-side proxy for Google Maps Static API satellite imagery
  app.get('/api/satellite-static', async (req, res) => {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
    if (!apiKey) {
      res.status(503).json({
        source: 'google_static_maps',
        code: 'MISSING_API_KEY',
        error:
          'Google Maps Static API key is not configured on the server (set GOOGLE_MAPS_API_KEY in environment).',
      });
      return;
    }

    const lat = parseFiniteNumber(req.query.lat);
    const lon = parseFiniteNumber(req.query.lon);
    const zoom = Math.max(12, Math.min(20, Math.round(parseFiniteNumber(req.query.zoom) ?? 18)));

    if (lat === null || lon === null || lat < -85 || lat > 85 || lon < -180 || lon > 180) {
      res.status(400).json({
        source: 'google_static_maps',
        code: 'INVALID_PARAMS',
        error: 'Valid lat and lon query parameters are required.',
      });
      return;
    }

    const upstream = new URL('https://maps.googleapis.com/maps/api/staticmap');
    upstream.searchParams.set('center', `${lat.toFixed(6)},${lon.toFixed(6)}`);
    upstream.searchParams.set('zoom', String(zoom));
    upstream.searchParams.set('size', '256x256');
    upstream.searchParams.set('maptype', 'satellite');
    upstream.searchParams.set('key', apiKey);

    try {
      const response = await fetch(upstream.toString());
      if (!response.ok) {
        res.status(response.status).json({
          source: 'google_static_maps',
          code: 'UPSTREAM_ERROR',
          error: `Google Maps Static API returned HTTP ${response.status}.`,
        });
        return;
      }
      const contentType = response.headers.get('content-type') || 'image/png';
      const arrayBuf = await response.arrayBuffer();
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(Buffer.from(arrayBuf));
    } catch {
      res.status(502).json({
        source: 'google_static_maps',
        code: 'NETWORK_ERROR',
        error: 'Unable to reach Google Maps Static API.',
      });
    }
  });

  // Server-side location search (Google Geocoding API if key available, or Nominatim fallback)
  app.get('/api/search/location', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!query) {
      res.status(400).json({ error: 'Search query q is required.' });
      return;
    }

    const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
    if (apiKey) {
      try {
        const upstream = new URL('https://maps.googleapis.com/maps/api/geocode/json');
        upstream.searchParams.set('address', query);
        upstream.searchParams.set('key', apiKey);
        const resp = await fetch(upstream.toString());
        const data = (await resp.json()) as {
          status: string;
          results?: Array<{
            formatted_address: string;
            geometry: { location: { lat: number; lng: number } };
          }>;
        };

        if (data.status === 'OK' && data.results && data.results.length > 0) {
          const r = data.results[0];
          res.json({
            source: 'google_geocoding',
            name: r.formatted_address,
            lat: r.geometry.location.lat,
            lon: r.geometry.location.lng,
          });
          return;
        }
      } catch {
        // Fallback to nominatim if google geocoding fails
      }
    }

    try {
      const nominatimUrl = new URL('https://nominatim.openstreetmap.org/search');
      nominatimUrl.searchParams.set('format', 'json');
      nominatimUrl.searchParams.set('q', query);
      nominatimUrl.searchParams.set('limit', '1');

      const resp = await fetch(nominatimUrl.toString(), {
        headers: { 'User-Agent': 'SkyMatch-OSINT-App/1.0' },
      });
      const results = (await resp.json()) as Array<{
        display_name: string;
        lat: string;
        lon: string;
      }>;

      if (Array.isArray(results) && results.length > 0) {
        const r = results[0];
        res.json({
          source: 'search_geocoding',
          name: r.display_name,
          lat: parseFloat(r.lat),
          lon: parseFloat(r.lon),
        });
        return;
      }

      res.status(404).json({ error: 'Location not found.' });
    } catch {
      res.status(502).json({ error: 'Location search request failed.' });
    }
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SkyMatch server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
