import { CONFIG } from '../config';

/**
 * WebXR features we ask for. Scene features are optional on purpose: if the
 * user declines the "spatial data" prompt or has no room scan, the app still
 * runs with a manual floor instead of failing to start.
 */
export const SESSION_INIT: XRSessionInit = {
  requiredFeatures: ['local-floor'],
  optionalFeatures: ['plane-detection', 'mesh-detection', 'anchors', 'hand-tracking'],
};

export async function isArSupported(): Promise<boolean> {
  try {
    return (await navigator.xr?.isSessionSupported('immersive-ar')) ?? false;
  } catch {
    return false;
  }
}

/** Must be called from a user gesture (button click) on a real headset. */
export async function requestArSession(): Promise<XRSession> {
  if (!navigator.xr) throw new Error('WebXR is not available in this browser.');
  return navigator.xr.requestSession('immersive-ar', SESSION_INIT);
}

/** Asks for the smoothest supported refresh rate (90 Hz on Quest 3). */
export async function setBestFrameRate(session: XRSession): Promise<void> {
  const supported = session.supportedFrameRates;
  if (!supported || !session.updateTargetFrameRate) return;
  const rate = CONFIG.preferredFrameRates.find((r) => supported.includes(r));
  if (rate === undefined) return;
  try {
    await session.updateTargetFrameRate(rate);
  } catch (err) {
    console.warn('Could not change frame rate', err);
  }
}
