// Sharing a product: the phone's share sheet (WhatsApp, Instagram, SMS…) where there is one,
// otherwise the link is copied. The link opens the store with that product in hand.
import type { Product } from './api';
import { haptic } from './motion';
import { toast } from './store';

export async function shareProduct(p: Product, shopName: string) {
  const url = `${location.origin}/p/${encodeURIComponent(p.slug)}`;
  haptic(6);
  if (navigator.share) {
    try { await navigator.share({ title: p.name, text: `${p.name} at ${shopName}`, url }); } catch { /* closed the sheet */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied. Paste it anywhere to share.');
  } catch {
    prompt('Copy this link:', url);
  }
}
