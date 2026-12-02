import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Sans } from 'next/font/google';
import './theme.css';
import './tracks.css';
import { AuthProvider } from './_lib/auth';
import { PlayerProvider } from './_lib/player';
import { UploadProvider } from './_lib/uploads';
import { THEME_INIT_SCRIPT } from './_ui/theme';

const ibmSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600'],
  variable: '--font-ibm-sans',
  display: 'swap',
});

// Private, invite-only app: keep it out of search engines.
export const metadata: Metadata = {
  title: 'Tracks',
  description: 'Private track sharing for invited collaborators.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#eef3fa' },
    { media: '(prefers-color-scheme: dark)', color: '#0a1628' },
  ],
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={ibmSans.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <AuthProvider>
          <PlayerProvider>
            <UploadProvider>{children}</UploadProvider>
          </PlayerProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
