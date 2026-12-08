// The showroom: a chrome rail of garments on hangers under a spotlight. Scrolling moves the rail like a
// shop's motorised rack; each garment is a pendulum that swings when the rail speeds up or slows down,
// turns a little as it travels and settles, while the cloth ripples. Picked-up garments come to you;
// bought ones fold into a paper shopping bag.
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import type { MotionValue } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Product } from '../lib/api';
import { gyroX, gyroY, reducedMotion } from '../lib/motion';
import {
  BAY, bagPrint, clothMaterial, DISPLAY_FONT, floorBoards, garmentSize, glow, HANGER_BAR, hangerBar, hangerHook, HOOK_BOTTOM, kindOf,
  plasterWall, sHook, windowLight, type GarmentArt, type Kind,
} from './garment';

export const RAIL_Y = 1.82;
export const SPACING = 1.0;
/** The opening is an empty lane: the rail waits this far to the right and glides in as you scroll. */
export const ENTER = 4.5;
/** How far the lights have come up: dark "after hours" at the very top, full showroom once you walk in. */
export const dayness = (intro: number) => smooth(clamp((intro - 0.05) / 0.7, 0, 1));
export const FOV = 42;
const BAG = { w: 0.3, h: 0.32, d: 0.14 };

/** Where the shopping bag stands: about 45% of the screen wide, a little below centre, above the dock. */
function bagPose(width: number, height: number) {
  const aspect = width / height, tan = Math.tan((FOV * Math.PI) / 360);
  const z = Math.max(1.3, BAG.w / (0.45 * 2 * tan * aspect)), vh = 2 * z * tan;
  return { z, y: -0.12 * vh, vh, vw: vh * aspect };
}

/**
 * Where a garment in your hand sits: far enough that it and its hanger fit the space the product panel
 * leaves free (above it on phones, beside it on wide screens), centred in that space.
 */
function holdPose(it: Item, width: number, height: number) {
  const aspect = width / height, tan = Math.tan((FOV * Math.PI) / 360), tall = it.h + 0.22, side = width >= 900;
  const dist = side
    ? Math.max(tall / (0.72 * 2 * tan), it.w / (0.5 * 2 * tan * aspect))
    : Math.max(tall / (0.5 * 2 * tan), it.w / (0.86 * 2 * tan * aspect));
  const vh = 2 * dist * tan, vw = vh * aspect;
  // The group's origin is the garment's centre; the hanger adds ~0.2 m above, so aim 0.1 m lower.
  return side
    ? { dist, x: -(Math.min(424, width * 0.4) / 2 / width) * vw, y: -0.1 }
    : { dist, x: 0, y: vh * 0.23 - 0.1 };
}

/**
 * A garment on the rail. offX shifts the cut-out so its collar is under the hook; reach and drop shape
 * the hanger's bar to its shoulders; centerY puts the shoulders just above the bar's ends.
 */
export type Item = {
  product: Product; index: number; kind: Kind; art: GarmentArt | null;
  w: number; h: number; centerY: number; offX: number; reach: number; drop: number;
};
export function itemFor(product: Product, index: number, art: GarmentArt | null): Item {
  const kind = kindOf(product);
  const { w, h } = garmentSize(kind, art?.aspect ?? 1);
  if (kind === 'hook') return { product, index, kind, art, w, h, centerY: HOOK_BOTTOM - h / 2, offX: 0, reach: 0, drop: 0 };
  const fit = art?.fit;
  if (!fit) return { product, index, kind, art, w, h, centerY: HANGER_BAR + 0.035 - h / 2, offX: 0, reach: 0.215, drop: 0.075 };
  const shoulders = fit.shoulderY * h;
  const drop = clamp(shoulders - 0.02, 0.02, 0.12);
  const top = Math.max(HANGER_BAR + 0.03, HANGER_BAR - drop + shoulders + 0.012); // collar above the bar, bar's ends under the shoulders
  return { product, index, kind, art, w, h, centerY: top - h / 2, offX: (0.5 - fit.neckX) * w, reach: clamp(fit.reach * w - 0.03, 0.1, 0.26), drop };
}

