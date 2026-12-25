import {
  defaultModalitiesForProvider,
  inferModalitiesFromEntry,
  messageParts,
  messageText,
} from '../../js/core/messages.js';
import { iterateSSE } from '../model-client.js';

const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const EFFORT_BUDGETS = { low: 2048, medium: 8192, high: 16384 };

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

function positiveTokens(value) {
  const number = typeof value === 'string' ? Number(value.trim()) : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function stripModelPrefix(name) {
  return String(name || '').replace(/^models\//, '');
}

function defaultMimeForType(type) {
  if (type === 'image') return 'image/png';
  if (type === 'audio') return 'audio/wav';
  if (type === 'video') return 'video/mp4';
  return 'application/pdf';
}

function parseDataUrl(url) {
  if (typeof url !== 'string') return null;
  const match = url.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s);
  if (!match) return null;
  return { mediaType: (match[1] || 'application/octet-stream').toLowerCase(), data: match[2] || '' };
}

function formatSSEError(err) {
  if (!err) return '未知流错误';
  if (typeof err === 'string') return err;
  return err.message || err.error?.message || JSON.stringify(err);
}

function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema' || key === 'additionalProperties') continue;
    out[key] = sanitizeGeminiSchema(value);
  }
  return out;
}

function toGeminiFunctionResponse(content) {
  const text = typeof content === 'string' ? content : messageText(content);
  if (typeof text === 'string' && text.trim()) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      return { result: parsed };
    } catch {
      return { output: text };
    }
  }
  return { output: '' };
}

function toGeminiUserParts(content) {
  const parts = [];
  for (const part of messageParts(content)) {
    if (part.type === 'text') {
      if (part.text) parts.push({ text: part.text });
    } else if (part.type === 'image' || part.type === 'audio' || part.type === 'video' || part.type === 'file') {
      if (part.data) {
        parts.push({
          inlineData: {
            mimeType: part.mediaType || defaultMimeForType(part.type),
            data: part.data,
          },
        });
      } else if (part.url) {
        const parsed = parseDataUrl(part.url);
        if (parsed) {
          parts.push({
            inlineData: {
              mimeType: part.mediaType || parsed.mediaType,
              data: parsed.data,
            },
          });
        } else {
          parts.push({
            fileData: {
              mimeType: part.mediaType || defaultMimeForType(part.type),
              fileUri: part.url,
            },
          });
        }
      }
    }
  }
  return parts;
}

function toGeminiContents(messages) {
  const contents = [];
  const systemExtras = [];
  const toolCallNames = new Map();

  const pushTurn = (role, parts) => {
    if (!parts.length) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  };

  for (const m of messages || []) {
    if (m.role === 'system') {
      const text = typeof m.content === 'string' ? m.content : messageText(m.content);
      if (text) systemExtras.push(text);
    } else if (m.role === 'user') {
      pushTurn('user', toGeminiUserParts(m.content));
    } else if (m.role === 'assistant') {
      const parts = [];
      const text = typeof m.content === 'string' ? m.content : messageText(m.content);
      if (text) parts.push({ text });
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          const name = tc.function?.name || 'tool';
          if (tc.id) toolCallNames.set(tc.id, name);
          let args = {};
          try {
            const parsed = JSON.parse(tc.function?.arguments || '{}');
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
          } catch {
            args = {};
          }
          parts.push({ functionCall: { name, args } });
        }
      }
      pushTurn('model', parts);
    } else if (m.role === 'tool') {
      const name = m.name || toolCallNames.get(m.tool_call_id) || 'tool';
      const parts = [{
        functionResponse: {
          name,
          response: toGeminiFunctionResponse(m.content),
        },
      }];
      const media = messageParts(m.content).filter((part) => part.type !== 'text');
      if (media.length) parts.push(...toGeminiUserParts(media));
      pushTurn('user', parts);
    }
  }

  return { contents, systemExtras };
}

export async function fetchGeminiModelInfo({
  baseUrl,
  apiKey,
  fetcher = globalThis.fetch,
  headers: extraHeaders,
  signal,
} = {}) {
  const base = (baseUrl || DEFAULT_GEMINI_BASE).trim().replace(/\/+$/, '');
  const endpoint = base.endsWith('/models') ? base : `${base}/models`;

  const baseHeaders = { Accept: 'application/json' };
  if (apiKey) baseHeaders['x-goog-api-key'] = apiKey.trim();
  const headers = mergeHeaders(baseHeaders, extraHeaders);
  const init = { method: 'GET', headers };
  if (signal) init.signal = signal;

  const res = await fetcher(endpoint, init, { kind: 'model:list', provider: 'gemini' });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }

  const json = await res.json();
  const entries = Array.isArray(json?.models) ? json.models : Array.isArray(json?.data) ? json.data : [];
  const defaults = defaultModalitiesForProvider('gemini');
  const models = [];
  const contexts = {};
  const modalities = {};

  for (const entry of entries) {
    if (
      entry &&
      typeof entry === 'object' &&
      Array.isArray(entry.supportedGenerationMethods) &&
      !entry.supportedGenerationMethods.includes('generateContent')
    ) {
      continue;
    }
    const rawId = typeof entry === 'string' ? entry : entry?.name || entry?.id || entry?.model;
    const id = stripModelPrefix(rawId);
    if (!id || models.includes(id)) continue;
    models.push(id);
    const context = positiveTokens(entry?.inputTokenLimit ?? entry?.input_token_limit);
    if (context) contexts[id] = context;
    modalities[id] = inferModalitiesFromEntry(entry, 'gemini') || {
      input: [...defaults.input],
      output: [...defaults.output],
    };
  }

  return { models, contexts, modalities };
}

