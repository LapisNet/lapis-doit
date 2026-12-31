/**
 * js/core/messages.js — Shared multimodal message & modality helpers
 * Pure functions with zero internal dependencies so core, storage, providers,
 * context-manager, and UI plugins can share one canonical format.
 */

export const MODALITY_KEYS = ['text', 'image', 'audio', 'video', 'file'];
export const DEFAULT_ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;
export const DEFAULT_MESSAGE_MAX_BYTES = 25 * 1024 * 1024;

const MODALITY_ALIASES = {
  text: 'text',
  image: 'image',
  images: 'image',
  img: 'image',
  vision: 'image',
  audio: 'audio',
  sound: 'audio',
  voice: 'audio',
  speech: 'audio',
  video: 'video',
  file: 'file',
  files: 'file',
  pdf: 'file',
  document: 'file',
  documents: 'file',
};

const AUDIO_FORMAT_TO_MIME = {
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  webm: 'audio/webm',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
};

const AUDIO_MIME_TO_FORMAT = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
};

function mapModalityList(list) {
  if (!Array.isArray(list)) return [];
  const out = new Set();
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const mapped = MODALITY_ALIASES[raw.trim().toLowerCase()];
    if (mapped) out.add(mapped);
  }
  return [...out];
}

function sortModalities(values) {
  const set = new Set(['text']);
  for (const key of values || []) {
    const mapped = typeof key === 'string' ? MODALITY_ALIASES[key.trim().toLowerCase()] : undefined;
    if (mapped) set.add(mapped);
  }
  return MODALITY_KEYS.filter((key) => set.has(key));
}

export function normalizeModalities(value) {
  if (!value || typeof value !== 'object') {
    return { input: ['text'], output: ['text'] };
  }
  if (Array.isArray(value)) {
    return { input: sortModalities(value), output: ['text'] };
  }
  return {
    input: sortModalities(value.input),
    output: sortModalities(value.output),
  };
}

export function defaultModalitiesForProvider(providerId) {
  if (providerId === 'anthropic') {
    return { input: ['text', 'image', 'file'], output: ['text'] };
  }
  if (providerId === 'gemini') {
    return { input: ['text', 'image', 'audio', 'video', 'file'], output: ['text', 'image'] };
  }
  return { input: ['text', 'image', 'file'], output: ['text'] };
}

export function inferModalitiesFromEntry(entry, providerId) {
  if (!entry || typeof entry !== 'object') return null;

  let foundInput = false;
  let foundOutput = false;
  const input = new Set();
  const output = new Set();

  const addAll = (target, items) => {
    for (const item of items) target.add(item);
  };

  const arch = entry.architecture && typeof entry.architecture === 'object' ? entry.architecture : null;
  if (arch) {
    if (Array.isArray(arch.input_modalities)) {
      foundInput = true;
      addAll(input, mapModalityList(arch.input_modalities));
    }
    if (Array.isArray(arch.output_modalities)) {
      foundOutput = true;
      addAll(output, mapModalityList(arch.output_modalities));
    }
    if (typeof arch.modality === 'string' && arch.modality.trim()) {
      const [lhs, rhs] = arch.modality.split('->');
      if (lhs) {
        foundInput = true;
        addAll(input, mapModalityList(lhs.split(/[+,\s/]+/)));
      }
      if (rhs) {
        foundOutput = true;
        addAll(output, mapModalityList(rhs.split(/[+,\s/]+/)));
      }
    }
  }

  if (Array.isArray(entry.input_modalities)) {
    foundInput = true;
    addAll(input, mapModalityList(entry.input_modalities));
  }
  if (Array.isArray(entry.output_modalities)) {
    foundOutput = true;
    addAll(output, mapModalityList(entry.output_modalities));
  }

  if (Array.isArray(entry.modalities)) {
    foundInput = true;
    addAll(input, mapModalityList(entry.modalities));
  } else if (entry.modalities && typeof entry.modalities === 'object') {
    if (Array.isArray(entry.modalities.input)) {
      foundInput = true;
      addAll(input, mapModalityList(entry.modalities.input));
    }
    if (Array.isArray(entry.modalities.output)) {
      foundOutput = true;
      addAll(output, mapModalityList(entry.modalities.output));
    }
  }

  if (entry.capabilities && typeof entry.capabilities === 'object' && !Array.isArray(entry.capabilities)) {
    const capMap = [
      ['vision', 'image'],
      ['image', 'image'],
      ['images', 'image'],
      ['audio', 'audio'],
      ['video', 'video'],
      ['pdf', 'file'],
      ['document', 'file'],
      ['documents', 'file'],
      ['file', 'file'],
      ['files', 'file'],
    ];
    for (const [capKey, modality] of capMap) {
      if (Object.hasOwn(entry.capabilities, capKey)) {
        foundInput = true;
        if (entry.capabilities[capKey]) input.add(modality);
      }
    }
  }

  if (!foundInput && !foundOutput) return null;

  const fallback = providerId ? defaultModalitiesForProvider(providerId) : { input: ['text'], output: ['text'] };
  return normalizeModalities({
    input: foundInput ? [...input] : fallback.input,
    output: foundOutput ? [...output] : ['text'],
  });
}