/**
 * Shared between the pieces each frame: where the rail is, how fast it moves, how far into the intro you
 * are, and how squarely a garment sits under the spotlight (1 = right in the middle, 0 = halfway between two).
 */
export type RailState = { off: number; vel: number; acc: number; intro: number; centred: number };

/** origin: where the showpiece starts on the page; its scroll counts from there. */
export type RackProps = {
  items: Item[]; brand: string; heroPx: number; itemPx: number; wide: boolean;
  rail: RefObject<RailState>; held: number | null; origin: RefObject<number>;
  hold: MotionValue<number>; spin: MotionValue<number>; tilt: MotionValue<number>;
  drop: MotionValue<number>; bagRise: MotionValue<number>; bagAway: MotionValue<number>; squash: MotionValue<number>;
  restock: RefObject<{ i: number; at: number } | null>;
  onPick: (i: number) => void;
};

const chrome = new THREE.MeshStandardMaterial({ color: '#d9dcdf', metalness: 1, roughness: 0.2 });
const wood = new THREE.MeshStandardMaterial({ color: '#b07f52', roughness: 0.55 });
const IDENTITY = new THREE.Quaternion();
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smooth = (t: number) => t * t * (3 - 2 * t);

export function Rack(p: RackProps) {
  return (
    <>
      <color attach="background" args={['#cbb89b']} />
      <fog attach="fog" args={['#cbb89b', 7, 16]} />
      <Lights rail={p.rail} />
      <Driver {...p} />
      <Room rail={p.rail} />
      <Beam rail={p.rail} />
      <Motes rail={p.rail} />
      {p.items.map(it => <Hanging key={it.product.id} it={it} rail={p.rail} hidden={p.held === it.index} restock={p.restock} onPick={p.onPick} />)}
      {p.held !== null && p.items[p.held] && <Dimmer hold={p.hold} it={p.items[p.held]} />}
      {p.held !== null && p.items[p.held] && <Held {...p} it={p.items[p.held]} />}
      <ShoppingBag brand={p.brand} rise={p.bagRise} away={p.bagAway} squash={p.squash} />
    </>
  );
}

const NIGHT = new THREE.Color('#15110d'), DAY = new THREE.Color('#cbb89b');

/** Soft general light and a warm spotlight. At the very top it's after hours: only the spotlight is on. */
function Lights({ rail }: { rail: RefObject<RailState> }) {
  const gl = useThree(s => s.gl);
  const scene = useThree(s => s.scene);
  const hemi = useRef<THREE.HemisphereLight>(null), key = useRef<THREE.DirectionalLight>(null), fill = useRef<THREE.DirectionalLight>(null);
  useFrame(() => {
    const e = dayness(rail.current!.intro);
    if (hemi.current) hemi.current.intensity = 0.1 + 0.4 * e;
    if (key.current) key.current.intensity = 0.06 + 0.49 * e;
    if (fill.current) fill.current.intensity = 0.03 + 0.17 * e;
    // A low pool of light at night, the full showroom spotlight by day, brightest when a garment is
    // right under it.
    spot.intensity = (9 + 25 * e) * (0.8 + 0.2 * rail.current!.centred);
    scene.environmentIntensity = 0.05 + 0.23 * e;
    if (scene.background instanceof THREE.Color) scene.background.lerpColors(NIGHT, DAY, e);
    if (scene.fog) scene.fog.color.lerpColors(NIGHT, DAY, e);
  });
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.28;
    return () => { scene.environment = null; env.dispose(); pmrem.dispose(); };
  }, [gl, scene]);
  // A showroom: soft, dim general light, and a warm spotlight on whatever hangs in front of you.
  const spot = useMemo(() => {
    const s = new THREE.SpotLight('#fff0d9', 34, 12, 0.44, 0.8, 1.6);
    s.position.set(0, 3.9, 2.4);
    s.target.position.set(0, 1.25, -0.3);
    return s;
  }, []);
  return (
    <>
      <hemisphereLight ref={hemi} args={['#fff4e6', '#6f624f', 0.5]} />
      <directionalLight ref={key} position={[1.5, 4, 4]} intensity={0.55} color="#fff4e4" />
      <directionalLight ref={fill} position={[-3, 2.5, 1]} intensity={0.2} color="#ffe0bd" />
      <primitive object={spot} />
      <primitive object={spot.target} />
    </>
  );
}

