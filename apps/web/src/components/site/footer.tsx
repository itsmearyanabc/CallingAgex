import Link from 'next/link';
import { Logo } from '../logo';

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-container site-footer-grid">
        <div>
          <div className="site-logo">
            <Logo size={26} />
          </div>
          <p className="small muted">
            AI voice calling for Indian businesses. An ARMEDIAS product.
          </p>
        </div>
        <nav aria-label="Product" className="stack small">
          <strong>Product</strong>
          <Link href="/features">Features</Link>
          <Link href="/pricing">Pricing</Link>
          <Link href="/use-cases">Use cases</Link>
          <Link href="/docs">API docs</Link>
          <Link href="/hi">हिंदी में</Link>
        </nav>
        <nav aria-label="Company" className="stack small">
          <strong>Company</strong>
          <Link href="/blog">Blog</Link>
          <Link href="/contact">Contact sales</Link>
          <Link href="/login">Sign in</Link>
        </nav>
        <nav aria-label="Legal" className="stack small">
          <strong>Legal</strong>
          <Link href="/legal/terms">Terms</Link>
          <Link href="/legal/privacy">Privacy</Link>
          <Link href="/legal/acceptable-use">Acceptable use</Link>
          <Link href="/legal/refunds">Refunds</Link>
        </nav>
      </div>
      <div className="site-container small muted" style={{ paddingTop: '1rem' }}>
        © {new Date().getFullYear()} ARMEDIAS. Prices exclude 18% GST unless stated.
      </div>
    </footer>
  );
}
