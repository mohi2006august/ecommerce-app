// At the counter the cashier looks at the item, not the screen: every scan answers with a sound.
// A short high beep means "added"; a low buzz means "not found". Same frame as the visual change.
let audio: AudioContext | null = null;

export function beep(ok = true) {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime, osc = audio.createOscillator(), gain = audio.createGain();
    osc.type = ok ? 'sine' : 'square';
    osc.frequency.value = ok ? 1760 : 180;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(ok ? 0.15 : 0.06, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + (ok ? 0.07 : 0.22));
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + (ok ? 0.08 : 0.23));
  } catch { /* no audio: the screen still shows it */ }
  try { navigator.vibrate?.(ok ? 12 : [30, 40, 30]); } catch { /* not allowed */ }
}
