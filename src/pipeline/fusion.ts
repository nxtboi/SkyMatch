import type { EstimateSource, LatLon } from '../types/skymatch';
import {
  latLonToLocalMeters,
  localMetersToLatLon,
} from '../utils/geo';

export interface BranchMeasurement {
  lat: number;
  lon: number;
  uncertaintyM: number;
  confidence: number;
  sourceName: string;
}

export interface RawFusedMeasurement {
  lat: number;
  lon: number;
  uncertaintyM: number;
  confidence: number;
  sourcesUsed: string[];
  estimateSource: EstimateSource;
}

/**
 * Inverse-variance & confidence-weighted fusion of downward (satellite) and
 * forward (OCR + Street View) visual estimates.
 */
export function fuseRawEstimates(
  downward: BranchMeasurement | null,
  forward: BranchMeasurement | null,
): RawFusedMeasurement | null {
  if (!downward && !forward) return null;

  if (downward && !forward) {
    return {
      lat: downward.lat,
      lon: downward.lon,
      uncertaintyM: Number(Math.max(8, downward.uncertaintyM).toFixed(1)),
      confidence: Number(Math.max(0.05, Math.min(0.98, downward.confidence)).toFixed(3)),
      sourcesUsed: [downward.sourceName],
      estimateSource: 'downward',
    };
  }

  if (!downward && forward) {
    return {
      lat: forward.lat,
      lon: forward.lon,
      uncertaintyM: Number(Math.max(8, forward.uncertaintyM).toFixed(1)),
      confidence: Number(Math.max(0.05, Math.min(0.98, forward.confidence)).toFixed(3)),
      sourcesUsed: [forward.sourceName],
      estimateSource: 'forward',
    };
  }

  // Both branches valid: combine via precision weighting (confidence / sigma^2)
  const d = downward!;
  const f = forward!;
  const dVar = Math.max(25, d.uncertaintyM * d.uncertaintyM);
  const fVar = Math.max(25, f.uncertaintyM * f.uncertaintyM);

  const wD = Math.max(0.05, d.confidence) / dVar;
  const wF = Math.max(0.05, f.confidence) / fVar;
  const wSum = wD + wF;

  const lat = (d.lat * wD + f.lat * wF) / wSum;
  const lon = (d.lon * wD + f.lon * wF) / wSum;

  // Fused variance from inverse sum of precisions plus disagreement penalty
  const baseSigma = Math.sqrt(1 / (1 / dVar + 1 / fVar));
  const localDelta = latLonToLocalMeters({ lat: d.lat, lon: d.lon }, { lat: f.lat, lon: f.lon });
  const disagreementM = Math.hypot(localDelta.x, localDelta.y);
  const uncertaintyM = Number(
    Math.max(6, Math.min(220, Math.sqrt(baseSigma * baseSigma + Math.pow(disagreementM * 0.25, 2)))).toFixed(1),
  );

  // Agreement boosts confidence; severe disagreement tempers it
  const agreementFactor = Math.exp(-(disagreementM * disagreementM) / (2 * 180 * 180));
  const weightedConf = (d.confidence * wD + f.confidence * wF) / wSum;
  const confidence = Number(
    Math.max(0.1, Math.min(0.98, weightedConf * 0.85 + agreementFactor * 0.15)).toFixed(3),
  );

  return {
    lat,
    lon,
    uncertaintyM,
    confidence,
    sourcesUsed: [d.sourceName, f.sourceName],
    estimateSource: 'fused',
  };
}

export interface KalmanStepOutput {
  lat: number;
  lon: number;
  uncertainty_m: number;
  confidence: number;
  vx: number;
  vy: number;
  speedMs: number;
  headingDeg: number;
  dtSec: number;
  rejectedJump: boolean;
  jumpDistanceM: number;
  gateThresholdM: number;
  source: EstimateSource;
}

/**
 * Computes the outlier jump rejection gate required by SkyMatch:
 * max(50 m, 4 * sigma + 2 * v * dt)
 */
export function computeJumpGateMeters(
  sigmaM: number,
  speedMs: number,
  dtSec: number,
): number {
  return Math.max(50, 4 * Math.max(0, sigmaM) + 2 * Math.max(0, speedMs) * Math.max(0, dtSec));
}

/**
 * 2D Constant-Velocity Kalman Filter operating in local East-North metres:
 * State vector: [x, y, vx, vy]^T
 * Uses real elapsed time dt between frames and rejects measurement jumps beyond
 * max(50 m, 4 * sigma + 2 * v * dt).
 */
export class ConstantVelocityKalman2D {
  private origin: LatLon | null = null;
  private lastTimestampMs: number | null = null;

  // State: [x, y, vx, vy]
  private state: [number, number, number, number] = [0, 0, 0, 0];

