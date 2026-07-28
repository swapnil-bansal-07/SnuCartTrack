import './globals.css';

export const metadata = {
  metadataBase: new URL('https://snu-carttrack.vercel.app'),
  title: 'SNU CartTrack — live campus cart tracking',
  description:
    'Live positions and arrival times for every golf cart on the Shiv Nadar University campus. Pick your stop and see whether to wait or walk.',
  applicationName: 'SNU CartTrack',
  openGraph: {
    title: 'SNU CartTrack',
    description: 'Live golf cart positions and arrival times across the SNU campus.',
    type: 'website'
  },
  robots: { index: true, follow: true }
};

export const viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#090d13' },
    { media: '(prefers-color-scheme: light)', color: '#e8ebe4' }
  ],
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover'
};

// Applied before first paint so the map never flashes the wrong theme.
const THEME_BOOT = `(function(){try{
var s=localStorage.getItem('ct-theme');
var m=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
document.documentElement.setAttribute('data-theme', s==='dark'||s==='light'?s:m);
}catch(e){document.documentElement.setAttribute('data-theme','dark');}})();`;

export default function RootLayout({ children }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://basemaps.cartocdn.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://tiles.basemaps.cartocdn.com" />
        <link
          href="https://fonts.googleapis.com/css2?family=Familjen+Grotesk:wght@500;600;700&family=Instrument+Sans:wght@400;500;600&family=Azeret+Mono:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
