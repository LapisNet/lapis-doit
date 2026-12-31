/**
 * Shared native Fetch + ReadableStream model transport
 * Supports:
 * 1. OpenAI-compatible Chat Completions API (DeepSeek / OpenRouter / Ollama / OpenAI / vLLM)
 * 2. Anthropic Messages API (with anthropic-dangerous-direct-browser-access header)
 */

import {
  inferModalitiesFromEntry,
  normalizeContentPart,
  partDataUrl,
  messageParts,
  messageText,
} from '../js/core/messages.js';

function mergeHeaders(base, extra) {
  const headers = new Headers();
  if (base) {
    for (const [k, v] of Object.entries(base)) {
      if (v != null && v !== '') headers.set(k, String(v));
    }
  }
  if (extra) {
    const extraHeaders = new Headers(extra);
    extraHeaders.forEach((v, k) => headers.set(k, v));
  }
  return headers;
}

function inferAudioFormat(mediaType = '') {
  const lower = String(mediaType).toLowerCase();
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('flac')) return 'flac';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  return 'wav';
}

function parseDataUrl(url) {
  if (typeof url !== 'string') return null;
  const match = url.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s);
  if (!match) return null;
  return { mediaType: (match[1] || 'image/png').toLowerCase(), data: match[2] || '' };
}

function toNormalizedImage(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const parsed = parseDataUrl(raw);
    if (parsed) return { type: 'image', mediaType: parsed.mediaType, data: parsed.data };
    if (/^https?:\/\//i.test(raw)) return { type: 'image', mediaType: 'image/png', data: '', url: raw };
    return null;
  }
  const normalized = normalizeContentPart(raw);
  if (normalized?.type === 'image') {
    const out = {
      type: 'image',
      mediaType: normalized.mediaType || 'image/png',
      data: normalized.data || '',
    };
    if (normalized.url) out.url = normalized.url;
    if (normalized.name) out.name = normalized.name;
    return out;
  }
  const url = raw.image_url?.url || raw.url;
  if (typeof url === 'string') {
    const parsed = parseDataUrl(url);
    if (parsed) return { type: 'image', mediaType: parsed.mediaType, data: parsed.data };
    if (/^https?:\/\//i.test(url)) return { type: 'image', mediaType: raw.mediaType || 'image/png', data: '', url };
  }
  if (raw.data) {
    return {
      type: 'image',
      mediaType: raw.mediaType || raw.media_type || 'image/png',
      data: raw.data,
    };
  }
  return null;
}

function formatSSEError(err) {
  if (!err) return '未知流错误';
  if (typeof err === 'string') return err;
  return err.message || err.error?.message || JSON.stringify(err);
}

export async function* iterateSSE(response) {
  if (!response?.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const parseLines = (lines) => {
    const items = [];
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        items.push(JSON.parse(payload));
      } catch {
        // Ignore partial / heartbeat payloads
      }
    }
    return items;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const item of parseLines(lines)) {
        yield item;
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const item of parseLines(buffer.split(/\r?\n/))) {
        yield item;
      }
    }
  } finally {
    reader.releaseLock?.();
  }
}

/**
 * Streaming splitter for `<think>...</think>` blocks emitted inside plain text content.
 * Safely handles tags split across arbitrary chunk boundaries.
 */
export function createThinkTagSplitter({ onThinking, onDelta } = {}) {
  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';
  let inThink = false;
  let pending = '';
  let trimAfterClose = false;

  const partialSuffixLength = (text, tag) => {
    const lower = text.toLowerCase();
    const maxLen = Math.min(tag.length - 1, lower.length);
    for (let len = maxLen; len > 0; len--) {
      if (tag.startsWith(lower.slice(lower.length - len))) return len;
    }
    return 0;
  };

  const emitDelta = (text) => {
    if (!text) return;
    if (trimAfterClose) {
      text = text.replace(/^[\r\n]+/, '');
      if (!text) return;
      trimAfterClose = false;
    }
    onDelta && onDelta(text);
  };

  const emitThinking = (text) => {
    if (!text) return;
    onThinking && onThinking(text);
  };

  const drain = (isFinal) => {
    while (pending.length) {
      const tag = inThink ? CLOSE_TAG : OPEN_TAG;
      const idx = pending.toLowerCase().indexOf(tag);
      if (idx !== -1) {
        const before = pending.slice(0, idx);
        if (inThink) {
          emitThinking(before);
          inThink = false;
          trimAfterClose = true;
        } else {
          emitDelta(before);
          inThink = true;
        }
        pending = pending.slice(idx + tag.length);
        continue;
      }

      if (isFinal) {
        if (inThink) emitThinking(pending);
        else emitDelta(pending);
        pending = '';
        return;
      }

      const hold = partialSuffixLength(pending, tag);
      const safe = hold > 0 ? pending.slice(0, pending.length - hold) : pending;
      if (safe) {
        if (inThink) emitThinking(safe);
        else emitDelta(safe);
        pending = hold > 0 ? pending.slice(pending.length - hold) : '';
      }
      return;
    }
  };

  return {
    push(chunk) {
      if (!chunk) return;
      pending += chunk;
      drain(false);
    },
    flush() {
      drain(true);
    },
  };
}

