import { useStore } from '../store'
import { addAssetToTimeline, formatTime, importDialog } from '../actions'
import { Icon } from './Icon'
import type { Asset } from '@shared/model'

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
