import type { Metadata, Viewport } from 'next';
import './styles.css';
import { ServiceWorker } from './service-worker';

export const metadata: Metadata = {
  title: 'Presspell',
  description: 'Tek haber. Tüm platformlar.',
  manifest: '/manifest.webmanifest'
};
export const viewport: Viewport = { themeColor: '#4f46e5', width: 'device-width', initialScale: 1 };
export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="tr"><body>{children}<ServiceWorker /></body></html>;
}
