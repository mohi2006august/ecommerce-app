// Motion physics, after Apple's "Designing Fluid Interfaces": springs, momentum projection, rubber-banding.
import { motionValue } from 'motion/react';

/** Default: critically damped, no overshoot. */
export const spring = { type: 'spring', bounce: 0, duration: 0.4 } as const;
export const quick = { type: 'spring', bounce: 0, duration: 0.28 } as const;
/** Only after a gesture carried momentum (a flick, a throw). */
export const flick = { type: 'spring', bounce: 0.2, duration: 0.5 } as const;
export const sheet = { type: 'spring', bounce: 0.12, duration: 0.38 } as const;

/** Where a flick would come to rest (Apple's exponential-decay projection). */
export const project = (velocity: number, rate = 0.998) => ((velocity / 1000) * rate) / (1 - rate);
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** A tiny haptic on phones that support it (Android); silently nothing elsewhere. */
export const haptic = (pattern: number | number[] = 8) => { try { navigator.vibrate?.(pattern); } catch { /* not allowed */ } };
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ── Device tilt: products lean a few degrees as you tilt the phone ──
export const gyroX = motionValue(0);
export const gyroY = motionValue(0);
type IOSOrientation = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };
const DOE = (typeof DeviceOrientationEvent !== 'undefined' ? DeviceOrientationEvent : undefined) as IOSOrientation | undefined;
const touch = matchMedia('(pointer: coarse)').matches; // laptops have no tilt to offer
export const tiltNeedsPermission = touch && !!DOE?.requestPermission;
let tiltOn = false;

function listen() {
  if (tiltOn || reducedMotion()) return;
  tiltOn = true;
  let x = 0, y = 0;
  addEventListener('deviceorientation', e => {
    if (e.beta === null || e.gamma === null) return;
    // Relative to a phone held at ~40°; a low-pass filter keeps it calm, the clamp keeps it subtle.
    x += (clamp((40 - e.beta) * 0.18, -7, 7) - x) * 0.12;
    y += (clamp(e.gamma * 0.18, -7, 7) - y) * 0.12;
    gyroX.set(x);
    gyroY.set(y);
  });
}
if (DOE && touch && !DOE.requestPermission) listen();

/** iOS asks permission for motion; this must run from a tap. */
export async function enableTilt() {
  if (DOE?.requestPermission && (await DOE.requestPermission().catch(() => 'denied')) !== 'granted') return false;
  listen();
  return true;
}
