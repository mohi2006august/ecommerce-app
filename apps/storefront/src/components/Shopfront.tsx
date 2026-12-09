// The opening of the front page: the shop itself, at opening time, as a street scene in CSS 3D. It
// starts as an establishing shot of the lane at dawn, shut, under the stars; scrolling opens it for the
// day, one chapter at a time: a light comes on upstairs, then the shop sign and the fairy lights; the
// rolling shutter goes up on lit display windows; the sky turns to morning, the awning
// unfurls, the neon OPEN flickers on, the door sign flips and the chalkboard goes out on the pavement;
// then you walk up to the door, it swings open, and you step into the warm light where the paper
// begins. A clock runs from dawn to opening time; with a mouse the street leans as you look round.
// People who prefer less motion get the shop already open, standing still.
import { motion, useMotionValue, useMotionValueEvent, useScroll, useSpring, useTransform, type MotionValue } from 'motion/react';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { reducedMotion } from '../lib/motion';

/** The chapters of opening, by how far you've scrolled. */
const STEPS = [
  { at: 0, tag: 'Dawn', line: 'The lane is still asleep.' },
  { at: 0.06, tag: 'Lights', line: 'A light upstairs, then the sign.' },
  { at: 0.18, tag: 'Shutter', line: 'Up goes the shutter.' },
  { at: 0.44, tag: 'Open', line: 'Open for the day.' },
  { at: 0.6, tag: 'Come in', line: 'Come in.' },
  { at: 0.88, tag: 'Inside', line: 'Today’s edition is on the counter.' },
];
/** 6:40 at dawn to 10:30, opening time. */
const clockAt = (t: number) => {
  const m = Math.round(6 * 60 + 40 + Math.min(1, Math.max(0, t)) * 230);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
// Fairy lights strung in two swags across the lane: where each bulb hangs, as % of the wire's box.
const BULBS = Array.from({ length: 23 }, (_, i) => {
  const t = i / 22, half = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  return { x: t * 100, y: 10 + 280 * half * (1 - half) }; // on the wire: a quadratic swag from 10% down to 80%
});

export function Shopfront({ name, tagline, no, date, vol }: { name: string; tagline: string; no: number; date: string; vol: number }) {
  const ref = useRef<HTMLElement>(null);
  const calm = useMemo(() => reducedMotion(), []);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end end'] });
  const still = useMotionValue(0.58); // reduced motion: open, lit, not walking in
  const q = calm ? still : scrollYProgress;

  const upstairs = useTransform(q, [0.03, 0.08], [0, 1]);
  const lit = useTransform(q, [0.07, 0.16], [0, 1]);
  const shutter = useTransform(q, [0.18, 0.43], ['0%', '-104%']);
  const glow = useTransform(q, [0.28, 0.46], [0, 1]);
  const day = useTransform(q, [0.04, 0.6], [0, 1]);
  const night = useTransform(day, d => 1 - d);
  const awning = useTransform(q, [0.44, 0.56], [0, 1]);
  const awningOn = useTransform(q, [0.43, 0.45], [0, 1]);
  const boardOn = useTransform(q, [0.49, 0.52], [0, 1]);
  const flip = useTransform(q, [0.46, 0.52], [0, 180]);
  const board = useTransform(q, [0.5, 0.58], [88, -9]);
  const walk = useTransform(q, [0.58, 0.97], [0, 920]);
  const doors = useTransform(q, [0.64, 0.82], [0, 82]);
  const doorL = useTransform(doors, d => d), doorR = useTransform(doors, d => -d);
  const flood = useTransform(q, [0.86, 0.97], [0, 1]);
  const welcome = useTransform(q, [0.92, 1], [0, 1]), welcomeY = useTransform(welcome, w => (1 - w) * 24);
  const hud = useTransform(q, [0.84, 0.92], [1, 0]);
  const progress = useTransform(q, [0, 0.97], ['0%', '100%']);
  const signColor = useTransform(lit, [0, 1], ['#6b5d49', '#f6d896']);
  const signGlow = useTransform(lit, l => `0 0 ${(l * 26).toFixed(1)}px rgba(255, 196, 110, ${(l * 0.85).toFixed(2)}), 0 0 ${(l * 4).toFixed(1)}px rgba(255, 230, 180, ${(l * 0.9).toFixed(2)})`);
  const sunY = useTransform(day, d => `${(1 - d) * 60}%`);
  const moonY = useTransform(day, d => `${d * -40}%`);

  const [step, setStep] = useState(calm ? 3 : 0);
  const [time, setTime] = useState(clockAt(calm ? 1 : 0));
  const [neon, setNeon] = useState(calm);
  useMotionValueEvent(q, 'change', v => {
    let i = 0;
    STEPS.forEach((s, k) => { if (v >= s.at) i = k; });
    setStep(i);
    setTime(clockAt(v / 0.6));
    setNeon(v > 0.47);
  });

  // With a mouse, the street leans as you look round.
  const px = useMotionValue(0), py = useMotionValue(0);
  const ry = useSpring(useTransform(px, v => v * 9), { stiffness: 60, damping: 20 });
  const rx = useSpring(useTransform(py, v => v * -4), { stiffness: 60, damping: 20 });
  const look = (e: PointerEvent) => {
    if (calm || e.pointerType !== 'mouse') return;
    px.set(e.clientX / innerWidth - 0.5);
    py.set(e.clientY / innerHeight - 0.5);
  };

  // The shop's name fills its sign board, shrinking to fit a long name or a narrow screen.
  const signEl = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const h = signEl.current, sign = h?.parentElement;
    if (!h || !sign) return;
    const fit = () => {
      h.style.removeProperty('font-size');
      const room = sign.clientWidth * 0.84, natural = h.scrollWidth;
      if (natural > room) h.style.fontSize = `${parseFloat(getComputedStyle(h).fontSize) * (room / natural)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(sign);
    document.fonts?.ready.then(fit);
    return () => ro.disconnect();
  }, [name]);

  const [hh, mm] = time.split(':');
  return (
    <section ref={ref} className="shopfront" style={{ height: calm ? '100svh' : '360svh' }} aria-label={`${name}, opening for the day`}>
      <div className="sf-stage" onPointerMove={look} onPointerLeave={() => { px.set(0); py.set(0); }}>
        {/* The sky: night (stars, a setting moon) gives way to dawn and then morning, with the sun rising. */}
        <div className="sf-sky dawn" />
        <motion.div className="sf-sky night" style={{ opacity: night }}><span className="sf-stars" /></motion.div>
        <motion.div className="sf-sky morning" style={{ opacity: day }} />
        <motion.span className="sf-moon" style={{ opacity: night, y: moonY }} />
        <motion.span className="sf-sun" style={{ opacity: day, y: sunY }} />

        <motion.div className="sf-world" style={{ z: walk, rotateY: ry, rotateX: rx }}>
          <div className="sf-ground"><motion.span className="sf-night" style={{ opacity: night }} /><motion.span className="sf-pool" style={{ opacity: glow }} /></div>
          <Neighbour side="left" kind="terracotta" sign="Est. 1962" night={night} />
          <Neighbour side="right" kind="sage" sign="Tailor" night={night} />

          <div className="sf-lamp" aria-hidden="true"><span className="sf-lamp-head"><motion.span style={{ opacity: night }} /></span></div>

          <div className="sf-facade">
            <div className="sf-upper" aria-hidden="true">
              <span className="sf-arch a"><motion.i style={{ opacity: upstairs }} /></span>
              <span className="sf-arch b" />
              <span className="sf-balcony"><b /><b /><b /></span>
              <motion.span className="sf-night" style={{ opacity: night }} />
            </div>
            <div className="sf-board">
              <span className="sf-bulbs" />
              <motion.span className="sf-bulbs lit" style={{ opacity: lit }} />
              <motion.h1 ref={signEl} className="sf-name" style={{ color: signColor, textShadow: signGlow }}>{name || ' '}</motion.h1>
              <motion.p className="sf-strap" style={{ color: signColor }}>{tagline}</motion.p>
            </div>
            <div className="sf-housing" />

            <div className="sf-front">
              <div className="sf-kick" />
              <Window side="left" glow={glow} decal="New looks daily" />
              <div className="sf-door">
                <div className="sf-inside"><span className="sf-counter" /><span className="sf-papers"><i>No. {no}</i></span></div>
                <motion.div className="sf-leaf left" style={{ rotateY: doorL }}>
                  <span className="sf-handle" />
                  <motion.div className="sf-tag" style={{ rotateY: flip }}>
                    <span className="sf-tag-face">Closed</span>
                    <span className="sf-tag-face open">Open</span>
                  </motion.div>
                </motion.div>
                <motion.div className="sf-leaf right" style={{ rotateY: doorR }}><span className="sf-handle" /></motion.div>
                <span className="sf-door-name">{name}</span>
              </div>
              <Window side="right" glow={glow} decal="Pay online · pick up here" neon={neon} />
              <div className="sf-shutter-clip">
                <motion.div className="sf-shutter" style={{ y: shutter }}>
                  <span className="sf-stencil">No. {no} · open daily</span>
                  <span className="sf-shutter-bar" />
                </motion.div>
              </div>
            </div>
            <motion.div className="sf-awning" style={{ rotateX: 42, scaleY: awning, opacity: awningOn }}><span /></motion.div>
          </div>

          <span className="sf-plant left" aria-hidden="true"><i /></span>
          <span className="sf-plant right" aria-hidden="true"><i /></span>
          <motion.div className="sf-aboard" style={{ z: 150, rotateX: board, opacity: boardOn }} aria-hidden="true">
            <span className="sf-aboard-face"><em>Open today</em><b>No. {no}</b><small>Pay online, pick up here</small></span>
          </motion.div>

          <div className="sf-string" aria-hidden="true">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M0 10 Q 25 150 50 10 Q 75 150 100 10" vectorEffect="non-scaling-stroke" /></svg>
            {BULBS.map((b, i) => <span key={i} style={{ left: `${b.x}%`, top: `${b.y}%` }} />)}
            <motion.div className="sf-string-glow" style={{ opacity: lit }}>
              {BULBS.map((b, i) => <span key={i} style={{ left: `${b.x}%`, top: `${b.y}%`, animationDelay: `${(i % 5) * 0.4}s` } as CSSProperties} />)}
            </motion.div>
          </div>
        </motion.div>

        <span className="sf-vignette" />
        <motion.div className="sf-flood" style={{ opacity: flood }}>
          <motion.div className="sf-welcome" style={{ opacity: welcome, y: welcomeY }}>
            <p className="kicker">The daily edition · No. {no}</p>
            <p className="sf-welcome-line">Come in, take a copy.</p>
          </motion.div>
        </motion.div>

        <motion.header className="sf-hud top" style={{ opacity: hud }}>
          <div className="sf-time num" aria-label={`${time} am`}><b>{hh}</b><i>:</i><b>{mm}</b><small>am</small></div>
          <p className="sf-date">Vol. {vol} · {date}</p>
          <span className="sf-seal" aria-hidden="true"><small>No.</small><b>{no}</b><small>Daily</small></span>
        </motion.header>
        <motion.div className="sf-hud bottom" style={{ opacity: hud }} aria-live="polite">
          <p key={step} className="sf-line">{STEPS[step].line}{step === 0 && !calm && <span className="sf-cue"> Scroll to open the shop <i>↓</i></span>}</p>
          <ol className="sf-steps">
            <motion.span className="sf-steps-bar" style={{ width: progress }} />
            {STEPS.slice(1).map((s, i) => <li key={s.tag} data-on={step >= i + 1 || undefined}>{s.tag}</li>)}
          </ol>
        </motion.div>
      </div>
    </section>
  );
}

/** A display window: shelves of folded stacks and a rail of empty hangers, lit from inside once the shutter is up. */
function Window({ side, glow, decal, neon = false }: { side: 'left' | 'right'; glow: MotionValue<number>; decal: string; neon?: boolean }) {
  return (
    <div className={`sf-window ${side}`}>
      <div className="sf-room">
        <motion.span className="sf-light" style={{ opacity: glow }} />
        <span className="sf-rail">{Array.from({ length: 6 }, (_, i) => <i key={i} />)}</span>
        <span className="sf-shelf top">{Array.from({ length: 4 }, (_, i) => <i key={i} />)}</span>
        <span className="sf-shelf low">{Array.from({ length: 4 }, (_, i) => <i key={i} />)}</span>
      </div>
      <span className="sf-glass" />
      <span className="sf-decal">{decal}</span>
      {side === 'right' && <span className={`sf-neon${neon ? ' on' : ''}`}>Open</span>}
    </div>
  );
}

/** The buildings either side: plaster in their own colour, a cornice, arched windows, a balcony, a shop shut. */
function Neighbour({ side, kind, sign, night }: { side: 'left' | 'right'; kind: string; sign: string; night: MotionValue<number> }) {
  return (
    <div className={`sf-neighbour ${side} ${kind}`} aria-hidden="true">
      <span className="nb-cornice" />
      <span className="nb-win a" /><span className="nb-win b" /><span className="nb-win c" />
      <span className="nb-balcony" />
      <span className="nb-band" />
      <span className="nb-shop"><span className="nb-sign">{sign}</span><span className="nb-shutter" /></span>
      <motion.span className="sf-night" style={{ opacity: night }} />
    </div>
  );
}
