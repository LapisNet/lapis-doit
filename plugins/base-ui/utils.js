// Small pure helpers shared by the base-ui modules.

import {
  AUDIO_MIME_TO_FORMAT,
  STREAM_RENDER_INTERVAL_DEFAULT,
  STREAM_RENDER_INTERVAL_MAX,
  TEXT_EXTENSIONS,
  TOPBAR_ARROW_THRESHOLD_DEFAULT,
  TOPBAR_VISIBLE_DEFAULT,
} from './constants.js';

export const escape = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

export const safeUrl = (url) => {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  return /^(?:https?:\/\/|data:|blob:)/i.test(trimmed) ? trimmed : '';
};

export const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

export const formatDuration = (ms) => `${Math.max(0, (Number(ms) || 0) / 1000).toFixed(1)}s`;

export const formatTokenCount = (n) => {
  const num = Math.max(0, Math.round(Number(n) || 0));
  if (num >= 1000) return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1)}k`;
  return String(num);
};

export const trailingExcerpt = (text, maxChars = 180) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `…${clean.slice(-maxChars)}` : clean;
};

export const leadingExcerpt = (text, maxChars = 180) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
};

export const boundedCount = (value, fallback, min, max) => {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
};

export const topbarVisibleCount = (settings) =>
  boundedCount(settings?.topbarVisibleCount, TOPBAR_VISIBLE_DEFAULT, 1, 20);

export const topbarArrowThreshold = (settings) =>
  boundedCount(settings?.topbarArrowThreshold, TOPBAR_ARROW_THRESHOLD_DEFAULT, 0, 100);

export const streamRenderInterval = (settings) =>
  boundedCount(settings?.streamRenderIntervalMs, STREAM_RENDER_INTERVAL_DEFAULT, 0, STREAM_RENDER_INTERVAL_MAX);

export const audioFormatFrom = (file) => {
  const mime = String(file.type || '').toLowerCase().split(';')[0];
  if (AUDIO_MIME_TO_FORMAT[mime]) return AUDIO_MIME_TO_FORMAT[mime];
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return ['wav', 'mp3', 'ogg', 'webm', 'flac', 'm4a', 'aac'].includes(ext) ? ext : 'wav';
};

export const isTextFile = (file) => {
  const mime = String(file.type || '').toLowerCase().split(';')[0];
  if (mime.startsWith('text/')) return true;
  if (['application/json', 'application/javascript', 'application/xml', 'image/svg+xml', 'application/x-yaml', 'application/x-sh'].includes(mime)) return true;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
};

export const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ''));
  reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
  reader.readAsDataURL(file);
});
