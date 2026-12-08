// An EAN-13 drawn as SVG: crisp at any size, prints sharp on thermal and laser printers.
import { asEan13, ean13Modules } from '../lib/ean13';

const QUIET_LEFT = 11, QUIET_RIGHT = 7; // blank margins scanners need; the first digit sits in the left one

export function Barcode({ code, height = 50, className }: { code: string; height?: number; className?: string }) {
  const ean = asEan13(code);
  if (!ean) return <span className="bc-plain">{code}</span>;
  const m = ean13Modules(ean);
  const bars = [];
  for (let i = 0; i < m.length;) {
    if (m[i] !== '1') { i++; continue; }
    let j = i;
    while (m[j] === '1') j++;
    const guard = i < 3 || (i >= 45 && i < 50) || i >= 92; // guard bars run longer, between the digit groups
    bars.push(<rect key={i} x={QUIET_LEFT + i} y={0} width={j - i} height={guard ? height + 6 : height} />);
    i = j;
  }
  const y = height + 10;
  return (
    <svg
      className={className ?? 'barcode'} viewBox={`0 0 ${QUIET_LEFT + 95 + QUIET_RIGHT} ${height + 12}`}
      role="img" aria-label={`Barcode ${ean}`} shapeRendering="crispEdges"
    >
      <g fill="currentColor">{bars}</g>
      <g fill="currentColor" fontSize="10" fontFamily="ui-monospace, Consolas, monospace" textAnchor="middle">
        <text x={QUIET_LEFT - 5} y={y}>{ean[0]}</text>
        <text x={QUIET_LEFT + 24} y={y} textLength="38" lengthAdjust="spacing">{ean.slice(1, 7)}</text>
        <text x={QUIET_LEFT + 71} y={y} textLength="38" lengthAdjust="spacing">{ean.slice(7)}</text>
      </g>
    </svg>
  );
}
