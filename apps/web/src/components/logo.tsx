/**
 * The Calling Agex logo: a rounded square with a voice wave (the agent speaking), and the name.
 * Placeholder until a designed logo exists; colours come from the theme tokens.
 */
export function LogoMark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="#ef5a29" />
      <rect x="6.5" y="13" width="3.2" height="6" rx="1.6" fill="#fff" />
      <rect x="11.6" y="9" width="3.2" height="14" rx="1.6" fill="#fff" />
      <rect x="16.7" y="6" width="3.2" height="20" rx="1.6" fill="#f7c84b" />
      <rect x="21.8" y="11" width="3.2" height="10" rx="1.6" fill="#fff" />
    </svg>
  );
}

export function Logo({ size = 26, className = '' }: { size?: number; className?: string }) {
  return (
    <span className={`logo ${className}`.trim()} style={{ fontSize: size * 0.72 }}>
      <LogoMark size={size} />
      <span>
        calling<span className="logo-accent">agex</span>
      </span>
    </span>
  );
}
