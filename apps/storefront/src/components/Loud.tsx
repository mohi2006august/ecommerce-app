// The loud parts: a wordmark whose letters spring up and then thin out as you scroll (Bodoni Moda's
// weight axis, from black to hairline), a ticker band, and a spinning round sticker. All of them sit
// still for people who ask for less motion.
import { motion, useMotionValue, useTransform, type MotionValue } from 'motion/react';
import { useMemo } from 'react';
import { reducedMotion } from '../lib/motion';

/**
 * squeeze: 0 = heavy and tight, 1 = hairline and spread out. Each word is its own line on narrow
 * screens; each letter rises from behind a mask, a little after the one before.
 */
export function Wordmark({ text, squeeze, className = '', delay = 0.1, spread: spreads = true }: {
  text: string; squeeze?: MotionValue<number>; className?: string; delay?: number;
  /** false: only the weight thins; the letters keep their spacing (for a name sized to fit its line). */
  spread?: boolean;
}) {
  const calm = useMemo(() => reducedMotion(), []);
  const still = useMotionValue(0);
  const axes = useTransform(squeeze ?? still, t => `"wght" ${Math.round(820 - 420 * t)}`);
  const spread = useTransform(squeeze ?? still, t => `${(-0.03 + 0.12 * t).toFixed(3)}em`);
  let n = 0;
  return (
    <motion.span className={`wordmark ${className}`} style={squeeze && !calm ? { fontVariationSettings: axes, ...(spreads ? { letterSpacing: spread } : {}) } : undefined} aria-label={text} role="img">
      {text.split(' ').map((word, w) => (
        <span key={w} className="wordmark-word" aria-hidden="true">
          {[...word].map((ch, i) => (
            <motion.span
              key={i} className="wordmark-letter"
              initial={calm ? false : { y: '105%', rotate: 10 }} animate={{ y: '0%', rotate: 0 }}
              transition={{ type: 'spring', bounce: 0.38, duration: 0.95, delay: delay + n++ * 0.045 }}
            >{ch}</motion.span>
          ))}
        </span>
      ))}
    </motion.span>
  );
}

/** A band of words sliding past forever, slightly tilted. */
export function Ticker({ items, className = '' }: { items: string[]; className?: string }) {
  const run = items.join('  ✦  ') + '  ✦  ';
  return (
    <div className={`ticker ${className}`} aria-hidden="true">
      <div className="ticker-track"><span>{run}</span><span>{run}</span><span>{run}</span></div>
    </div>
  );
}

/** A round sticker with text running round its edge and a big word in the middle. */
export function Sticker({ ring, middle, className = '' }: { ring: string; middle: React.ReactNode; className?: string }) {
  return (
    <div className={`sticker ${className}`} aria-hidden="true">
      <svg viewBox="0 0 120 120" className="sticker-ring">
        <defs><path id="sticker-path" d="M60,60 m-46,0 a46,46 0 1,1 92,0 a46,46 0 1,1 -92,0" /></defs>
        <text><textPath href="#sticker-path" textLength="288">{ring}</textPath></text>
      </svg>
      <span className="sticker-middle">{middle}</span>
    </div>
  );
}
