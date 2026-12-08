// Razorpay asks every live store for terms, refunds, privacy and contact pages. These are starting
// points: the shop owner should replace them with their own before taking real payments.
import { shop, useStore } from '../lib/store';

export function Policies() {
  const s = useStore(shop);
  const name = s?.name ?? 'This shop';
  return (
    <main className="page">
      <header className="head">
        <h1 className="title">Policies</h1>
        <p className="lede">How ordering, refunds and your data work at {name}.</p>
      </header>
      {import.meta.env.DEV && <p className="callout">Sample text. Replace it with your shop’s own policies before going live.</p>}
      <div className="prose">
        <h2>Ordering and pickup</h2>
        <p>You pay online and collect your order at the shop counter. We hold your items for 15 minutes while you pay. Once paid, we pack your order and let you know when it’s ready. Bring your order number.</p>
        <h2>Cancellations and refunds</h2>
        <p>You can cancel any order that hasn’t been packed yet, from the Orders tab. Paid orders are refunded in full to the way you paid, usually within 5 to 7 working days. Items bought online can be returned at the counter with the invoice, subject to the shop’s return rules.</p>
        <h2>Payments</h2>
        <p>Payments are processed by Razorpay. We never see or store your card, UPI or bank details.</p>
        <h2>Your data</h2>
        <p>We keep your phone number and name to identify your orders and send you order updates. We don’t sell your data or use it for advertising. Ask at the counter to have your account deleted; invoices are kept as tax law requires.</p>
        <h2>Prices and tax</h2>
        <p>All prices are in rupees and include GST. Your invoice shows the tax breakup.</p>
        <h2>Contact</h2>
        <p>{name}{s?.address ? `, ${s.address}` : ''}. Visit the counter or reply to any order message.</p>
      </div>
    </main>
  );
}