/**
 * Reads the page's scroll each frame. The intro (first screen of scrolling) pulls the camera back from
 * the showpiece; after that, scrolling moves the rail. The rail follows the scroll through a short
 * smoothing, so even a mouse wheel's steps become real acceleration for the garments to swing with.
 */
function Driver({ heroPx, itemPx, items, wide, rail, origin }: RackProps) {
  // With a mouse, the view leans a little towards the pointer, as if you moved your head.
  const lean = useRef({ x: 0, y: 0, tx: 0, ty: 0 });
  const calm = useMemo(() => reducedMotion(), []);
  useEffect(() => {
    if (reducedMotion()) return;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      lean.current.tx = (e.clientX / innerWidth) * 2 - 1;
      lean.current.ty = (e.clientY / innerHeight) * 2 - 1;
    };
    addEventListener('pointermove', move, { passive: true });
    return () => removeEventListener('pointermove', move);
  }, []);
  useFrame(({ camera }, dt) => {
    const k = Math.max(1 / 240, Math.min(dt, 0.25)), y = window.scrollY - (origin.current ?? 0), r = rail.current!, ease = 1 - Math.exp(-k / 0.12);
    r.intro += (clamp(y / heroPx, 0, 1) - r.intro) * ease; // smoothed too, so a mouse wheel's steps glide
    // The rail arrives during the second half of the opening, so the clothes swing in as the lights come up.
    const arriving = 1 - smooth(clamp((r.intro - 0.1) / 0.7, 0, 1));
    const target = (items.length > 1 ? clamp((y - heroPx) / itemPx, 0, items.length - 1) * SPACING : 0) - ENTER * arriving;
    const next = r.off + (target - r.off) * ease;
    const vel = (next - r.off) / k;
    r.acc = clamp((vel - r.vel) / k, -40, 40);
    r.vel = vel;
    r.off = next;
    const frac = next / SPACING - Math.round(next / SPACING);
    r.centred = ((1 + Math.cos(frac * 2 * Math.PI)) / 2) * (1 - arriving);
    const l = lean.current, follow = 1 - Math.exp(-k / 0.4);
    l.x += (l.tx - l.x) * follow;
    l.y += (l.ty - l.y) * follow;
    // Showpiece: close enough that the garment and its hanger fill most of the frame, placed above the
    // title. Rail: stepped back to see the garments either side.
    const e = smooth(r.intro), first = items[0], tan = Math.tan((FOV * Math.PI) / 360);
    const span = first ? first.h + 0.3 : 1, mid = first ? RAIL_Y + first.centerY + 0.07 : 1.35;
    const near = span / (wide ? 0.58 : 0.62) / (2 * tan), nearLook = mid - 0.13 * 2 * near * tan;
    const far = Math.max(wide ? 3.3 : 2.95, near * 1.18), farLook = 1.28;
    const look = nearLook + (farLook - nearLook) * e;
    // Every step of the scroll moves the view, not only the rail: as a garment arrives under the
    // spotlight the camera eases in on it, and between two it drifts sideways, as if you walked along.
    const centred = r.centred, between = Math.sin(r.off * Math.PI) * (calm ? 0 : 1);
    camera.position.set(l.x * 0.12 + between * 0.07 * e, look + 0.06 - l.y * 0.05, near + (far - near) * e - centred * 0.16 * e);
    camera.lookAt(gyroY.get() * 0.02 + between * 0.03 * e, look - gyroX.get() * 0.02, 0);
  });
  return null;
}

