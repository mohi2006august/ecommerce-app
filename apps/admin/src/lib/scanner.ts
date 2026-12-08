// USB and Bluetooth barcode scanners act as keyboards: they type the code a few ms per key, then Enter.
// This catches them anywhere on the screen, so the cashier never has to click into a field first.
import { useEffect, useRef } from 'react';

export function useScannerKeys(onCode: (code: string) => void, enabled = true) {
  const cb = useRef(onCode);
  cb.current = onCode;
  useEffect(() => {
    if (!enabled) return;
    let buffer = '', last = 0;
    const onKey = (e: KeyboardEvent) => {
      // Typing into a field goes to that field (the scan field handles its own Enter).
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const now = performance.now();
      if (now - last > 60) buffer = ''; // people type slower than this; scanners much faster
      last = now;
      if (e.key === 'Enter') {
        if (buffer.length >= 4) { e.preventDefault(); cb.current(buffer); }
        buffer = '';
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [enabled]);
}

// Camera scanning uses the browser's built-in BarcodeDetector: Chrome on Android, macOS and ChromeOS.
// Not in Safari (iPhone) or Chrome on Windows yet; there the button is hidden and a scanner gun is the way.
type Detected = { rawValue: string };
type Detector = { detect: (source: HTMLVideoElement) => Promise<Detected[]> };
declare global { interface Window { BarcodeDetector?: new () => Detector } }
export const cameraScanSupported = typeof window !== 'undefined' && !!window.BarcodeDetector && !!navigator.mediaDevices?.getUserMedia;

/** Starts the back camera into `video` and reports each code it sees; the same code again only after 1.5 s. */
export function startCameraScan(video: HTMLVideoElement, onCode: (code: string) => void, onError: (message: string) => void) {
  let stopped = false, stream: MediaStream | undefined, lastCode = '', lastAt = 0;
  const detector = new window.BarcodeDetector!();
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
      if (stopped) return stream.getTracks().forEach(t => t.stop());
      video.srcObject = stream;
      await video.play();
      const tick = async () => {
        if (stopped) return;
        try {
          const [hit] = await detector.detect(video);
          const now = performance.now();
          if (hit && (hit.rawValue !== lastCode || now - lastAt > 1500)) {
            lastCode = hit.rawValue;
            lastAt = now;
            onCode(hit.rawValue);
          }
        } catch { /* a frame that couldn't be read */ }
        setTimeout(tick, 100);
      };
      tick();
    } catch (e) {
      onError((e as Error).name === 'NotAllowedError' ? 'Camera permission was refused. Allow it in the browser’s site settings.' : 'Couldn’t start the camera.');
    }
  })();
  return () => { stopped = true; stream?.getTracks().forEach(t => t.stop()); };
}
