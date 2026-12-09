// Liquid Glass, the refraction part. A displacement map that is neutral in the middle and pushes the
// backdrop outwards towards every edge, so what's underneath bends at the rim of the glass the way it
// does through a real lens. Only Chromium can use an SVG filter as a backdrop filter, so it's switched on
// (the "lg-refract" class) only there; everywhere else the glass is the plain blur, rim and glow in CSS.
import { useEffect } from 'react';

// Red carries the horizontal shift, green the vertical; mid-grey (128) means "don't move".
const MAP = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100' viewBox='0 0 200 100' preserveAspectRatio='none'>
<defs>
<linearGradient id='x' x1='0' x2='1' y1='0' y2='0'><stop offset='0' stop-color='#000'/><stop offset='0.14' stop-color='#800000'/><stop offset='0.86' stop-color='#800000'/><stop offset='1' stop-color='#f00'/></linearGradient>
<linearGradient id='y' x1='0' x2='0' y1='0' y2='1'><stop offset='0' stop-color='#000'/><stop offset='0.3' stop-color='#008000'/><stop offset='0.7' stop-color='#008000'/><stop offset='1' stop-color='#0f0'/></linearGradient>
</defs>
<rect width='200' height='100' fill='url(#x)'/>
<rect width='200' height='100' fill='url(#y)' style='mix-blend-mode:screen'/>
</svg>`)}`;

export function GlassFilter() {
  useEffect(() => {
    const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands ?? [];
    const chromium = brands.some(b => /Chromium/.test(b.brand));
    if (chromium && CSS.supports('backdrop-filter', 'url(#lg-refract) blur(1px)') && !matchMedia('(prefers-reduced-transparency: reduce)').matches) {
      document.documentElement.classList.add('lg-refract');
    }
  }, []);
  return (
    <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
      <filter id="lg-refract" x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feImage href={MAP} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map" />
        <feDisplacementMap in="SourceGraphic" in2="map" scale="26" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </svg>
  );
}
