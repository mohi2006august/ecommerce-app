// Hand-drawn 24px stroke icons (no icon font, nothing generic).
const base = { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

export const ShelfIcon = () => (
  <svg {...base}><path d="M3 20h18M3 12h18M5 12V5h5v7M13 12V8h6v4M6 20v-5h4v5M14 20v-6h4v6" /></svg>
);
export const ReceiptIcon = () => (
  <svg {...base}><path d="M6 3h12v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 21zM9 8h6M9 12h6M9 16h3" /></svg>
);
export const BagIcon = () => (
  <svg {...base}><path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2" /></svg>
);
export const SearchIcon = () => (
  <svg {...base} width={18} height={18}><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></svg>
);
export const CloseIcon = () => (
  <svg {...base} width={18} height={18}><path d="M6 6l12 12M18 6 6 18" /></svg>
);
export const ShareIcon = () => (
  <svg {...base} width={18} height={18}><path d="M12 15V3M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></svg>
);
export const TurnIcon = () => (
  <svg {...base} width={16} height={16}><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4" /></svg>
);