const WALL_Z = -1.6;

/**
 * A quiet boutique: limewashed wall with an arched niche every 2.4 m (one frames the showpiece),
 * sunlight from a window falling across it, oak floor, a chrome rail hung from the ceiling.
 */
function Room({ rail }: { rail: RefObject<RailState> }) {
  const floor = useMemo(() => { const t = floorBoards(); t.repeat.set(60 / 1.6, 20 / 1.6); return t; }, []);
  const light = useMemo(() => glow(), []);
  const wall = useMemo(() => {
    const { map, light } = plasterWall();
    for (const t of [map, light]) t.repeat.set(60 / BAY, 1); // 12.5 bays each side: a niche centred at x = 0
    return new THREE.MeshStandardMaterial({ map, emissiveMap: light, emissive: '#ffd6a0', emissiveIntensity: 0.32, roughness: 0.95 });
  }, []);
  const sun = useMemo(() => new THREE.MeshBasicMaterial({
    map: windowLight(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.22, fog: false,
  }), []);
  // In the dark the niches glow; the window's sunlight only comes in once the lights are up.
  useFrame(() => {
    const e = dayness(rail.current!.intro);
    wall.emissiveIntensity = 0.32 + 0.55 * (1 - e);
    sun.opacity = 0.22 * e;
  });
  const drops = useMemo(() => Array.from({ length: 21 }, (_, i) => (i - 10) * 2.4 + 1.2), []); // never through the middle of the view
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0, 2]}>
        <planeGeometry args={[60, 20]} />
        <meshStandardMaterial map={floor} roughness={0.62} />
      </mesh>
      <mesh position={[0, 3, WALL_Z]} material={wall}>
        <planeGeometry args={[60, 6]} />
      </mesh>
      <mesh position={[1.05, 1.6, WALL_Z + 0.005]} material={sun}>
        <planeGeometry args={[1.7, 2.1]} />
      </mesh>
      {/* Where the floor meets the wall, a little darker. */}
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.002, WALL_Z + 0.35]}>
        <planeGeometry args={[60, 0.7]} />
        <meshBasicMaterial map={corner} transparent depthWrite={false} />
      </mesh>
      {/* A faint haze in the spotlight's pool on the floor. */}
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.003, 0.15]}>
        <planeGeometry args={[2.6, 1.6]} />
        <meshBasicMaterial map={light} transparent depthWrite={false} blending={THREE.AdditiveBlending} opacity={0.18} />
      </mesh>
      <mesh position={[0, RAIL_Y, 0]} rotation-z={Math.PI / 2} material={chrome}>
        <cylinderGeometry args={[0.014, 0.014, 60, 16]} />
      </mesh>
      {drops.map(x => (
        <mesh key={x} position={[x, RAIL_Y + 1, 0]} material={chrome}>
          <cylinderGeometry args={[0.007, 0.007, 2, 8]} />
        </mesh>
      ))}
    </group>
  );
}

const corner = (() => {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 64;
  const g = c.getContext('2d')!, grad = g.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, 'rgba(60,40,20,0.3)');
  grad.addColorStop(1, 'rgba(60,40,20,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 64);
  return new THREE.CanvasTexture(c);
})();