export function effectiveModelModalities(settings, providerId, modelId) {
  const overrides = settings?.modelModalityOverrides;
  if (modelId && overrides && typeof overrides === 'object' && Object.hasOwn(overrides, modelId) && overrides[modelId]) {
    return { ...normalizeModalities(overrides[modelId]), source: 'override' };
  }
  const upstream = settings?.modelModalities;
  if (modelId && upstream && typeof upstream === 'object' && Object.hasOwn(upstream, modelId) && upstream[modelId]) {
    return { ...normalizeModalities(upstream[modelId]), source: 'upstream' };
  }
  return { ...defaultModalitiesForProvider(providerId), source: 'default' };
}

function parseDataUrl(value) {
  if (typeof value !== 'string') return null;
  const match = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,([\s\S]*)$/i.exec(value.trim());
  if (!match) return null;
  return {
    mediaType: (match[1] || 'application/octet-stream').trim().toLowerCase(),
    data: match[2].replace(/\s+/g, ''),
  };
}

function safeMediaUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^(?:https?:\/\/|data:|blob:)/i.test(trimmed)) return trimmed;
  return '';
}

function inferAudioFormat(mediaType, name, explicitFormat) {
  if (typeof explicitFormat === 'string' && explicitFormat.trim()) {
    return explicitFormat.trim().toLowerCase().replace(/^\./, '');
  }
  const mime = typeof mediaType === 'string' ? mediaType.trim().toLowerCase().split(';')[0] : '';
  if (AUDIO_MIME_TO_FORMAT[mime]) return AUDIO_MIME_TO_FORMAT[mime];
  if (typeof name === 'string') {
    const ext = /\.([a-z0-9]+)$/i.exec(name.trim());
    if (ext) return ext[1].toLowerCase();
  }
  return 'mp3';
}

function attachMeta(target, part) {
  const name = typeof part.name === 'string' ? part.name : undefined;
  const size = typeof part.size === 'number' && Number.isFinite(part.size) && part.size >= 0 ? part.size : undefined;
  if (name) target.name = name;
  if (size !== undefined) target.size = size;
  return target;
}

