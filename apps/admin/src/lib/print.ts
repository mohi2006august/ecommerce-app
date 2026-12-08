// Printing a receipt or a sheet of labels: the screen hides, the print root shows, and the page size
// is set for this one print (80 mm receipt roll, 50 x 25 mm label roll, or A4 sticker sheet).
export function printWith(pageCss: string) {
  const style = document.createElement('style');
  style.textContent = `@media print { @page { ${pageCss} } }`;
  document.head.append(style);
  // Give React a frame to render the print root before the dialog freezes the page.
  addEventListener('afterprint', () => style.remove(), { once: true });
  requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
}
