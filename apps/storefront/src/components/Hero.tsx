// The opening of the front page: the shop's name huge and heavy across the top, and below it today's
// collection as a line-up, every look standing side by side across the full width like the finale of a
// show, numbered and unpriced. The looks rise into view one after another; with a mouse, the one you
// point at steps forward and names itself while the rest dim. On a phone the line-up is a row you swipe.
// Scrolling lets the name fall back. Once the cover has gone by, a slim header with the name slides in
// at the top (it steps aside in the dark showroom, which has its own).
import { motion, useMotionValueEvent, useScroll, useTransform } from 'motion/react';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Product } from '../lib/api';
import { reducedMotion } from '../lib/motion';
import { Wordmark } from './Loud';

export function Cover({ name, looks, onOpen }: { name: string; looks: Product[]; onOpen: (p: Product) => void }) {
  const calm = useMemo(() => reducedMotion(), []);
  const nameEl = useRef<HTMLHeadingElement>(null);
  const { scrollY } = useScroll();
  const nameY = useTransform(scrollY, v => Math.min(v, 900) * 0.3);
  const nameFade = useTransform(scrollY, [0, 520], [1, 0.15]);

  // The name fills the width: one line on a wide screen, a word to a line on a phone.
  useLayoutEffect(() => {
    const h = nameEl.current;
    if (!h) return;
    const fit = () => {
      h.style.removeProperty('font-size');
      const room = h.clientWidth;
      const words = [...h.querySelectorAll<HTMLElement>('.wordmark-word')];
      const width = (w: HTMLElement) => {
        const a = w.firstElementChild as HTMLElement | null, z = w.lastElementChild as HTMLElement | null;
        return a && z ? z.offsetLeft + z.offsetWidth - a.offsetLeft : 0; // layout widths: letters may be mid-spring
      };
      const gap = parseFloat(getComputedStyle(h.firstElementChild!).columnGap) || 0;
      const need = innerWidth >= 600 ? words.reduce((s, w) => s + width(w), 0) + gap * (words.length - 1) : Math.max(0, ...words.map(width));
      if (room && need) h.style.fontSize = `${Math.min(parseFloat(getComputedStyle(h).fontSize) * (room / need) * 0.97, 300)}px`;
      h.parentElement!.style.setProperty('--name-bottom', `${h.offsetTop + h.offsetHeight}px`); // the looks start just above it
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(h);
    document.fonts?.ready.then(fit);
    return () => ro.disconnect();
  }, [name]);

  const cast = looks.filter(p => p.images[0]).slice(0, 7);
  return (
    <section className="cover" aria-labelledby="cover-name">
      <motion.h1 id="cover-name" ref={nameEl} className="cover-name" aria-label={name} style={calm ? undefined : { y: nameY, opacity: nameFade }}>
        <Wordmark text={name || ' '} delay={0.1} />
      </motion.h1>
      {cast.length > 0 && (
        <ol className="lineup" aria-label="Today’s looks">
          {cast.map((p, i) => (
            <li key={p.id} className="look" style={{ '--i': i } as CSSProperties}>
              <button onClick={() => onOpen(p)} aria-label={`Look ${i + 1}: ${p.name}`}>
                <span className="look-img"><img src={p.images[0].url} alt="" width={p.images[0].width} height={p.images[0].height} fetchPriority={i < 3 ? 'high' : 'auto'} /></span>
                <span className="look-no num">Look {String(i + 1).padStart(2, '0')}</span>
                <span className="look-name">{p.name}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** The slim header: slides in once the cover has gone by, and steps aside in the showroom. */
export function TopBar({ name }: { name: string }) {
  const calm = useMemo(() => reducedMotion(), []);
  const { scrollY } = useScroll();
  const [on, setOn] = useState(false);
  useMotionValueEvent(scrollY, 'change', () => {
    const coverEnd = document.querySelector('.cover')?.getBoundingClientRect().bottom ?? 0;
    const showroom = document.getElementById('showpiece')?.getBoundingClientRect().top ?? Infinity;
    setOn(coverEnd < 80 && showroom > 56); // React skips the render when it hasn't changed
  });
  return (
    <button className={on ? 'topbar on' : 'topbar'} tabIndex={on ? 0 : -1} aria-hidden={!on} onClick={() => scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' })}>
      {name}
    </button>
  );
}

export function Intro({ tagline, onShop, onShowpiece }: { tagline: string; onShop: () => void; onShowpiece: () => void }) {
  const calm = useMemo(() => reducedMotion(), []);
  const rise = (i: number) => (calm ? {} : {
    initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 },
    transition: { type: 'spring' as const, bounce: 0, duration: 0.6, delay: 0.75 + i * 0.07 },
  });
  return (
    <section className="intro" aria-label="About the shop">
      <motion.p className="intro-line" {...rise(0)}>{tagline}</motion.p>
      <motion.ul className="intro-facts" {...rise(1)}>
        <li>Buy the whole look or a single piece</li>
        <li>Pay online, pick up at the counter</li>
        <li>New looks every morning</li>
      </motion.ul>
      <motion.div className="intro-actions" {...rise(2)}>
        <motion.button className="btn" whileTap={{ scale: 0.97 }} onClick={onShop}>Shop today’s looks</motion.button>
        <motion.button className="btn quiet" whileTap={{ scale: 0.97 }} onClick={onShowpiece}>Showpiece of the Day</motion.button>
      </motion.div>
    </section>
  );
}