export function normalizeContentPart(part) {
  if (!part || typeof part !== 'object') return null;
  const type = typeof part.type === 'string' ? part.type.trim().toLowerCase() : '';

  if (type === 'text') {
    return typeof part.text === 'string' ? { type: 'text', text: part.text } : null;
  }

  if (type === 'image' || type === 'image_url') {
    const source = part.source && typeof part.source === 'object' ? part.source : null;
    const rawUrl = type === 'image_url'
      ? (typeof part.image_url === 'string' ? part.image_url : part.image_url?.url ?? part.url)
      : (source?.type === 'url' ? source.url : part.url);
    let mediaType = typeof part.mediaType === 'string' ? part.mediaType
      : typeof part.media_type === 'string' ? part.media_type
        : typeof source?.media_type === 'string' ? source.media_type : '';
    let data = typeof part.data === 'string' ? part.data
      : (source?.type === 'base64' && typeof source.data === 'string' ? source.data : '');
    let url = '';

    if (data) {
      const parsed = parseDataUrl(data);
      if (parsed) {
        data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      }
    }
    if (rawUrl) {
      const parsed = parseDataUrl(rawUrl);
      if (parsed) {
        if (!data) data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      } else {
        url = safeMediaUrl(rawUrl);
      }
    }
    if (!data && !url) return null;
    const normalized = { type: 'image', mediaType: (mediaType || 'image/png').toLowerCase() };
    if (data) normalized.data = data;
    if (url) normalized.url = url;
    return attachMeta(normalized, part);
  }

  if (type === 'audio' || type === 'input_audio') {
    const inputAudio = part.input_audio && typeof part.input_audio === 'object' ? part.input_audio : null;
    let data = typeof part.data === 'string' ? part.data
      : typeof inputAudio?.data === 'string' ? inputAudio.data : '';
    let mediaType = typeof part.mediaType === 'string' ? part.mediaType
      : typeof part.media_type === 'string' ? part.media_type : '';
    let url = '';
    if (data) {
      const parsed = parseDataUrl(data);
      if (parsed) {
        data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      }
    }
    if (part.url) {
      const parsed = parseDataUrl(part.url);
      if (parsed) {
        if (!data) data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      } else {
        url = safeMediaUrl(part.url);
      }
    }
    if (!data && !url) return null;
    const format = inferAudioFormat(mediaType, part.name, part.format ?? inputAudio?.format);
    if (!mediaType) mediaType = AUDIO_FORMAT_TO_MIME[format] || `audio/${format}`;
    const normalized = { type: 'audio', mediaType: mediaType.toLowerCase(), format };
    if (data) normalized.data = data;
    if (url) normalized.url = url;
    return attachMeta(normalized, part);
  }

  if (type === 'video' || type === 'video_url') {
    const rawUrl = type === 'video_url'
      ? (typeof part.video_url === 'string' ? part.video_url : part.video_url?.url ?? part.url)
      : part.url;
    let mediaType = typeof part.mediaType === 'string' ? part.mediaType
      : typeof part.media_type === 'string' ? part.media_type : '';
    let data = typeof part.data === 'string' ? part.data : '';
    let url = '';
    if (data) {
      const parsed = parseDataUrl(data);
      if (parsed) {
        data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      }
    }
    if (rawUrl) {
      const parsed = parseDataUrl(rawUrl);
      if (parsed) {
        if (!data) data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      } else {
        url = safeMediaUrl(rawUrl);
      }
    }
    if (!data && !url) return null;
    const normalized = { type: 'video', mediaType: (mediaType || 'video/mp4').toLowerCase() };
    if (data) normalized.data = data;
    if (url) normalized.url = url;
    return attachMeta(normalized, part);
  }

  if (type === 'file' || type === 'document') {
    const fileObj = part.file && typeof part.file === 'object' ? part.file : null;
    const source = part.source && typeof part.source === 'object' ? part.source : null;
    let name = typeof part.name === 'string' ? part.name
      : typeof fileObj?.filename === 'string' ? fileObj.filename
        : typeof part.title === 'string' ? part.title : 'file';
    let mediaType = typeof part.mediaType === 'string' ? part.mediaType
      : typeof part.media_type === 'string' ? part.media_type
        : typeof source?.media_type === 'string' ? source.media_type : '';
    let data = typeof part.data === 'string' ? part.data
      : (source?.type === 'base64' && typeof source.data === 'string' ? source.data : '');
    let url = '';

    const rawData = typeof fileObj?.file_data === 'string' ? fileObj.file_data : '';
    if (rawData) {
      const parsed = parseDataUrl(rawData);
      if (parsed) {
        if (!data) data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      } else if (!data) {
        data = rawData;
      }
    }
    if (data) {
      const parsed = parseDataUrl(data);
      if (parsed) {
        data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      }
    }
    if (part.url) {
      const parsed = parseDataUrl(part.url);
      if (parsed) {
        if (!data) data = parsed.data;
        if (!mediaType) mediaType = parsed.mediaType;
      } else {
        url = safeMediaUrl(part.url);
      }
    }
    if (!data && !url) return null;
    if (!mediaType) {
      mediaType = name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream';
    }
    const normalized = { type: 'file', mediaType: mediaType.toLowerCase(), name };
    if (data) normalized.data = data;
    if (url) normalized.url = url;
    if (typeof part.size === 'number' && Number.isFinite(part.size) && part.size >= 0) {
      normalized.size = part.size;
    }
    return normalized;
  }

  return null;
}

