import { useStore } from '../store'
import { addAssetToTimeline, addText, formatTime, importDialog } from '../actions'
import { Icon } from './Icon'
import type { Asset } from '@shared/model'
import { DEFAULT_TEXT_STYLE } from '@shared/model'

function AssetCard({ a }: { a: Asset }) {
  const thumb = a.thumbs ? window.vanta.mediaUrl(a.thumbs.path) : null
  const add = (): void => useStore.getState().commit((p) => addAssetToTimeline(p, a))
  return (
    <div
      className="asset"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('vanta/asset', a.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onDoubleClick={add}
      title={`${a.name}\nDouble-click or drag to the timeline`}
    >
      <div
        className={`asset-thumb asset-${a.kind}`}
        style={thumb ? { backgroundImage: `url("${thumb}")`, backgroundSize: `auto 100%`, backgroundPosition: `-${Math.floor((a.thumbs!.count / 3)) * (a.thumbs!.tileWidth * (84 / a.thumbs!.tileHeight))}px 0` } : undefined}
      >
        {a.kind === 'audio' && <Icon name="volume" size={22} />}
        <span className="asset-dur mono">{a.kind === 'image' ? 'IMG' : formatTime(a.duration).slice(0, 5)}</span>
        {a.proxyStatus === 'pending' && <span className="asset-status">optimising…</span>}
        {a.transcript && <span className="asset-flag" title="Transcribed">T</span>}
        <button className="asset-add" title="Add to timeline" onClick={add}><Icon name="plus" size={14} /></button>
      </div>
      <div className="asset-name">{a.name}</div>
    </div>
  )
}

export function MediaPanel() {
  const assets = useStore((s) => s.project.assets)
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Media</h3>
        <button className="btn small" onClick={importDialog}><Icon name="plus" size={14} /> Import</button>
      </div>
      {assets.length === 0 ? (
        <button className="dropzone" onClick={importDialog}>
          <Icon name="media" size={28} />
          <div>Drop videos, audio or images here</div>
          <div className="dim small">or click to browse · MP4, MOV, HEVC, MP3, WAV, PNG…</div>
        </button>
      ) : (
        <div className="asset-grid">{assets.map((a) => <AssetCard key={a.id} a={a} />)}</div>
      )}
    </div>
  )
}

const TEXT_PRESETS = [
  { label: 'Title', content: 'YOUR TITLE', patch: { size: 110, bold: true } },
  { label: 'Subtitle', content: 'Subtitle text', patch: { size: 64, bold: false } },
  { label: 'Label', content: 'LABEL', patch: { size: 56, bold: true, background: '#ffd400', color: '#000000' } },
  { label: 'Hook', content: 'Wait for it…', patch: { size: 88, bold: true, color: '#ffd400' } }
]

export function TextPanel() {
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Text</h3>
      </div>
      <div className="text-presets">
        {TEXT_PRESETS.map((t) => (
          <button
            key={t.label}
            className="text-preset"
            onClick={() => {
              addText(t.content)
              const st = useStore.getState()
              const id = st.selection[0]
              st.updateClip(id, (c) => ({ text: { content: t.content, style: { ...DEFAULT_TEXT_STYLE, ...c.text!.style, ...t.patch } } }))
            }}
          >
            <span style={{ fontWeight: t.patch.bold ? 800 : 500, color: t.patch.color ?? '#fff', background: t.patch.background ?? 'transparent', padding: '0 6px' }}>{t.label}</span>
          </button>
        ))}
      </div>
      <p className="dim small">Text is added at the playhead. Select it on the timeline to edit content, font and position in the inspector.</p>
    </div>
  )
}
