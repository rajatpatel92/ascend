import type { Metadata, Viewport } from 'next';
import { Inter, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
import Providers from '@/components/Providers';
import InactivityManager from '@/components/InactivityManager';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-sans',
});

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700', '800'],
  variable: '--font-display',
});

export const metadata: Metadata = {
  title: 'Ascend',
  description: 'Track your investments',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.png', type: 'image/png', sizes: '512x512' },
    ],
    shortcut: '/favicon.ico',
    apple: { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Ascend',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f8fafc' },
    { media: '(prefers-color-scheme: dark)', color: '#09090b' },
  ],
};

const themeInitScript = `(function(){try{var r=document.documentElement;var d=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;var rm=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;var v2Raw=localStorage.getItem('ascend_theme_v2');var v2=v2Raw?JSON.parse(v2Raw):null;var leg=localStorage.getItem('theme');var mode=(v2&&(v2.mode==='system'||v2.mode==='light'||v2.mode==='dark'))?v2.mode:(leg==='light'||leg==='dark'?leg:'system');var pol=mode==='system'?(d?'dark':'light'):mode;var pid=v2?(mode==='system'?(d?v2.darkPresetId:v2.lightPresetId):v2.activeThemeId):(pol==='dark'?'obsidian-carbon':'daylight-slate');if(pid)r.setAttribute('data-theme-preset',String(pid).replace(/[^a-z0-9_-]/gi,''));r.setAttribute('data-theme',pol);if(v2&&v2.font)r.setAttribute('data-font',String(v2.font).replace(/[^a-z]/g,''));if(v2&&v2.density)r.setAttribute('data-density',String(v2.density).replace(/[^a-z]/g,''));var mot=v2&&(v2.motion==='system'||v2.motion==='standard'||v2.motion==='reduced')?v2.motion:'system';var resMot=mot==='reduced'?'reduced':(mot==='standard'?'standard':(rm?'reduced':'standard'));r.setAttribute('data-motion',resMot);var cRaw=localStorage.getItem('ascend_theme_vars_v2');var c=cRaw?JSON.parse(cRaw):null;var tc=pol==='dark'?'#09090b':'#f8fafc';if(c&&c.polarity===pol&&c.vars&&typeof c.vars==='object'){var re=/^#[0-9a-fA-F]{6}$|^rgba?\\([0-9.,\\s]+\\)$|^\\d+px$/;var ks=Object.keys(c.vars);for(var i=0;i<ks.length;i++){var k=ks[i],val=c.vars[k];if(k.indexOf('--')===0&&typeof val==='string'&&re.test(val)){r.style.setProperty(k,val);}}if(typeof c.themeColor==='string'&&/^#[0-9a-fA-F]{6}$/.test(c.themeColor))tc=c.themeColor;}var cm=document.querySelector('meta[name="color-scheme"]');if(cm)cm.setAttribute('content',mode==='system'?'light dark':pol);var ms=document.querySelectorAll('meta[name="theme-color"]');for(var j=0;j<ms.length;j++){ms[j].setAttribute('content',tc);}}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${plusJakartaSans.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className={inter.className}>
        <Providers>
          <InactivityManager />
          {children}
        </Providers>
      </body>
    </html>
  );
}
