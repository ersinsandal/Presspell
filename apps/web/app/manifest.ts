import type { MetadataRoute } from 'next';
export default function manifest(): MetadataRoute.Manifest {
  return { name: 'Presspell', short_name: 'Presspell', description: 'Tek haber. Tüm platformlar.', start_url: '/inbox', display: 'standalone', background_color: '#f7f8fc', theme_color: '#4f46e5', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }] };
}