  // 4x4 symmetric covariance matrix stored as 4 arrays of 4
  private P: number[][] = [
    [400, 0, 0, 0],
    [0, 400, 0, 0],
    [0, 0, 25, 0],
    [0, 0, 0, 25],
  ];

  private readonly processAccelStdMs2: number;

  constructor(processAccelStdMs2 = 1.2) {
    this.processAccelStdMs2 = processAccelStdMs2;
  }

  reset(): void {
    this.origin = null;
    this.lastTimestampMs = null;
    this.state = [0, 0, 0, 0];
    this.P = [
      [400, 0, 0, 0],
      [0, 400, 0, 0],
      [0, 0, 25, 0],
      [0, 0, 0, 25],
    ];
  }

  get isInitialized(): boolean {
    return this.origin !== null && this.lastTimestampMs !== null;
  }

  private getCurrentSigmaM(): number {
    const pPos = Math.max(this.P[0][0], this.P[1][1]);
    return Math.sqrt(Math.max(1, pPos));
  }

  private getCurrentHeadingDeg(): number {
    const [, , vx, vy] = this.state;
    if (Math.hypot(vx, vy) < 0.2) return 0;
    const rad = Math.atan2(vx, vy); // 0 = North, 90 = East
    return ((rad * (180 / Math.PI)) % 360 + 360) % 360;
  }

  private predictMatrix(dt: number): void {
    const [x, y, vx, vy] = this.state;
    this.state = [x + vx * dt, y + vy * dt, vx, vy];

    // F = [[1,0,dt,0],[0,1,0,dt],[0,0,1,0],[0,0,0,1]]
    const F = [
      [1, 0, dt, 0],
      [0, 1, 0, dt],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ];

    const q = this.processAccelStdMs2 * this.processAccelStdMs2;
    const dt2 = dt * dt;
    const dt3 = dt2 * dt;
    const dt4 = dt3 * dt;

    const Q = [
      [(dt4 / 4) * q, 0, (dt3 / 2) * q, 0],
      [0, (dt4 / 4) * q, 0, (dt3 / 2) * q],
      [(dt3 / 2) * q, 0, dt2 * q, 0],
      [0, (dt3 / 2) * q, 0, dt2 * q],
    ];

    // FP = F * P
    const FP = Array.from({ length: 4 }, (_, r) =>
      Array.from({ length: 4 }, (_, c) =>
        F[r][0] * this.P[0][c] +
        F[r][1] * this.P[1][c] +
        F[r][2] * this.P[2][c] +
        F[r][3] * this.P[3][c],
      ),
    );

    // P = FP * F^T + Q
    this.P = Array.from({ length: 4 }, (_, r) =>
      Array.from({ length: 4 }, (_, c) =>
        FP[r][0] * F[c][0] +
        FP[r][1] * F[c][1] +
        FP[r][2] * F[c][2] +
        FP[r][3] * F[c][3] +
        Q[r][c],
      ),
    );
  }

