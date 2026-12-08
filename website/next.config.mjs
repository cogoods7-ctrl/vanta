/** @type {import('next').NextConfig} */
const nextConfig = {
  // Fully static site: served from Vercel's CDN, no server needed.
  output: 'export',
  images: { unoptimized: true },
  trailingSlash: true
}
export default nextConfig
