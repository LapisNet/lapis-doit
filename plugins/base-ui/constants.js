// Tunable defaults and lookup tables shared by the base-ui modules.

export const TOPBAR_VISIBLE_DEFAULT = 1;
export const TOPBAR_ARROW_THRESHOLD_DEFAULT = 3;
export const STREAM_RENDER_INTERVAL_DEFAULT = 20;
export const STREAM_RENDER_INTERVAL_MAX = 5000;

export const INPUT_MODALITY_KEYS = ['image', 'audio', 'video', 'file'];
export const MODALITY_SHORT_LABELS = { image: '图', audio: '音', video: '视', file: 'PDF' };
export const MODALITY_FULL_LABELS = { image: '图片', audio: '音频', video: '视频', file: 'PDF 文档' };

export const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'html', 'htm', 'css', 'scss', 'csv', 'tsv', 'xml', 'svg', 'yaml', 'yml',
  'toml', 'ini', 'conf', 'sh', 'bash', 'zsh', 'bat', 'ps1', 'log', 'sql', 'go',
  'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'rb', 'php', 'lua', 'r', 'vue', 'svelte',
]);

export const AUDIO_MIME_TO_FORMAT = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'audio/flac': 'flac', 'audio/x-flac': 'flac',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
};
