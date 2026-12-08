import { Globe } from '@/components/Globe'

const REPO = 'https://github.com/cogoods7-ctrl/vanta'
const DMG = `${REPO}/releases/latest/download/Vanta-mac-x64.dmg`
const RELEASES = `${REPO}/releases/latest`

const FEATURES = [
  { n: '01', t: 'Word-synced captions', d: 'Whisper transcribes on your Mac. Bold-pop, karaoke, clean and minimal styles with the current word highlighted.' },
  { n: '02', t: 'Edit by transcript', d: 'Select words, press delete, and the video follows. Fix a mis-heard word with a double-click.' },
  { n: '03', t: 'Pauses & fillers, gone', d: 'Cut dead air and every “um”, “uh” and “you know” in one click, with natural breathing room.' },
  { n: '04', t: 'Auto-reframe', d: 'Turns 16:9 footage into 9:16 that follows the speaker’s face with smooth, camera-like pans.' },
  { n: '05', t: 'Chat editing', d: '“Cut where I say thanks for watching and add karaoke captions.” Common edits are instant.' },
  { n: '06', t: 'Highlight finder', d: 'Scores every sentence for hooks, questions, pace and energy, then suggests the best 15, 30 or 60 seconds.' },
  { n: '07', t: 'Scene search', d: 'Type “close-up of hands” or “sunset over water” and jump straight to the shot.' },
  { n: '08', t: 'A real editor underneath', d: 'Multi-track timeline, trims, splits, speed, text, fades, colour and fast hardware-encoded export.' }
]

const STEPS = [
  { n: '01', t: 'Drop in footage', d: 'Long recordings are fine — Vanta makes light proxies so editing stays smooth on older Macs.' },
  { n: '02', t: 'Let AI do the boring part', d: 'Transcribe, remove pauses, reframe to vertical and add captions in a few clicks or one sentence.' },
  { n: '03', t: 'Export for Reels & TikTok', d: '1080×1920 H.264 at upload-ready bitrates, encoded with your Mac’s hardware encoder.' }
]

function Arrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  )
}

export default function Home() {
  return (
    <main>
      <div className="ticker mono">
        <div className="ticker-track">
          {Array.from({ length: 2 }).map((_, k) => (
            <span key={k}>
              VANTA 0.1 — ON-DEVICE AI VIDEO EDITOR FOR MACOS &nbsp;·&nbsp; NO UPLOADS &nbsp;·&nbsp; NO SUBSCRIPTION &nbsp;·&nbsp; WORKS OFFLINE &nbsp;·&nbsp;
              BUILT FOR REELS & TIKTOK &nbsp;·&nbsp; RUNS ON MACOS 12 MONTEREY AND LATER &nbsp;·&nbsp;&nbsp;
            </span>
          ))}
        </div>
      </div>

      <section className="hero">
        <header className="nav">
          <a href="#" className="logo">
            <span className="logo-dot" />
            VANTA
          </a>
          <nav className="nav-links mono">
            <a href="#features">Features</a>
            <a href="#how">How it works</a>
            <a href="#private">Privacy</a>
            <a href="#download">Download</a>
          </nav>
          <a className="pill pill-light small mono" href={DMG}>Download for Mac</a>
        </header>

        <Globe />

        <div className="hero-copy">
          <p className="eyebrow mono">AI video editor · macOS</p>
          <h1>
            Every cut.
            <br />
            None of
            <br />
            the cloud.
          </h1>
          <p className="lede">
            Vanta edits your Reels and TikToks with AI that runs entirely on your Mac — captions, pause removal, auto-reframe, highlights and
            chat editing. Nothing is uploaded. Nothing to subscribe to.
          </p>
          <div className="cta">
            <a className="pill pill-light mono" href={DMG}>
              Download for Mac <Arrow />
            </a>
            <a className="pill pill-ghost mono" href="#features">
              See what it does
            </a>
          </div>
          <p className="fine mono">Free · macOS 12+ · Intel & Apple silicon</p>
        </div>

        <a className="news" href={RELEASES}>
          <div className="news-head mono">
            <span>Latest release</span>
            <span>v0.1.0</span>
          </div>
          <div className="news-body">
            <span>Chat editing, highlight finder and scene search — all on-device.</span>
            <Arrow />
          </div>
        </a>
      </section>

      <section id="features" className="section">
        <div className="section-head">
          <p className="eyebrow mono">Capabilities</p>
          <h2>Everything a short-form editor needs. Nothing it doesn’t.</h2>
        </div>
        <div className="grid">
          {FEATURES.map((f) => (
            <article key={f.n} className="card">
              <span className="mono num">{f.n}</span>
              <h3>{f.t}</h3>
              <p>{f.d}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="private" className="section split">
        <div>
          <p className="eyebrow mono">Private by design</p>
          <h2>Your footage never leaves your Mac.</h2>
          <p className="muted">
            Speech recognition, scene understanding, face tracking and the editing assistant are open models that run on your own processor.
            They download once on first use and then work offline. No accounts, no API keys, no per-minute pricing.
          </p>
        </div>
        <dl className="stats">
          <div>
            <dt className="mono">Uploaded</dt>
            <dd>0 bytes</dd>
          </div>
          <div>
            <dt className="mono">On-device models</dt>
            <dd>4</dd>
          </div>
          <div>
            <dt className="mono">Runs on</dt>
            <dd>macOS 12+</dd>
          </div>
          <div>
            <dt className="mono">Tuned for</dt>
            <dd>8 GB Macs</dd>
          </div>
        </dl>
      </section>

      <section id="how" className="section">
        <div className="section-head">
          <p className="eyebrow mono">How it works</p>
          <h2>From raw footage to posted in minutes.</h2>
        </div>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n}>
              <span className="mono num">{s.n}</span>
              <h3>{s.t}</h3>
              <p>{s.d}</p>
            </li>
          ))}
        </ol>
      </section>

      <section id="download" className="section final">
        <div className="final-glow" aria-hidden />
        <p className="eyebrow mono">Download</p>
        <h2>Start cutting.</h2>
        <div className="cta center">
          <a className="pill pill-light mono" href={DMG}>
            Download Vanta for Mac <Arrow />
          </a>
          <a className="pill pill-ghost mono" href={RELEASES}>
            Release notes
          </a>
        </div>
        <p className="fine mono">
          First launch: right-click Vanta in Applications and choose Open (the app isn’t notarized by Apple).
        </p>
      </section>

      <footer className="footer mono">
        <span>© {new Date().getFullYear()} Vanta</span>
        <span>Made for creators who’d rather post than wait for uploads.</span>
        <a href={REPO}>Source</a>
      </footer>
    </main>
  )
}
