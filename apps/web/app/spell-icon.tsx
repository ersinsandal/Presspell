export function SpellIcon({ className = '' }: { className?: string }) {
  return <svg className={`spell-icon ${className}`} viewBox="0 0 32 32" fill="none" aria-hidden="true"><circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeWidth="1.2" opacity=".4"/><path d="M10 21.5 21.5 10M19.2 9.3l3.5 3.5M11.9 8.2v3.4M10.2 9.9h3.4M23 18.6v3.8M21.1 20.5h3.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><path d="M8 18h.01M23.8 8.1h.01" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/></svg>;
}