function positiveTokens(value) {
  const number = typeof value === 'string' ? Number(value.trim()) : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function entryContextTokens(entry) {
  if (!entry || typeof entry !== 'object') return 0;
  const keys = ['context_length', 'context_window', 'contextWindow', 'max_context_length', 'max_context_tokens',
    'max_input_tokens', 'maxInputTokens', 'input_token_limit', 'inputTokenLimit', 'max_sequence_length', 'maxSequenceLength', 'max_model_len'];
  const containers = [entry, entry.limits, entry.top_provider, entry.topProvider, entry.meta, entry.architecture];
  for (const container of containers) {
    if (!container || typeof container !== 'object') continue;
    for (const key of keys) {
      const tokens = positiveTokens(container[key]);
      if (tokens) return tokens;
    }
  }
  const positionLimit = entry.config?.max_position_embeddings ?? entry.config?.text_config?.max_position_embeddings;
  return positiveTokens(positionLimit);
}

function modelEntries(json) {
  if (Array.isArray(json?.data)) return json.data;
  if (Array.isArray(json?.models)) return json.models;
  return Array.isArray(json) ? json : [];
}

export async function fetchUpstreamModelInfo({
  provider,
  baseUrl,
  apiKey,
  fetcher = globalThis.fetch,
  headers: extraHeaders,
  signal,
}) {
  const base = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('请先填写 API Base URL');

  const baseHeaders = { Accept: 'application/json' };
  let endpoint = '';

  if (provider === 'anthropic') {
    endpoint = base.endsWith('/models') ? base : `${base}/models`;
    if (apiKey) baseHeaders['x-api-key'] = apiKey.trim();
    baseHeaders['anthropic-version'] = '2023-06-01';
    baseHeaders['anthropic-dangerous-direct-browser-access'] = 'true';
  } else {
    const cleanBase = base.replace(/\/chat\/completions$/, '');
    endpoint = cleanBase.endsWith('/models') ? cleanBase : `${cleanBase}/models`;
    if (apiKey) baseHeaders['Authorization'] = `Bearer ${apiKey.trim()}`;
  }

  const headers = mergeHeaders(baseHeaders, extraHeaders);
  const init = { method: 'GET', headers };
  if (signal) init.signal = signal;

  const res = await fetcher(endpoint, init, { kind: 'model:list', provider: provider || 'openai' });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }

  const json = await res.json();
  const models = [];
  const contexts = {};
  const modalities = {};
  for (const entry of modelEntries(json)) {
    const id = typeof entry === 'string' ? entry : entry?.id || entry?.name || entry?.model;
    if (!id || models.includes(id)) continue;
    models.push(id);
    const context = entryContextTokens(entry);
    if (context) contexts[id] = context;
    const inferred = inferModalitiesFromEntry(entry, provider);
    if (inferred) modalities[id] = inferred;
  }
  return { models, contexts, modalities };
}

export async function fetchUpstreamModels(options) {
  return (await fetchUpstreamModelInfo(options)).models;
}

export async function streamChat({
  settings,
  messages,
  tools,
  systemPrompt,
  signal,
  onDelta,
  onThinking,
  fetcher = globalThis.fetch,
  headers: extraHeaders,
  extraBody,
}) {
  if (settings.provider === 'anthropic') {
    return await streamAnthropic({
      settings, messages, tools, systemPrompt, signal, onDelta, onThinking, fetcher, extraHeaders, extraBody,
    });
  }
  return await streamOpenAI({
    settings, messages, tools, systemPrompt, signal, onDelta, onThinking, fetcher, extraHeaders, extraBody,
  });
}

/* ---------------- OpenAI Compatible ---------------- */

