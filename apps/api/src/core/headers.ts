// Security headers for the pages of the store and the staff app, in one place: the server sends them
// with every page it serves (modules/web.ts, Fly), and the Vercel build writes the same list into its
// routing table (scripts/vercel-build.mjs). Plain TypeScript with no imports, so Node can load it as is.
//
// The content security policy allows scripts only from this site and Razorpay's checkout (the only code
// we load from elsewhere), Razorpay's frames and calls for paying, and nothing else: no inline scripts,
// no plugins, no other site may frame the shop, forms post only here or to Razorpay. Inline styles stay
// allowed (React and the animation library set them, and Razorpay's checkout adds its own).

const RAZORPAY = 'https://checkout.razorpay.com https://*.razorpay.com';

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' ${RAZORPAY}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${RAZORPAY}`,
  "font-src 'self' data:",
  `connect-src 'self' ${RAZORPAY}`,
  `frame-src ${RAZORPAY}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self' ${RAZORPAY}`,
  "frame-ancestors 'self'",
  'upgrade-insecure-requests',
].join('; ');

/** Device features: the camera for product photos, motion sensors for the 3D tilt; nothing else. */
export const PERMISSIONS_POLICY = [
  'camera=(self)', 'microphone=()', 'geolocation=()', 'accelerometer=(self)', 'gyroscope=(self)', 'magnetometer=()',
  'usb=()', 'serial=()', 'bluetooth=()', 'browsing-topics=()', 'payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")',
].join(', ');

export const PAGE_HEADERS: Record<string, string> = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'permissions-policy': PERMISSIONS_POLICY,
  'cross-origin-opener-policy': 'same-origin-allow-popups', // Razorpay may open a popup for UPI or 3-D Secure
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'SAMEORIGIN',
};
