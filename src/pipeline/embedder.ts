import { extractCnnEmbedding, CNN_INPUT_SIZE } from '../utils/cnnMatcher';

export type EmbedderBackend = 'mobilenet-tfjs' | 'local-conv2d';

interface MobileNetLike {
  infer: (
    img: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
    embedding?: boolean,
  ) => {
    data: () => Promise<Float32Array | Int32Array | Uint8Array>;
    dispose: () => void;
  };
}

let cachedMobileNet: MobileNetLike | null = null;
let mobileNetLoadPromise: Promise<MobileNetLike | null> | null = null;
let mobileNetFailed = false;

function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm < 1e-8) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

/**
 * Lazily loads pretrained MobileNet v2 (alpha 0.5) via TensorFlow.js.
 * Falls back cleanly to null (triggering local Conv2D extraction) if WebGL/CPU
 * or model weights cannot be fetched within timeout.
 */
export async function loadPretrainedMobileNet(
  timeoutMs = 7000,
): Promise<MobileNetLike | null> {
  if (cachedMobileNet) return cachedMobileNet;
  if (mobileNetFailed) return null;
  if (typeof window === 'undefined') return null;

  if (!mobileNetLoadPromise) {
    mobileNetLoadPromise = (async () => {
      try {
        const tf = await import('@tensorflow/tfjs');
        try {
          await tf.ready();
        } catch {
          await tf.setBackend('cpu');
          await tf.ready();
        }
        const mobilenet = await import('@tensorflow-models/mobilenet');
        const loadTask = mobilenet.load({ version: 2, alpha: 0.5 });
        const timeoutTask = new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), timeoutMs),
        );
        const model = (await Promise.race([loadTask, timeoutTask])) as MobileNetLike | null;
        if (!model) {
          mobileNetFailed = true;
          return null;
        }
        cachedMobileNet = model;
        return model;
      } catch {
        mobileNetFailed = true;
        return null;
      }
    })();
  }

  return mobileNetLoadPromise;
}

function drawToOffscreenCanvas(
  source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
  size: number,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, size, size);
  return canvas;
}

/**
 * Computes an L2-normalized image embedding from an HTML image, canvas, or video element.
 * Uses pretrained TensorFlow.js MobileNet when available; falls back seamlessly to
 * the local 2-layer Conv2D CNN extractor if offline or timed out.
 */
export async function embedVisualFrame(
  source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
  options?: { preferMobileNet?: boolean; timeoutMs?: number },
): Promise<{ embedding: Float32Array; backend: EmbedderBackend }> {
  const preferMobileNet = options?.preferMobileNet ?? true;

  if (preferMobileNet) {
    const model = await loadPretrainedMobileNet(options?.timeoutMs ?? 6000);
    if (model) {
      try {
        const canvas = drawToOffscreenCanvas(source, 224);
        if (canvas) {
          const tensor = model.infer(canvas, true);
          const raw = await tensor.data();
          tensor.dispose();
          const f32 = new Float32Array(raw.length);
          for (let i = 0; i < raw.length; i++) {
            f32[i] = Number(raw[i]);
          }
          // Standardize zero-mean before L2 norm so cosine similarity discriminates well across scenes
          let mean = 0;
          for (let i = 0; i < f32.length; i++) mean += f32[i];
          mean /= Math.max(1, f32.length);
          for (let i = 0; i < f32.length; i++) f32[i] -= mean;
          return {
            embedding: l2Normalize(f32),
            backend: 'mobilenet-tfjs',
          };
        }
      } catch {
        // Fall through to deterministic local Conv2D CNN
      }
    }
  }

  const canvas = drawToOffscreenCanvas(source, CNN_INPUT_SIZE);
  if (!canvas) {
    return {
      embedding: new Float32Array(128),
      backend: 'local-conv2d',
    };
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      embedding: new Float32Array(128),
      backend: 'local-conv2d',
    };
  }
  const imageData = ctx.getImageData(0, 0, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  return {
    embedding: extractCnnEmbedding(imageData.data, CNN_INPUT_SIZE, CNN_INPUT_SIZE),
    backend: 'local-conv2d',
  };
}

export function loadImageCrossOrigin(
  url: string,
  timeoutMs = 6000,
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';

    const timer = setTimeout(() => {
      reject(new Error(`Timed out loading image: ${url}`));
    }, timeoutMs);

    img.onload = () => {
      clearTimeout(timer);
      if (img.naturalWidth === 0 || img.naturalHeight === 0) {
        reject(new Error(`Empty image received: ${url}`));
        return;
      }
      resolve(img);
    };

    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`Failed to fetch image: ${url}`));
    };

    img.src = url;
  });
}
