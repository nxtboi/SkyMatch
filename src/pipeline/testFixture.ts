import type { ReferencePin } from '../types/skymatch';
import type { SignLandmark, StreetViewPanoramaSample } from './streetview';

export const FIXTURE_DOWNWARD_IMAGE =
  '/src/assets/images/fixture_downward_aerial_1795944789854.jpg';
export const FIXTURE_FORWARD_GATE_IMAGE =
  '/src/assets/images/fixture_forward_gate_1795944790857.jpg';
export const FIXTURE_FORWARD_BOARD_IMAGE =
  '/src/assets/images/fixture_forward_board_1795944792671.jpg';

/**
 * Official SkyMatch test fixture reference positions (Express Park View, Greater Noida):
 * - Downward aerial centre: 28.43221131, 77.50436162
 * - Forward street-level camera: 28.43148779, 77.50395282
 */
export const TEST_FIXTURE_REFERENCES: {
  downward: ReferencePin;
  forward: ReferencePin;
} = {
  downward: {
    id: 'ref-downward-aerial',
    label: 'Downward Aerial Reference',
    lat: 28.43221131,
    lon: 77.50436162,
    kind: 'downward',
    description:
      'Oblique aerial centre (~35° tilt, 200–900 m): turquoise swimming pool, rooftop solar panels, rooftop markings, curved service roads.',
  },
  forward: {
    id: 'ref-forward-street',
    label: 'Forward Camera Reference',
    lat: 28.43148779,
    lon: 77.50395282,
    kind: 'forward',
    description:
      'Street-level entrance & boulevard views containing "EXPRESS PARK VIEW" gate sign and "NIMBUS REALTY" board.',
  },
};

export interface ForwardFixtureOption {
  id: 'express-gate' | 'nimbus-board';
  label: string;
  signText: string;
  imageUrl: string;
  referenceLat: number;
  referenceLon: number;
}

export const FORWARD_FIXTURE_OPTIONS: ForwardFixtureOption[] = [
  {
    id: 'express-gate',
    label: 'Gate Sign ("EXPRESS PARK VIEW")',
    signText: 'EXPRESS PARK VIEW',
    imageUrl: FIXTURE_FORWARD_GATE_IMAGE,
    referenceLat: TEST_FIXTURE_REFERENCES.forward.lat,
    referenceLon: TEST_FIXTURE_REFERENCES.forward.lon,
  },
  {
    id: 'nimbus-board',
    label: 'Roadside Board ("NIMBUS REALTY")',
    signText: 'NIMBUS REALTY',
    imageUrl: FIXTURE_FORWARD_BOARD_IMAGE,
    referenceLat: 28.43159,
    referenceLon: 77.50408,
  },
];

/**
 * Indexed georeferenced landmarks for OCR text-to-location narrowing around the search centre.
 */
export const FIXTURE_SIGN_LANDMARKS: SignLandmark[] = [
  {
    id: 'lm-express-park-view',
    name: 'Express Park View Main Gate',
    keywords: ['EXPRESS PARK VIEW', 'EXPRESS PARK', 'PARK VIEW'],
    lat: TEST_FIXTURE_REFERENCES.forward.lat,
    lon: TEST_FIXTURE_REFERENCES.forward.lon,
    headingDeg: 28,
    radiusM: 65,
  },
  {
    id: 'lm-nimbus-realty',
    name: 'Nimbus Realty Boulevard Sign',
    keywords: ['NIMBUS REALTY', 'NIMBUS', 'REALTY'],
    lat: 28.43161,
    lon: 77.50409,
    headingDeg: 42,
    radiusM: 70,
  },
];

/**
 * Sampled Street View panoramas around Express Park View for Test Mode matching
 * when no server-side Google Street View Static API key is configured.
 */
export const FIXTURE_STREETVIEW_PANORAMAS: StreetViewPanoramaSample[] = [
  {
    id: 'sv-epv-gate',
    lat: TEST_FIXTURE_REFERENCES.forward.lat,
    lon: TEST_FIXTURE_REFERENCES.forward.lon,
    headingDeg: 28,
    fovDeg: 62,
    imageUrl: FIXTURE_FORWARD_GATE_IMAGE,
    captureLabel: 'Express Park View Main Gate',
  },
  {
    id: 'sv-nimbus-blvd',
    lat: 28.43161,
    lon: 77.50409,
    headingDeg: 45,
    fovDeg: 62,
    imageUrl: FIXTURE_FORWARD_BOARD_IMAGE,
    captureLabel: 'Nimbus Realty Service Avenue',
  },
  {
    id: 'sv-north-curve',
    lat: 28.43265,
    lon: 77.50468,
    headingDeg: 205,
    fovDeg: 58,
    imageUrl: '/src/assets/images/streetview_match_north_1795857893550.jpg',
    captureLabel: 'North Residential Service Curve',
  },
  {
    id: 'sv-east-drive',
    lat: 28.43202,
    lon: 77.50515,
    headingDeg: 278,
    fovDeg: 58,
    imageUrl: '/src/assets/images/streetview_match_east_1795857898257.jpg',
    captureLabel: 'East Perimeter Access Drive',
  },
  {
    id: 'sv-south-park',
    lat: 28.43105,
    lon: 77.50345,
    headingDeg: 14,
    fovDeg: 58,
    imageUrl: '/src/assets/images/streetview_match_south_1795877935190.jpg',
    captureLabel: 'South Sector Avenue',
  },
];