export function partDataUrl(part) {
  if (!part || typeof part !== 'object') return '';
  if (typeof part.url === 'string' && part.url) return part.url;
  if (typeof part.data === 'string' && part.data) {
    if (part.data.startsWith('data:')) return part.data;
    return `data:${part.mediaType || 'application/octet-stream'};base64,${part.data}`;
  }
  return '';
}

export function messageParts(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (Array.isArray(content)) return content.map(normalizeContentPart).filter(Boolean);
  return [];
}

export function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
  }
  return '';
}

export function summarizePart(part) {
  if (!part || typeof part !== 'object') return '';
  if (part.type === 'text') return typeof part.text === 'string' ? part.text : '';
  const name = part.name || part.type || 'attachment';
  if (part.type === 'image') return `[图片: ${name}]`;
  if (part.type === 'audio') return `[音频: ${name}]`;
  if (part.type === 'video') return `[视频: ${name}]`;
  if (part.type === 'file') {
    const isPdf = part.mediaType === 'application/pdf' || /\.pdf$/i.test(name);
    return isPdf ? `[PDF: ${name}]` : `[文件: ${name}]`;
  }
  return `[附件: ${name}]`;
}

export function messageSummaryText(content) {
  const text = messageText(content).trim();
  if (text) return text;
  const tags = messageParts(content)
    .filter((part) => part.type !== 'text')
    .map(summarizePart)
    .filter(Boolean);
  return tags.join(' ');
}

export function validMessage(message) {
  if (!message || !['user', 'assistant', 'tool', 'local_tool', 'system'].includes(message.role)) return false;
  const validContent = typeof message.content === 'string'
    || (Array.isArray(message.content) && message.content.every((part) => normalizeContentPart(part) !== null))
    || (message.role === 'assistant' && message.content === null && Array.isArray(message.tool_calls) && message.tool_calls.length > 0);
  if (!validContent) return false;
  if (message.role === 'tool' && typeof message.tool_call_id !== 'string') return false;
  if (message.thinking !== undefined && typeof message.thinking !== 'string') return false;
  if (message.thinkingDurationMs !== undefined &&
      (typeof message.thinkingDurationMs !== 'number' || !Number.isFinite(message.thinkingDurationMs) || message.thinkingDurationMs < 0)) {
    return false;
  }
  return message.tool_calls == null || (message.role === 'assistant' && Array.isArray(message.tool_calls) &&
    message.tool_calls.every((call) => typeof call?.id === 'string' && typeof call.function?.name === 'string' &&
      typeof call.function.arguments === 'string'));
}

export function textTokens(value) {
  if (typeof value !== 'string' || !value.length) return 0;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) <= 0x7f) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other * 0.9);
}

export function estimatePartTokens(part) {
  if (!part || typeof part !== 'object') return 0;
  if (part.type === 'text') return textTokens(part.text);
  if (part.type === 'image') return 1000;
  if (part.type === 'audio') return 1500;
  if (part.type === 'video') return 2500;
  if (part.type === 'file') {
    const bytes = typeof part.size === 'number' && Number.isFinite(part.size) && part.size > 0
      ? part.size
      : (typeof part.data === 'string' ? Math.floor(part.data.length * 0.75) : 0);
    return Math.max(1200, Math.min(16000, Math.ceil(bytes / 600)));
  }
  return 0;
}

export function estimateMessageTokens(message) {
  if (!message || typeof message !== 'object') return 0;
  let total = 4;
  if (typeof message.content === 'string') {
    total += textTokens(message.content);
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) total += estimatePartTokens(part);
  }
  if (typeof message.thinking === 'string') total += textTokens(message.thinking);
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      total += 4 + textTokens(call?.function?.name || '') + textTokens(call?.function?.arguments || '');
    }
  }
  return total;
}
