// About the shop: what the owner wrote in the staff app (Settings → Online store information), plus
// how ordering online works here. Parts the owner hasn't filled in are left out, never made up.
import { navigate } from '../lib/router';
import { shop, useStore } from '../lib/store';

export function About() {
  const s = useStore(shop);
  const info = s?.info ?? {};
  const name = s?.name ?? 'This shop';
  const map = s?.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, ${s.address}`)}` : null;
  const empty = !info.about && !info.hours && !info.phone && !info.returns;
  return (
    <main className="page about">
      <header className="head">
        <p className="kicker">About</p>
        <h1 className="title">{name}</h1>
        {info.tagline && <p className="lede">{info.tagline}</p>}
      </header>
      {import.meta.env.DEV && empty && <p className="callout">Add your shop’s story, hours and return rules in the staff app: Settings → Online store information.</p>}

      {info.about && <section className="about-story">{info.about.split('\n').filter(Boolean).map((p, i) => <p key={i}>{p}</p>)}</section>}

      <div className="about-grid">
        {(s?.address || info.hours || info.phone) && (
          <section className="about-card">
            <h2>Visit us</h2>
            {s?.address && <p>{s.address}</p>}
            {info.hours && <p><span className="muted">Open</span> {info.hours}</p>}
            <p className="about-actions">
              {info.phone && <a className="btn quiet" href={`tel:${info.phone.replace(/[^\d+]/g, '')}`}>Call {info.phone}</a>}
              {map && <a className="btn quiet" href={map} target="_blank" rel="noopener noreferrer">Directions</a>}
            </p>
          </section>
        )}
        <section className="about-card">
          <h2>Order online, pick up here</h2>
          <ol className="about-steps">
            <li><strong>Choose</strong> on the rail. Every piece of a look is priced on its own, so buy one or the whole outfit.</li>
            <li><strong>Pay online.</strong> We hold your items while you pay.</li>
            <li><strong>Pick it up</strong> at the counter with your order number.</li>
          </ol>
          {info.pickup && <p>{info.pickup}</p>}
        </section>
        <section className="about-card">
          <h2>Returns and exchanges</h2>
          <p>{info.returns || 'Ask at the counter about returns and exchanges. Bring your invoice.'}</p>
          <button className="link" onClick={() => navigate('/policies')}>Ordering, refunds and privacy</button>
        </section>
        <section className="about-card">
          <h2>Prices</h2>
          <p>All prices are in rupees and include GST. Your invoice shows the tax.</p>
        </section>
      </div>
    </main>
  );
}
