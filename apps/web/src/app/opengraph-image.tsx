import { ImageResponse } from 'next/og';

export const alt = 'Calling Agex: AI voice calling agents for Indian businesses';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/** Default social preview image for every page. */
export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '72px',
        background: '#0b1020',
        color: '#e5e7eb',
        fontFamily: 'sans-serif',
      }}
    >
      <div style={{ fontSize: 34, fontWeight: 800, color: '#818cf8' }}>Calling Agex</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ fontSize: 68, fontWeight: 800, lineHeight: 1.05, maxWidth: 950 }}>
          AI voice agents that call your customers
        </div>
        <div style={{ fontSize: 32, color: '#9ca3af' }}>
          English · Hindi · Hinglish — ₹5 per minute + GST, prepaid
        </div>
      </div>
      <div style={{ fontSize: 24, color: '#9ca3af' }}>An ARMEDIAS product</div>
    </div>,
    size,
  );
}