function encodeOpenAIContent(content) {
  if (typeof content === 'string') return content;
  if (content == null) return content;
  const parts = messageParts(content);
  if (!parts.length) return '';
  if (parts.every((p) => p.type === 'text')) {
    return parts.map((p) => p.text).join('\n');
  }
  const blocks = [];
  for (const part of parts) {
    if (part.type === 'text') {
      blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'image') {
      blocks.push({ type: 'image_url', image_url: { url: partDataUrl(part) } });
    } else if (part.type === 'audio') {
      blocks.push({
        type: 'input_audio',
        input_audio: { data: part.data, format: part.format || inferAudioFormat(part.mediaType) },
      });
    } else if (part.type === 'file') {
      blocks.push({
        type: 'file',
        file: { filename: part.name || 'file', file_data: partDataUrl(part) },
      });
    } else if (part.type === 'video') {
      blocks.push({ type: 'video_url', video_url: { url: partDataUrl(part) } });
    }
  }
  return blocks;
}

async function streamOpenAI({
  settings,
  messages,
  tools,
  systemPrompt,
  signal,
  onDelta,
  onThinking,
  fetcher = globalThis.fetch,
  extraHeaders,
  extraBody,
}) {
  const base = settings.baseUrl.replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

  const apiMessages = [
    { role: 'system', content: systemPrompt },
    ...toOpenAIMessages(messages),
  ];

  const baseHeaders = { 'Content-Type': 'application/json' };
  if (settings.apiKey) {
    baseHeaders['Authorization'] = `Bearer ${settings.apiKey}`;
  }
  const headers = mergeHeaders(baseHeaders, extraHeaders);

  const baseBody = {
    model: settings.model,
    messages: apiMessages,
    stream: true,
  };
  if (settings.reasoningEffort && settings.reasoningEffort !== 'off') {
    baseBody.reasoning_effort = settings.reasoningEffort;
  }
  if (tools && tools.length) {
    baseBody.tools = tools;
    baseBody.tool_choice = 'auto';
  }
  const body = extraBody && typeof extraBody === 'object' ? { ...baseBody, ...extraBody } : baseBody;

  const res = await fetcher(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    },
    { kind: 'model:chat', provider: settings.provider || 'openai', model: settings.model }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`API HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  let fullText = '';
  let fullThinking = '';
  let sawNativeReasoning = false;
  let usage = null;
  const images = [];
  const toolCallsMap = new Map();

  const emitThinking = (chunk) => {
    fullThinking += chunk;
    onThinking && onThinking(chunk, fullThinking);
  };

  const emitDelta = (chunk) => {
    fullText += chunk;
    onDelta && onDelta(chunk, fullText);
  };

  const splitter = createThinkTagSplitter({
    onThinking: emitThinking,
    onDelta: emitDelta,
  });

  const handleTextChunk = (text) => {
    if (!text) return;
    if (sawNativeReasoning) emitDelta(text);
    else splitter.push(text);
  };

  const pushImage = (raw) => {
    const img = toNormalizedImage(raw);
    if (img) images.push(img);
  };

  for await (const chunk of iterateSSE(res)) {
    if (chunk?.error) {
      throw new Error(`API SSE 错误: ${formatSSEError(chunk.error)}`);
    }

    if (chunk?.usage && typeof chunk.usage === 'object') {
      usage = {
        ...(usage || {}),
        ...chunk.usage,
        inputTokens: chunk.usage.prompt_tokens ?? chunk.usage.inputTokens ?? usage?.inputTokens,
        outputTokens: chunk.usage.completion_tokens ?? chunk.usage.outputTokens ?? usage?.outputTokens,
        totalTokens: chunk.usage.total_tokens ?? chunk.usage.totalTokens ?? usage?.totalTokens,
      };
    }

    const choice = chunk?.choices?.[0];
    const delta = choice?.delta;
    if (!delta) {
      if (Array.isArray(choice?.message?.images)) {
        for (const img of choice.message.images) pushImage(img);
      }
      continue;
    }

    if (delta.reasoning_content || delta.reasoning) {
      if (!sawNativeReasoning) {
        splitter.flush();
        sawNativeReasoning = true;
      }
      const t = delta.reasoning_content || delta.reasoning;
      emitThinking(t);
    }

    if (Array.isArray(delta.images)) {
      for (const img of delta.images) pushImage(img);
    }

    if (typeof delta.content === 'string') {
      handleTextChunk(delta.content);
    } else if (Array.isArray(delta.content)) {
      for (const block of delta.content) {
        if (!block) continue;
        if (typeof block === 'string') handleTextChunk(block);
        else if (block.type === 'text' && typeof block.text === 'string') handleTextChunk(block.text);
        else if (block.type === 'image_url' || block.type === 'image') pushImage(block);
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCallsMap.has(idx)) {
          toolCallsMap.set(idx, {
            id: tc.id || `call_${Date.now()}_${idx}`,
            type: 'function',
            function: { name: '', arguments: '' },
          });
        }
        const entry = toolCallsMap.get(idx);
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.function.name += tc.function.name;
        if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
      }
    }
  }

  if (!sawNativeReasoning) {
    splitter.flush();
  }

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return { content: fullText, thinking: fullThinking, tool_calls: toolCalls, images, usage };
}

function toOpenAIMessages(messages) {
  const out = [];
  let toolMedia = [];
  const flushToolMedia = () => {
    if (!toolMedia.length) return;
    out.push({
      role: 'user',
      content: [
        { type: 'text', text: 'Media returned by the preceding tool result(s):' },
        ...toolMedia,
      ],
    });
    toolMedia = [];
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      const parts = messageParts(m.content);
      const media = parts.filter((part) => part.type !== 'text');
      if (media.length) toolMedia.push(...encodeOpenAIContent(media));
      const textContent = typeof m.content === 'string' ? m.content : messageText(m.content);
      out.push({
        role: 'tool',
        tool_call_id: m.tool_call_id,
        content: textContent || (media.length ? 'The tool returned media; it is attached in the next user message.' : ''),
      });
      continue;
    }
    flushToolMedia();
    if (m.role === 'assistant') {
      const entry = m.tool_calls?.length
        ? { role: 'assistant', content: (m.content ? encodeOpenAIContent(m.content) : null) || null, tool_calls: m.tool_calls }
        : { role: 'assistant', content: encodeOpenAIContent(m.content) };
      // Thinking models (DeepSeek, Agnes, etc.) treat previous reasoning as part
      // of the prefix when tools are enabled. Replaying it preserves the model's
      // reasoning chain and lets provider-side prefix caches hit.
      if (typeof m.thinking === 'string' && m.thinking) entry.reasoning_content = m.thinking;
      out.push(entry);
    } else {
      out.push({ role: m.role, content: encodeOpenAIContent(m.content) });
    }
  }
  flushToolMedia();
  return out;
}

/* ---------------- Anthropic Messages API ---------------- */

function encodeAnthropicUserBlocks(content) {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  const blocks = [];
  for (const part of messageParts(content)) {
    if (part.type === 'text') {
      blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'image') {
      if (part.data) {
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: part.mediaType || 'image/png', data: part.data },
        });
      } else if (part.url) {
        blocks.push({
          type: 'image',
          source: { type: 'url', url: part.url },
        });
      }
    } else if (part.type === 'file') {
      const mime = String(part.mediaType || '').toLowerCase();
      if (mime === 'application/pdf' && part.data) {
        blocks.push({
          type: 'document',
          source: { type: 'base64', media_type: 'application/pdf', data: part.data },
        });
      } else {
        throw new Error(`Anthropic Messages API 暂不支持该文件类型: ${part.name || mime || 'unknown'}（仅支持 PDF 文档）`);
      }
    } else if (part.type === 'audio') {
      throw new Error('Anthropic Messages API 暂不支持音频附件');
    } else if (part.type === 'video') {
      throw new Error('Anthropic Messages API 暂不支持视频附件');
    }
  }
  return blocks;
}

function toAnthropicMessages(messages) {
  const out = [];
  const pushUserBlocks = (blocks) => {
    const prev = out[out.length - 1];
    if (prev && prev.role === 'user') {
      if (!Array.isArray(prev.content)) {
        prev.content = prev.content ? [{ type: 'text', text: String(prev.content) }] : [];
      }
      prev.content.push(...blocks);
    } else {
      out.push({ role: 'user', content: blocks.length ? blocks : '' });
    }
  };

  for (const m of messages) {
    if (m.role === 'user') {
      if (typeof m.content === 'string') {
        const prev = out[out.length - 1];
        if (prev && prev.role === 'user') {
          pushUserBlocks(m.content ? [{ type: 'text', text: m.content }] : []);
        } else {
          out.push({ role: 'user', content: m.content });
        }
      } else {
        pushUserBlocks(encodeAnthropicUserBlocks(m.content));
      }
    } else if (m.role === 'assistant') {
      const blocks = [];
      const text = typeof m.content === 'string' ? m.content : messageText(m.content);
      if (text) blocks.push({ type: 'text', text });
      if (m.tool_calls?.length) {
        for (const tc of m.tool_calls) {
          let parsed = {};
          try { parsed = JSON.parse(tc.function.arguments || '{}'); } catch { /* ignore */ }
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.function.name,
            input: parsed,
          });
        }
      }
      out.push({ role: 'assistant', content: blocks.length ? blocks : '' });
    } else if (m.role === 'tool') {
      const textContent = typeof m.content === 'string' ? m.content : messageText(m.content);
      const hasMedia = messageParts(m.content).some((part) => part.type !== 'text');
      const block = {
        type: 'tool_result',
        tool_use_id: m.tool_call_id,
        content: hasMedia ? encodeAnthropicUserBlocks(m.content) : textContent,
      };
      pushUserBlocks([block]);
    }
  }
  return out;
}

async function streamAnthropic({
  settings,
  messages,
  tools,
  systemPrompt,
  signal,
  onDelta,
  onThinking,
  fetcher = globalThis.fetch,
  extraHeaders,
  extraBody,
}) {
  const base = (settings.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
  const endpoint = base.endsWith('/messages') ? base : `${base}/messages`;

  const anthropicTools = (tools || []).map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));

  const effortBudgets = { low: 2048, medium: 8192, high: 16384 };
  const budget = effortBudgets[settings.reasoningEffort];

  const basePayload = {
    model: settings.model,
    max_tokens: budget ? budget + 4096 : 8192,
    system: systemPrompt,
    messages: toAnthropicMessages(messages),
    tools: anthropicTools.length ? anthropicTools : undefined,
    stream: true,
  };
  if (budget) {
    basePayload.thinking = { type: 'enabled', budget_tokens: budget };
  }
  const payload = extraBody && typeof extraBody === 'object' ? { ...basePayload, ...extraBody } : basePayload;

  const baseHeaders = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (settings.apiKey) {
    baseHeaders['x-api-key'] = settings.apiKey;
  }
  const headers = mergeHeaders(baseHeaders, extraHeaders);

  const res = await fetcher(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    },
    { kind: 'model:chat', provider: 'anthropic', model: settings.model }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  let fullText = '';
  let fullThinking = '';
  let usage = null;
  const blocks = new Map();

  const mergeUsage = (nextUsage) => {
    if (!nextUsage || typeof nextUsage !== 'object') return;
    const merged = { ...(usage || {}), ...nextUsage };
    const inputTokens = merged.input_tokens ?? merged.inputTokens;
    const outputTokens = merged.output_tokens ?? merged.outputTokens;
    if (inputTokens != null) merged.inputTokens = inputTokens;
    if (outputTokens != null) merged.outputTokens = outputTokens;
    if (inputTokens != null || outputTokens != null) {
      merged.totalTokens = (Number(inputTokens) || 0) + (Number(outputTokens) || 0);
    }
    usage = merged;
  };

  for await (const evt of iterateSSE(res)) {
    if (evt?.type === 'error' || evt?.error) {
      throw new Error(`Anthropic SSE 错误: ${formatSSEError(evt.error || evt)}`);
    }
    if (evt.type === 'message_start') {
      if (evt.message?.usage) mergeUsage(evt.message.usage);
    } else if (evt.type === 'message_delta') {
      if (evt.usage) mergeUsage(evt.usage);
    } else if (evt.type === 'content_block_start') {
      blocks.set(evt.index, { ...evt.content_block, _json: '' });
    } else if (evt.type === 'content_block_delta') {
      const blk = blocks.get(evt.index);
      if (evt.delta?.type === 'thinking_delta' && evt.delta.thinking) {
        fullThinking += evt.delta.thinking;
        onThinking && onThinking(evt.delta.thinking, fullThinking);
      } else if (evt.delta?.type === 'text_delta' && evt.delta.text) {
        fullText += evt.delta.text;
        onDelta && onDelta(evt.delta.text, fullText);
      } else if (evt.delta?.type === 'input_json_delta' && blk) {
        blk._json += evt.delta.partial_json || '';
      }
    }
  }

  const toolCalls = [];
  for (const [, blk] of Array.from(blocks.entries()).sort((a, b) => a[0] - b[0])) {
    if (blk.type === 'tool_use') {
      toolCalls.push({
        id: blk.id,
        type: 'function',
        function: {
          name: blk.name,
          arguments: blk._json || JSON.stringify(blk.input || {}),
        },
      });
    }
  }

  return { content: fullText, thinking: fullThinking, tool_calls: toolCalls, images: [], usage };
}
