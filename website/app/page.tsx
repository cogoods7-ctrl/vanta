import { Globe } from '@/components/Globe'

const REPO = 'https://github.com/cogoods7-ctrl/vanta'
const DMG = `${REPO}/releases/latest/download/Vanta-mac-x64.dmg`
const RELEASES = `${REPO}/releases`
const VERSION = '0.4'

const EDITOR = [
  {
    t: 'A real timeline',
    d: 'Unlimited tracks, magnetic main track, ripple, roll, slip, slide and razor tools, markers, groups, and audio you can detach for J and L cuts.',
    tags: ['Ripple', 'Roll', 'Slip', 'Slide', 'Razor', 'Markers']
  },
  {
    t: 'Keyframes & motion',
    d: 'Animate position, scale, rotation, opacity and volume with easing. Speed ramps, freeze frames, reverse and stabilise in a click.',
    tags: ['Keyframes', 'Speed ramps', 'Freeze', 'Reverse']
  },
  {
    t: 'Colour grading',
    d: 'Exposure, temperature, colour wheels, curves, HSL, LUTs and ten built-in looks. Match one shot to another automatically.',
    tags: ['Wheels', 'Curves', 'HSL', '.cube LUTs']
  },
  {
    t: 'Sound that’s ready to post',
    d: 'Remove background noise, enhance voices, duck music under speech and hit −14 LUFS for every platform. Record voiceovers in the app.',
    tags: ['Denoise', 'Ducking', 'Loudness', 'Voiceover']
  },
  {
    t: 'Text, graphics & effects',
    d: 'Animated titles, templates, shapes and stickers. Twenty transitions, green screen, masks, blend modes and adjustment layers.',
    tags: ['Templates', 'Green screen', 'Masks', 'Transitions']
  }
]

const AI = [
  { t: 'Word-synced captions', d: 'Whisper transcribes on your Mac — and translates to English. Key words coloured. Export SRT or VTT too.' },
  { t: 'Edit by transcript', d: 'Select words and press delete — the video follows. Fix a mis-heard word with a double-click.' },
  { t: 'Pauses & fillers', d: 'Cut dead air and every “um” and “uh” in one click, leaving natural breathing room.' },
  { t: 'Auto-reframe', d: 'Turns wide footage into vertical video that follows the speaker’s face with smooth pans.' },
  { t: 'Chat editing', d: '“Cut the first three seconds and add karaoke captions.” It also suggests hooks, titles and hashtags.' },
  { t: 'Highlights & search', d: 'Find the best 15, 30 or 60 seconds, or type “close-up of hands” to jump to the shot.' },
  { t: 'Long video → Reels', d: 'Turn a podcast or vlog into several vertical, captioned Reels that follow the speaker, exported in one go.' },
  { t: 'Background blur & removal', d: 'Finds the person in every frame, then blurs, dims, recolours or removes what’s behind them.' },
  { t: 'Zooms, emoji & beat sync', d: 'Punch-in zooms on key lines, emoji on matching words, and cuts that land on the music’s beat.' }
]

const FAQ = [
  {
    q: 'Is it really free?',
    a: 'Yes. There’s no account, subscription or watermark. The AI models are open and run on your own Mac, so there are no per-minute costs to pass on.'
  },
  {
    q: 'Does anything get uploaded?',
    a: 'No. Your footage, transcripts and projects stay on your Mac. The only downloads are the AI models, once, the first time you use each feature.'
  },
  {
    q: 'Will it run on my Mac?',
    a: 'Vanta needs macOS 12 Monterey or later and runs on Intel and Apple silicon Macs. It’s tuned for 8 GB machines: large or 4K files get a lighter editing copy so playback stays smooth.'
  },
  {
    q: 'Why does macOS warn me the first time?',
    a: 'Vanta isn’t signed with a paid Apple developer certificate. Right-click Vanta in Applications and choose Open, then Open again. You only do this once.'
  },
  {
    q: 'What can I export?',
    a: 'MP4 (H.264 or HEVC), ProRes, GIF, audio only and still frames, up to 4K and 60 fps — plus extra 1:1, 4:5 or 16:9 versions of the same edit in one go.'
  },
  {
    q: 'Does it generate video or images?',
    a: 'No. Vanta’s AI only helps you edit what you filmed: it listens, watches and cuts. It never makes footage up.'
  }
]

function Arrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  )
}

function Apple() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.1 1-4 2.4-1.7 3-.4 7.4 1.2 9.8.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.1-.8 1.5 0 1.9.8 3.2.8 1.3 0 2.1-1.2 2.9-2.4.9-1.4 1.3-2.7 1.3-2.8-.1 0-2.4-.9-2.4-3.9zM14 5.3c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1 .1 2.1-.6 2.8-1.4z" />
    </svg>
  )
}