/** Dust drifting in the light: a hundred or so faint specks, still when you prefer less motion. */
function Motes({ rail }: { rail: RefObject<RailState> }) {
  const n = matchMedia('(min-width: 900px)').matches ? 180 : 100;
  const { geo, seed } = useMemo(() => {
    const seed = Float32Array.from({ length: n * 4 }, () => Math.random());
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    return { geo, seed };
  }, [n]);
  const mat = useMemo(() => new THREE.PointsMaterial({
    map: glow('255,236,205'), color: '#ffe9c8', size: 0.016, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending,
  }), []);
  const calm = useMemo(() => reducedMotion(), []);
  useFrame(({ clock }) => {
    mat.opacity = 0.45 + 0.45 * (1 - dayness(rail.current!.intro)); // dust shows best in the dark
    const t = calm ? 0 : clock.elapsedTime, p = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < n; i++) {
      const a = seed[i * 4], b = seed[i * 4 + 1], c = seed[i * 4 + 2], d = seed[i * 4 + 3];
      const rise = (b * 3 + t * (0.015 + d * 0.02)) % 3; // drifts slowly upwards, wrapping round
      // Between the wall and the rail only, so no speck ever floats in front of the clothes.
      p.setXYZ(i, (a - 0.5) * 3.2 + Math.sin(t * (0.2 + c * 0.3) + d * 9) * 0.12, 0.2 + rise, -1.45 + c * 1.1 + Math.cos(t * (0.15 + a * 0.2) + b * 7) * 0.06);
    }
    p.needsUpdate = true;
  });
  return <points geometry={geo} material={mat} />;
}

/**
 * A shaft of light falling into the empty centre arch at the very top: a cone that is brightest where
 * you look straight through it and fades at its edges and towards the floor. Gone once the lights are up.
 */
