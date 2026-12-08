// On-device models. All are downloaded once from Hugging Face on first use and cached locally.
export const WHISPER_MODEL = {
  repo: 'onnx-community/whisper-base_timestamped',
  label: 'Whisper Base (speech → text)',
  sizeMB: 80
}

export const CLIP_MODEL = {
  repo: 'Xenova/clip-vit-base-patch32',
  label: 'CLIP ViT-B/32 (scene search)',
  sizeMB: 150
}
