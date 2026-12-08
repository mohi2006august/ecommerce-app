// EAN-13, the barcode on almost every retail product in India (GS1 India issues 890-prefixed codes).
// The API generates internal EAN-13s for items without one; this turns a code into bars for printing.
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
// The first digit isn't drawn as bars: it picks the L/G pattern of the left half.
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function checkDigit(first12: string) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}

/** The code as a valid EAN-13, or null. A UPC-A (12 digits) is an EAN-13 with a leading 0. */
export function asEan13(code: string) {
  const c = /^\d{12}$/.test(code) ? `0${code}` : code;
  return /^\d{13}$/.test(c) && checkDigit(c) === c[12] ? c : null;
}

/** The 95 modules of the symbol, '1' for a bar: guard, 6 digits, centre guard, 6 digits, guard. */
export function ean13Modules(c: string) {
  const parity = PARITY[Number(c[0])];
  let m = '101';
  for (let i = 1; i <= 6; i++) m += (parity[i - 1] === 'L' ? L : G)[Number(c[i])];
  m += '01010';
  for (let i = 7; i <= 12; i++) m += R[Number(c[i])];
  return `${m}101`;
}
