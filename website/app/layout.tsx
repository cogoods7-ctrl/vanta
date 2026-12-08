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

export const metadata: Metadata = {
  title: 'Vanta — AI video editor that runs on your Mac',
  description:
    'Vanta is a desktop video editor for Reels and TikTok with on-device AI: word-synced captions, pause and filler removal, auto-reframe, highlights, scene search and chat editing. No uploads, no subscription.',
  openGraph: {
    title: 'Vanta — every cut, none of the cloud',
    description: 'An AI video editor for Reels and TikTok that runs entirely on your Mac.'
  }
}

export const viewport: Viewport = { themeColor: '#000000' }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>{children}</body>
    </html>
  )
}