export async function fetchGeminiModels(options) {
  return (await fetchGeminiModelInfo(options)).models;
}

export async function streamGeminiChat({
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
  const base = (settings.baseUrl || DEFAULT_GEMINI_BASE).trim().replace(/\/+$/, '');
  const modelId = stripModelPrefix(settings.model);
  if (!modelId) throw new Error('请先选择或填写 Gemini 模型名称');
  const endpoint = `${base}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;

  const { contents, systemExtras } = toGeminiContents(messages);
  const combinedSystem = [systemPrompt, ...systemExtras].filter(Boolean).join('\n\n');

  const payload = { contents };
  if (combinedSystem) {
    payload.systemInstruction = { parts: [{ text: combinedSystem }] };
  }

  if (Array.isArray(tools) && tools.length) {
    payload.tools = [{
      functionDeclarations: tools.map((t) => {
        const fn = t.function || t;
        const decl = {
          name: fn.name,
          description: fn.description || '',
        };
        if (fn.parameters) {
          decl.parameters = sanitizeGeminiSchema(fn.parameters);
        }
        return decl;
      }),
    }];
  }

  const budget = EFFORT_BUDGETS[settings.reasoningEffort];
  if (budget) {
    payload.generationConfig = {
      thinkingConfig: {
        includeThoughts: true,
        thinkingBudget: budget,
      },
    };
  }

  let finalPayload = payload;
  if (extraBody && typeof extraBody === 'object') {
    finalPayload = { ...payload, ...extraBody };
    if (payload.generationConfig && extraBody.generationConfig && typeof extraBody.generationConfig === 'object') {
      finalPayload.generationConfig = { ...payload.generationConfig, ...extraBody.generationConfig };
    }
  }

  const baseHeaders = { 'Content-Type': 'application/json' };
  if (settings.apiKey) baseHeaders['x-goog-api-key'] = settings.apiKey.trim();
  const headers = mergeHeaders(baseHeaders, extraHeaders);

  const res = await fetcher(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(finalPayload),
      signal,
    },
    { kind: 'model:chat', provider: 'gemini', model: settings.model }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  let fullText = '';
  let fullThinking = '';
  let usage = null;
  const toolCalls = [];
  const images = [];

  for await (const chunk of iterateSSE(res)) {
    if (chunk?.error) {
      throw new Error(`Gemini SSE 错误: ${formatSSEError(chunk.error)}`);
    }

    if (chunk?.usageMetadata && typeof chunk.usageMetadata === 'object') {
      const meta = chunk.usageMetadata;
      usage = {
        ...(usage || {}),
        ...meta,
        inputTokens: meta.promptTokenCount ?? usage?.inputTokens,
        outputTokens: meta.candidatesTokenCount ?? usage?.outputTokens,
        totalTokens: meta.totalTokenCount ?? usage?.totalTokens,
      };
    }

    const parts = chunk?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) continue;

    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      if (part.thought === true && typeof part.text === 'string' && part.text) {
        fullThinking += part.text;
        onThinking && onThinking(part.text, fullThinking);
      } else if (typeof part.text === 'string' && part.text) {
        fullText += part.text;
        onDelta && onDelta(part.text, fullText);
      }

      if (part.functionCall) {
        const fc = part.functionCall;
        toolCalls.push({
          id: fc.id || `call_${Date.now()}_${toolCalls.length}`,
          type: 'function',
          function: {
            name: fc.name || '',
            arguments: JSON.stringify(fc.args ?? {}),
          },
        });
      }

      if (part.inlineData?.data) {
        images.push({
          type: 'image',
          mediaType: part.inlineData.mimeType || 'image/png',
          data: part.inlineData.data,
        });
      }
    }
  }

  return { content: fullText, thinking: fullThinking, tool_calls: toolCalls, images, usage };
}

export function activate(api) {
  api.registerProvider('gemini', {
    label: 'Google Gemini API',
    defaultModalities: defaultModalitiesForProvider('gemini'),
    fetchModels: (options) => fetchGeminiModels({ ...options, fetcher: api.fetch }),
    fetchModelInfo: (options) => fetchGeminiModelInfo({ ...options, fetcher: api.fetch }),
    streamChat: (options) => streamGeminiChat({
      ...options,
      fetcher: api.fetch,
      settings: { ...options.settings, provider: 'gemini' },
    }),
  });
}
