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
        background: '#100f0c',
        color: '#edeae3',
        fontFamily: 'sans-serif',
      }}
    >
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 38, fontWeight: 800 }}
      >
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: 14,
            background: '#ef5a29',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
          }}
        >
          {[10, 22, 32, 16].map((h, i) => (
            <div
              key={i}
              style={{
                width: 5,
                height: h,
                borderRadius: 3,
                background: i === 2 ? '#f7c84b' : '#fff',
              }}
            />
          ))}
        </div>
        <div style={{ display: 'flex' }}>
          calling<span style={{ color: '#ef5a29' }}>agex</span>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ fontSize: 68, fontWeight: 800, lineHeight: 1.05, maxWidth: 950 }}>
          AI voice agents that call your customers
        </div>
        <div style={{ fontSize: 32, color: '#a9a496' }}>
          English · Hindi · Hinglish — ₹5 per minute + GST, prepaid
        </div>
      </div>
      <div style={{ fontSize: 24, color: '#a9a496' }}>An ARMEDIAS product</div>
    </div>,
    size,
  );
}
