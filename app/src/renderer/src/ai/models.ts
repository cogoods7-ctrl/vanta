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

// SmolLM2 1.7B at 4-bit (1.4 GB): of the models tested it best rewrites free-form requests into
// editor commands while fitting in WebAssembly's 4 GB memory. (Qwen2.5 0.5B was unreliable; Qwen2.5
// 1.5B q4 ran out of memory because its large vocabulary table isn't quantized.)
export const LLM_MODEL = {
  repo: 'HuggingFaceTB/SmolLM2-1.7B-Instruct',
  label: 'SmolLM2 1.7B Instruct (chat editing)',
  dtype: 'q4' as const,
  sizeMB: 1410
}