  /**
   * Advances the filter using real elapsed time between timestampMs and the previous step.
   * If measurement is null, performs pure prediction (dead reckoning).
   * If measurement jumps farther than max(50, 4*sigma + 2*v*dt), rejects the fix.
   */
  step(
    measurement: RawFusedMeasurement | null,
    timestampMs: number,
  ): KalmanStepOutput | null {
    if (!this.isInitialized) {
      if (!measurement) return null;
      this.origin = { lat: measurement.lat, lon: measurement.lon };
      this.lastTimestampMs = timestampMs;
      const sigma = Math.max(6, measurement.uncertaintyM);
      const varPos = sigma * sigma;
      this.state = [0, 0, 0, 0];
      this.P = [
        [varPos, 0, 0, 0],
        [0, varPos, 0, 0],
        [0, 0, 16, 0],
        [0, 0, 0, 16],
      ];
      return {
        lat: measurement.lat,
        lon: measurement.lon,
        uncertainty_m: Number(sigma.toFixed(1)),
        confidence: measurement.confidence,
        vx: 0,
        vy: 0,
        speedMs: 0,
        headingDeg: 0,
        dtSec: 0,
        rejectedJump: false,
        jumpDistanceM: 0,
        gateThresholdM: computeJumpGateMeters(sigma, 0, 0),
        source: measurement.estimateSource,
      };
    }

    const rawDtSec = (timestampMs - this.lastTimestampMs!) / 1000;
    const dtSec = Math.max(0.05, Math.min(30, rawDtSec));
    this.lastTimestampMs = timestampMs;

    // 1. Predict step with real dt
    const speedBefore = Math.hypot(this.state[2], this.state[3]);
    this.predictMatrix(dtSec);

    const predSigma = this.getCurrentSigmaM();
    const gateThresholdM = computeJumpGateMeters(predSigma, speedBefore, dtSec);

    if (!measurement) {
      const predLatLon = localMetersToLatLon(this.origin!, this.state[0], this.state[1]);
      return {
        lat: predLatLon.lat,
        lon: predLatLon.lon,
        uncertainty_m: Number(Math.min(300, predSigma).toFixed(1)),
        confidence: Number(Math.max(0.15, Math.min(0.65, 25 / Math.max(25, predSigma))).toFixed(3)),
        vx: this.state[2],
        vy: this.state[3],
        speedMs: Number(Math.hypot(this.state[2], this.state[3]).toFixed(2)),
        headingDeg: Number(this.getCurrentHeadingDeg().toFixed(1)),
        dtSec: Number(dtSec.toFixed(3)),
        rejectedJump: false,
        jumpDistanceM: 0,
        gateThresholdM: Number(gateThresholdM.toFixed(1)),
        source: 'predicted',
      };
    }

    // 2. Innovation & Jump Rejection Gate: reject jump > max(50 m, 4*sigma + 2*v*dt)
    const measLocal = latLonToLocalMeters(this.origin!, {
      lat: measurement.lat,
      lon: measurement.lon,
    });
    const innovX = measLocal.x - this.state[0];
    const innovY = measLocal.y - this.state[1];
    const jumpDistanceM = Math.hypot(innovX, innovY);

    if (jumpDistanceM > gateThresholdM) {
      const predLatLon = localMetersToLatLon(this.origin!, this.state[0], this.state[1]);
      return {
        lat: predLatLon.lat,
        lon: predLatLon.lon,
        uncertainty_m: Number(Math.min(300, predSigma).toFixed(1)),
        confidence: Number(Math.max(0.18, Math.min(0.55, measurement.confidence * 0.5)).toFixed(3)),
        vx: this.state[2],
        vy: this.state[3],
        speedMs: Number(Math.hypot(this.state[2], this.state[3]).toFixed(2)),
        headingDeg: Number(this.getCurrentHeadingDeg().toFixed(1)),
        dtSec: Number(dtSec.toFixed(3)),
        rejectedJump: true,
        jumpDistanceM: Number(jumpDistanceM.toFixed(1)),
        gateThresholdM: Number(gateThresholdM.toFixed(1)),
        source: 'predicted',
      };
    }

    // 3. Measurement update (H = [[1,0,0,0],[0,1,0,0]])
    const rVar = Math.max(25, measurement.uncertaintyM * measurement.uncertaintyM);
    const s00 = this.P[0][0] + rVar;
    const s01 = this.P[0][1];
    const s10 = this.P[1][0];
    const s11 = this.P[1][1] + rVar;
    const det = Math.max(1e-9, s00 * s11 - s01 * s10);
    const invS00 = s11 / det;
    const invS01 = -s01 / det;
    const invS10 = -s10 / det;
    const invS11 = s00 / det;

    // Kalman gain K = P * H^T * S^-1 (4x2)
    const K: [number, number][] = [0, 1, 2, 3].map((r) => [
      this.P[r][0] * invS00 + this.P[r][1] * invS10,
      this.P[r][0] * invS01 + this.P[r][1] * invS11,
    ]);

    this.state = [
      this.state[0] + K[0][0] * innovX + K[0][1] * innovY,
      this.state[1] + K[1][0] * innovX + K[1][1] * innovY,
      this.state[2] + K[2][0] * innovX + K[2][1] * innovY,
      this.state[3] + K[3][0] * innovX + K[3][1] * innovY,
    ];

    // P = (I - K*H) * P
    const nextP = Array.from({ length: 4 }, (_, r) =>
      Array.from({ length: 4 }, (_, c) => {
        const kh0 = K[r][0] * this.P[0][c];
        const kh1 = K[r][1] * this.P[1][c];
        return this.P[r][c] - (kh0 + kh1);
      }),
    );
    this.P = nextP;

    const updatedSigma = this.getCurrentSigmaM();
    const updatedLatLon = localMetersToLatLon(this.origin!, this.state[0], this.state[1]);
    const speedMs = Math.hypot(this.state[2], this.state[3]);

    return {
      lat: updatedLatLon.lat,
      lon: updatedLatLon.lon,
      uncertainty_m: Number(Math.max(5, Math.min(250, updatedSigma)).toFixed(1)),
      confidence: measurement.confidence,
      vx: this.state[2],
      vy: this.state[3],
      speedMs: Number(speedMs.toFixed(2)),
      headingDeg: Number(this.getCurrentHeadingDeg().toFixed(1)),
      dtSec: Number(dtSec.toFixed(3)),
      rejectedJump: false,
      jumpDistanceM: Number(jumpDistanceM.toFixed(1)),
      gateThresholdM: Number(gateThresholdM.toFixed(1)),
      source: measurement.estimateSource,
    };
  }
}