export default function Home() {
  return (
    <>
      <header className="nav">
        <div className="container nav-inner">
          <a href="#top" className="logo" aria-label="Vanta home">
            <span className="logo-dot" />
            VANTA
          </a>
          <nav className="nav-links" aria-label="Sections">
            <a href="#editor">Editor</a>
            <a href="#ai">AI</a>
            <a href="#private">Privacy</a>
            <a href="#faq">FAQ</a>
            <a href={RELEASES}>Changelog</a>
          </nav>
          <a className="pill pill-light pill-sm" href={DMG}>
            <Apple /> Download
          </a>
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <Globe />
          <div className="container hero-inner">
            <a className="badge" href={RELEASES}>
              <span className="badge-dot" />
              <span>New in {VERSION}: Reels from long videos, background blur & beat sync</span>
              <Arrow />
            </a>
            <h1>
              Every cut.
              <br />
              None of the cloud.
            </h1>
            <p className="lede">
              A complete video editor for Reels and TikTok, with AI that runs entirely on your Mac. Nothing is uploaded. Nothing to subscribe to.
            </p>
            <div className="cta">
              <a className="pill pill-light" href={DMG}>
                <Apple /> Download for Mac
              </a>
              <a className="pill pill-ghost" href="#editor">
                See what it does <Arrow />
              </a>
            </div>
            <p className="meta mono">Free · macOS 12+ · Intel & Apple silicon</p>
          </div>
        </section>

        <section className="shot-wrap container" aria-label="The Vanta editor">
          <div className="shot-glow" aria-hidden />
          <figure className="window">
            <div className="window-bar" aria-hidden>
              <span />
              <span />
              <span />
              <em>Vanta</em>
            </div>
            <img src="/editor.webp" width={2880} height={1746} alt="The Vanta editor: a vertical video with a title and lower third, a multi-track timeline with transitions and markers, and colour wheels in the inspector." />
          </figure>
        </section>

        <section className="container strip" aria-label="At a glance">
          <div><b>0 bytes</b><span>uploaded</span></div>
          <div><b>20</b><span>transitions</span></div>
          <div><b>10</b><span>colour looks</span></div>
          <div><b>4K · 60</b><span>fps export</span></div>
        </section>

        <section id="editor" className="section container">
          <div className="section-head">
            <p className="eyebrow mono">The editor</p>
            <h2>Everything you’d expect from a pro editor.</h2>
            <p className="sub">Built for vertical video first, but at home with long recordings and 4K footage.</p>
          </div>
          <div className="bento">
            {EDITOR.map((f, i) => (
              <article key={f.t} className={`card card-${i}`}>
                <h3>{f.t}</h3>
                <p>{f.d}</p>
                <ul className="tags">
                  {f.tags.map((t) => <li key={t}>{t}</li>)}
                </ul>
              </article>
            ))}
            <article className="card card-export">
              <div>
                <h3>Export for every feed</h3>
                <p>Presets for Reels, TikTok, YouTube, 4K, ProRes and GIF. Make square and landscape versions of the same edit at once, in the background while you keep working.</p>
              </div>
              <img src="/export.webp" width={1286} height={1252} alt="The export dialog with presets for Reels, YouTube, 4K, 60 fps, ProRes, GIF, audio only and still frames." loading="lazy" />
            </article>
          </div>
        </section>

        <section id="ai" className="section container">
          <div className="section-head">
            <p className="eyebrow mono">On-device AI</p>
            <h2>AI that does the boring part.</h2>
            <p className="sub">Open models that run on your Mac’s own processor. They download once, then work offline.</p>
          </div>
          <div className="ai-grid">
            {AI.map((f, i) => (
              <article key={f.t} className="ai-item">
                <span className="mono num">{String(i + 1).padStart(2, '0')}</span>
                <h3>{f.t}</h3>
                <p>{f.d}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="private" className="section container split">
          <div>
            <p className="eyebrow mono">Private by design</p>
            <h2>Your footage never leaves your Mac.</h2>
            <p className="sub">
              Speech recognition, face tracking, scene search and the editing assistant all run locally. No accounts, no API keys, no per-minute
              pricing — and it keeps working on a plane.
            </p>
          </div>
          <dl className="specs">
            <div><dt className="mono">Uploads</dt><dd>None</dd></div>
            <div><dt className="mono">Account</dt><dd>Not needed</dd></div>
            <div><dt className="mono">Runs on</dt><dd>macOS 12+</dd></div>
            <div><dt className="mono">Tuned for</dt><dd>8 GB Macs</dd></div>
          </dl>
        </section>

        <section id="faq" className="section container faq-wrap">
          <div className="section-head">
            <p className="eyebrow mono">FAQ</p>
            <h2>Questions.</h2>
          </div>
          <div className="faq">
            {FAQ.map((f) => (
              <details key={f.q}>
                <summary>
                  {f.q}
                  <span className="plus" aria-hidden />
                </summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section id="download" className="final">
          <div className="final-glow" aria-hidden />
          <div className="container">
            <p className="eyebrow mono">Download</p>
            <h2>Start cutting.</h2>
            <div className="cta center">
              <a className="pill pill-light" href={DMG}>
                <Apple /> Download Vanta for Mac
              </a>
              <a className="pill pill-ghost" href={RELEASES}>
                Release notes
              </a>
            </div>
            <ol className="install">
              <li><span className="mono">1</span><p>Open the downloaded DMG and drag Vanta into Applications.</p></li>
              <li><span className="mono">2</span><p>The first time, right-click Vanta and choose <b>Open</b>, then <b>Open</b> again.</p></li>
              <li><span className="mono">3</span><p>Drop in a video. That’s it.</p></li>
            </ol>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="container footer-inner">
          <a href="#top" className="logo small">
            <span className="logo-dot" />
            VANTA
          </a>
          <span className="muted">An AI video editor that runs on your Mac.</span>
          <nav>
            <a href={RELEASES}>Releases</a>
            <a href={REPO}>Source</a>
          </nav>
        </div>
      </footer>
    </>
  )
}
