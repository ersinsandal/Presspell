'use client';
import { useEffect } from 'react';

export function ServiceWorker() {
  useEffect(() => {
    if ('serviceWorker' in navigator && window.isSecureContext) {
      void navigator.serviceWorker.register('/sw.js').catch(() => { /* The online app remains usable without offline shell. */ });
    }
  }, []);
  return null;
}