function Beam({ rail }: { rail: RefObject<RailState> }) {
  const ref = useRef<THREE.Mesh>(null);
  const { geo, mat } = useMemo(() => {
    const height = 3.3;
    const geo = new THREE.CylinderGeometry(0.05, 0.78, height, 48, 1, true);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: 0 }, uColor: { value: new THREE.Color('#ffd9a6') } },
      vertexShader: `
        varying vec3 vN; varying vec3 vV; varying float vY;
        void main() {
          vN = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vV = normalize(-mv.xyz);
          vY = position.y / ${height.toFixed(1)} + 0.5;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uOpacity; uniform vec3 uColor; varying vec3 vN; varying vec3 vV; varying float vY;
        void main() {
          float through = pow(abs(dot(normalize(vN), normalize(vV))), 1.8);
          float a = through * mix(0.12, 1.0, vY) * uOpacity;
          gl_FragColor = vec4(uColor * a, a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    return { geo, mat };
  }, []);
  useFrame(() => {
    const e = dayness(rail.current!.intro);
    mat.uniforms.uOpacity.value = 0.62 * (1 - e);
    if (ref.current) ref.current.visible = e < 0.99;
  });
  return <mesh ref={ref} geometry={geo} material={mat} position={[0, 1.65, WALL_Z + 0.55]} renderOrder={1} />;
}

const shadowTex = glow('0,0,0');
const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.35 });

function HangerParts({ it }: { it: Item }) {
  return it.kind === 'hanger'
    ? <><mesh geometry={hangerBar(it.reach, it.drop)} material={wood} position={[0, 0, -0.038]} /><mesh geometry={hangerHook} material={chrome} position={[0, 0, -0.02]} /></>
    : <mesh geometry={sHook} material={chrome} position={[0, 0, 0.012]} />;
}

function useCloth(it: Item) {
  const cloth = useMemo(() => (it.art ? clothMaterial(it.art.map, it.art.back, it.w, it.h) : null), [it.art, it.w, it.h]);
  const geo = useMemo(() => new THREE.PlaneGeometry(it.w, it.h, 20, 28), [it.w, it.h]);
  return { cloth, geo };
}

function Hanging({ it, rail, hidden, restock, onPick }: { it: Item; rail: RefObject<RailState>; hidden: boolean; restock: RefObject<{ i: number; at: number } | null>; onPick: (i: number) => void }) {
  const pivot = useRef<THREE.Group>(null);
  const shadow = useRef<THREE.Mesh>(null);
  const { cloth, geo } = useCloth(it);
  const s = useRef({ th: 0, om: 0, tw: 0, lift: 0, hover: false, born: -1, landed: false });
  const calm = useMemo(() => reducedMotion(), []);
  // It swings about its middle: a long coat swings slower and less far than a shirt.
  const len = Math.max(0.45, -it.centerY * 1.05), limit = Math.min(0.55, 0.28 / len);

  useFrame(({ clock }, dt) => {
    const g = pivot.current, r = rail.current!;
    if (!g) return;
    const k = Math.min(dt, 0.25), t = clock.elapsedTime, st = s.current;
    const x = it.index * SPACING - r.off;
    // Once its photo is ready it's hung on the rail: lowered from above, a few at a time, and it
    // swings from being let go.
    if (cloth && st.born < 0) st.born = t + (calm ? 0 : Math.min(it.index, 6) * 0.08);
    const since = st.born < 0 ? -1 : t - st.born;
    const hung = calm ? 1 : clamp(since / 0.7, 0, 1);
    if (hung === 1 && !st.landed) { st.landed = true; if (!calm) st.om += it.index % 2 ? 0.7 : -0.7; }
    // Pendulum on the hook: gravity pulls it back, air and the hook damp it, the rail's acceleration
    // pushes it the other way (it lags behind), and a faint draught keeps it alive at rest. Stepped in
    // small fixed slices of the real elapsed time, so it swings at the same speed on a slow phone.
    const draught = calm ? 0 : 0.5 * Math.sin(t * 0.9 + it.index * 1.7) + 0.3 * Math.sin(t * 1.63 + it.index * 0.6);
    for (let left = k; left > 0; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      const a = -(9.8 / len) * Math.sin(st.th) - (calm ? 9 : 2.4) * st.om + r.acc * (0.55 / len) * Math.cos(st.th) + draught * 0.35;
      st.om += a * h;
      st.th = clamp(st.th + st.om * h, -limit, limit);
    }
    // Under the cursor it comes forward a touch, like a hand lifting it off the rail to look.
    st.lift += ((st.hover ? 1 : 0) - st.lift) * (1 - Math.exp(-k / 0.12));
    // Garments turn a little as they travel, those to the side angle towards you like a display,
    // and the showpiece turns gently until you scroll.
    const show = it.index === 0 && !calm ? Math.sin(t * 0.7) * 0.55 * (1 - r.intro) : 0;
    const turn = clamp(r.vel * 0.22, -0.45, 0.45) - clamp(x * 0.3, -0.55, 0.55) + show;
    st.tw += (turn - st.tw) * (1 - Math.exp(-k * 5));
    let scale = 1;
    const rs = restock.current;
    if (rs && rs.i === it.index) { // a fresh one is hung back on the rail
      const p = clamp((performance.now() / 1000 - rs.at) / 0.55, 0, 1);
      scale = 0.6 + 0.4 * (1 - (1 - p) ** 3);
      if (p >= 1) restock.current = null;
    }
    const fall = (1 - hung) ** 3 * 0.5;
    g.position.set(x, RAIL_Y + fall, st.lift * 0.07);
    g.rotation.set(0, st.tw, st.th);
    g.scale.setScalar(scale * (1 + st.lift * 0.015));
    g.visible = !hidden && since >= 0;
    if (shadow.current) {
      shadow.current.position.set(x + Math.sin(st.th) * len, 0.004, 0.05);
      shadow.current.visible = g.visible;
    }
    if (cloth) {
      cloth.u.uTime.value = t;
      cloth.u.uWave.value = 0.005 + Math.min(0.035, Math.abs(r.vel) * 0.02 + Math.abs(st.om) * 0.015);
    }
  });

  const click = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 8) return; // a scroll, not a tap
    e.stopPropagation();
    onPick(it.index);
  };
  const brush = (e: ThreeEvent<PointerEvent>) => { // brushing past with the cursor sets it swinging
    document.body.style.cursor = 'pointer';
    s.current.om += Math.sign(e.nativeEvent.movementX || 1) * 0.5;
    s.current.hover = e.nativeEvent.pointerType === 'mouse';
  };
  const leave = () => {
    document.body.style.cursor = '';
    s.current.hover = false;
  };

  return (
    <>
      <group ref={pivot} rotation-order="ZYX">
        <HangerParts it={it} />
        {cloth && <>
          <mesh geometry={geo} material={cloth.m} position={[it.offX, it.centerY, 0]} onClick={click} onPointerOver={brush} onPointerOut={leave} />
          <mesh geometry={geo} material={cloth.back} position={[it.offX, it.centerY, 0]} />
        </>}
      </group>
      <mesh ref={shadow} material={shadowMat} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[it.w * 1.2, 0.5]} />
      </mesh>
    </>
  );
}

/** Behind the garment in your hand the showroom dims. */
function Dimmer({ hold, it }: { hold: MotionValue<number>; it: Item }) {
  const ref = useRef<THREE.Mesh>(null);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#120f0b', transparent: true, opacity: 0, depthWrite: false }), []);
  useFrame(({ camera, size }) => {
    const m = ref.current!;
    m.position.set(0, 0, -(holdPose(it, size.width, size.height).dist + 0.45));
    camera.localToWorld(m.position);
    m.quaternion.copy(camera.quaternion);
    mat.opacity = 0.45 * clamp(hold.get(), 0, 1);
  });
  return <mesh ref={ref} material={mat} renderOrder={1}><planeGeometry args={[30, 30]} /></mesh>;
}

/** The garment in your hand: off the rail and towards you, turning as you drag; then folded into the bag. */
function Held(p: RackProps & { it: Item }) {
  const { it } = p;
  const outer = useRef<THREE.Group>(null);
  const { cloth, geo } = useCloth(it);
  const v = useMemo(() => ({ from: new THREE.Vector3(), to: new THREE.Vector3(), mouth: new THREE.Vector3(), q: new THREE.Quaternion(), e: new THREE.Euler() }), []);
  useFrame(({ camera, clock, size }) => {
    const g = outer.current;
    if (!g) return;
    const t = Math.max(0, p.hold.get()), c = Math.min(1, t), dp = p.drop.get();
    const pose = holdPose(it, size.width, size.height);
    v.from.set(it.index * SPACING - p.rail.current!.off + it.offX, RAIL_Y + it.centerY, 0);
    v.to.set(pose.x, pose.y, -pose.dist);
    camera.localToWorld(v.to);
    g.position.lerpVectors(v.from, v.to, t);
    g.position.z += Math.sin(Math.PI * c) * 0.18; // off the rail towards you first
    if (dp > 0) {
      const bag = bagPose(size.width, size.height);
      v.mouth.set(0, bag.y + BAG.h / 2 - 0.04 - Math.max(0, dp - 0.65) * 0.5, -bag.z);
      camera.localToWorld(v.mouth);
      g.position.lerpVectors(v.to, v.mouth, smooth(Math.min(1, dp / 0.8)));
      g.position.y += Math.sin(Math.PI * Math.min(1, dp / 0.8)) * 0.07; // a little toss before it drops in
    }
    v.e.set(p.tilt.get() + dp * 0.3, p.spin.get() * (1 - dp), 0);
    g.quaternion.slerpQuaternions(IDENTITY, camera.quaternion, c).multiply(v.q.setFromEuler(v.e));
    g.scale.setScalar(1 - 0.62 * Math.min(1, dp));
    g.visible = dp < 0.999;
    if (cloth) {
      cloth.u.uTime.value = clock.elapsedTime;
      cloth.u.uFold.value = Math.min(1, dp * 1.4);
      cloth.u.uWave.value = 0.008 + Math.min(0.03, Math.abs(p.spin.getVelocity()) * 0.006);
    }
  });
  return (
    <group ref={outer} renderOrder={2}>
      <group position={[-it.offX, -it.centerY, 0]}><HangerParts it={it} /></group>
      {cloth && <>
        <mesh geometry={geo} material={cloth.m} onClick={e => e.stopPropagation()} />
        <mesh geometry={geo} material={cloth.back} />
      </>}
    </group>
  );
}

/** A paper shopping bag with the shop's name: rises to catch the garment, bounces, and goes to your bag. */
function ShoppingBag({ brand, rise, away, squash }: { brand: string; rise: MotionValue<number>; away: MotionValue<number>; squash: MotionValue<number> }) {
  const ref = useRef<THREE.Group>(null);
  const size = useThree(s => s.size);
  // The shop's name is printed in the heading font: wait for it, or the bag would keep a fallback.
  const [font, setFont] = useState(() => document.fonts.check(`700 64px ${DISPLAY_FONT}`));
  useEffect(() => { if (!font) document.fonts.load(`700 64px ${DISPLAY_FONT}`).then(() => setFont(true), () => {}); }, [font]);
  const m = useMemo(() => {
    const kraft = new THREE.MeshStandardMaterial({ color: '#c49a68', roughness: 0.85 });
    const inside = new THREE.MeshStandardMaterial({ color: '#8c6a45', roughness: 0.9 });
    const front = new THREE.MeshStandardMaterial({ map: bagPrint(brand), roughness: 0.85 });
    const cord = new THREE.MeshStandardMaterial({ color: '#a97c4c', roughness: 0.8 });
    return { kraft, inside, cord, frontWall: [kraft, kraft, kraft, kraft, front, inside], backWall: [kraft, kraft, kraft, kraft, inside, kraft] };
  }, [brand, font]); // eslint-disable-line react-hooks/exhaustive-deps
  const handle = useMemo(() => new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.065, 0, 0), new THREE.Vector3(-0.055, 0.075, 0), new THREE.Vector3(0, 0.105, 0),
    new THREE.Vector3(0.055, 0.075, 0), new THREE.Vector3(0.065, 0, 0),
  ]), 24, 0.0045, 6, false), []);
  const v = useMemo(() => ({ pos: new THREE.Vector3(), q: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, -0.42, 0)) }), []);

  useFrame(({ camera, clock }) => {
    const g = ref.current!;
    const r = rise.get(), a = away.get(), sq = squash.get();
    g.visible = r > 0.001;
    if (!g.visible) return;
    const { z, y, vh, vw } = bagPose(size.width, size.height);
    const low = -vh * 0.75; // starts below the screen and rises into view
    v.pos.set(vw * 0.36 * smooth(a), low + (y - low) * r - vh * 0.42 * smooth(a), -z);
    camera.localToWorld(v.pos);
    g.position.copy(v.pos);
    g.quaternion.copy(camera.quaternion).multiply(v.q); // turned a little, so you see it's a real bag
    g.rotateZ(Math.sin(clock.elapsedTime * 3) * 0.015 * (1 - a));
    const s = 1 - 0.75 * smooth(a), wideBy = 1 + (1 - sq) * 0.5;
    g.scale.set(s * wideBy, s * sq, s * wideBy);
  });

  const { w, h, d } = BAG, t = 0.004;
  return (
    <group ref={ref} visible={false} renderOrder={3}>
      <mesh material={m.frontWall} position={[0, 0, d / 2]}><boxGeometry args={[w, h, t]} /></mesh>
      <mesh material={m.backWall} position={[0, 0, -d / 2]}><boxGeometry args={[w, h, t]} /></mesh>
      <mesh material={m.kraft} position={[w / 2, 0, 0]}><boxGeometry args={[t, h, d]} /></mesh>
      <mesh material={m.kraft} position={[-w / 2, 0, 0]}><boxGeometry args={[t, h, d]} /></mesh>
      <mesh material={m.inside} position={[0, -h / 2, 0]}><boxGeometry args={[w, t, d]} /></mesh>
      <mesh geometry={handle} material={m.cord} position={[0, h / 2, d / 2 - 0.006]} />
      <mesh geometry={handle} material={m.cord} position={[0, h / 2, -d / 2 + 0.006]} />
    </group>
  );
}
