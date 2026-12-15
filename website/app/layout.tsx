import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import './globals.css'

const inter = localFont({
  src: [
    { path: '../fonts/Inter_400Regular.ttf', weight: '400' },
    { path: '../fonts/Inter_700Bold.ttf', weight: '700' },
    { path: '../fonts/Inter_900Black.ttf', weight: '900' }
  ],
  variable: '--font-sans',
  display: 'swap'
})

// Vercel sets the production domain at build time; link previews need absolute image URLs.
const SITE = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000'

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: 'Vanta — AI video editor that runs on your Mac',
  description:
    'A complete video editor for Reels and TikTok with on-device AI: keyframes, transitions, colour grading, word-synced captions, pause removal and auto-reframe. No uploads, no subscription.',
  openGraph: {
    title: 'Vanta — every cut, none of the cloud',
    description: 'A complete video editor for Reels and TikTok, with AI that runs entirely on your Mac.',
    images: [{ url: '/og.png', width: 1200, height: 630, alt: 'Vanta — Every cut. None of the cloud.' }],
    type: 'website'
  },
  twitter: { card: 'summary_large_image', images: ['/og.png'] }
}

export const viewport: Viewport = { themeColor: '#000000' }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>{children}</body>
    </html>
  )
}
