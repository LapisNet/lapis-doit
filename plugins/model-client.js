/**
 * Shared native Fetch + ReadableStream model transport
 * Supports:
 * 1. OpenAI-compatible Chat Completions API (DeepSeek / OpenRouter / Ollama / OpenAI / vLLM)
 * 2. Anthropic Messages API (with anthropic-dangerous-direct-browser-access header)
 */

async function* iterateSSE(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        yield JSON.parse(payload);
      } catch {
        // Ignore partial / heartbeat payloads
      }
    }
  }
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

export async function fetchUpstreamModelInfo({ provider, baseUrl, apiKey }) {
  const base = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('请先填写 API Base URL');

  const headers = { Accept: 'application/json' };
  let endpoint = '';

  if (provider === 'anthropic') {
    endpoint = base.endsWith('/models') ? base : `${base}/models`;
    if (apiKey) headers['x-api-key'] = apiKey.trim();
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else {
    const cleanBase = base.replace(/\/chat\/completions$/, '');
    endpoint = cleanBase.endsWith('/models') ? cleanBase : `${cleanBase}/models`;
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey.trim()}`;
  }

  const res = await fetch(endpoint, { method: 'GET', headers });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 180)}`);
  }

  const json = await res.json();
  const models = [];
  const contexts = {};
  for (const entry of modelEntries(json)) {
    const id = typeof entry === 'string' ? entry : entry?.id || entry?.name || entry?.model;
    if (!id || models.includes(id)) continue;
    models.push(id);
    const context = entryContextTokens(entry);
    if (context) contexts[id] = context;
  }
  return { models, contexts };
}

export async function fetchUpstreamModels(options) {
  return (await fetchUpstreamModelInfo(options)).models;
}

export async function streamChat({ settings, messages, tools, systemPrompt, signal, onDelta, onThinking }) {
  if (settings.provider === 'anthropic') {
    return await streamAnthropic({ settings, messages, tools, systemPrompt, signal, onDelta, onThinking });
  }
  return await streamOpenAI({ settings, messages, tools, systemPrompt, signal, onDelta, onThinking });
}

/* ---------------- OpenAI Compatible ---------------- */

async function streamOpenAI({ settings, messages, tools, systemPrompt, signal, onDelta, onThinking }) {
  const base = settings.baseUrl.replace(/\/+$/, '');
  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

  const apiMessages = [
    { role: 'system', content: systemPrompt },
    ...messages.map((m) => {
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
      }
      if (m.role === 'assistant' && m.tool_calls?.length) {
        return { role: 'assistant', content: m.content || null, tool_calls: m.tool_calls };
      }
      return { role: m.role, content: m.content };
    }),
  ];

  const headers = { 'Content-Type': 'application/json' };
  if (settings.apiKey) {
    headers['Authorization'] = `Bearer ${settings.apiKey}`;
  }

  const body = {
    model: settings.model,
    messages: apiMessages,
    stream: true,
  };
  if (settings.reasoningEffort && settings.reasoningEffort !== 'off') {
    body.reasoning_effort = settings.reasoningEffort;
  }
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`API HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  let fullText = '';
  let fullThinking = '';
  const toolCallsMap = new Map();

  for await (const chunk of iterateSSE(res)) {
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;

    if (delta.reasoning_content || delta.reasoning) {
      const t = delta.reasoning_content || delta.reasoning;
      fullThinking += t;
      onThinking && onThinking(t, fullThinking);
    }

    if (delta.content) {
      fullText += delta.content;
      onDelta && onDelta(delta.content, fullText);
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

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return { content: fullText, thinking: fullThinking, tool_calls: toolCalls };
}

/* ---------------- Anthropic Messages API ---------------- */

function toAnthropicMessages(messages) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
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
      const block = {
        type: 'tool_result',
        tool_use_id: m.tool_call_id,
        content: m.content,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        prev.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
    }
  }
  return out;
}

async function streamAnthropic({ settings, messages, tools, systemPrompt, signal, onDelta, onThinking }) {
  const base = (settings.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
  const endpoint = base.endsWith('/messages') ? base : `${base}/messages`;

  const anthropicTools = (tools || []).map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));

  const effortBudgets = { low: 2048, medium: 8192, high: 16384 };
  const budget = effortBudgets[settings.reasoningEffort];

  const payload = {
    model: settings.model,
    max_tokens: budget ? budget + 4096 : 4096,
    system: systemPrompt,
    messages: toAnthropicMessages(messages),
    tools: anthropicTools.length ? anthropicTools : undefined,
    stream: true,
  };
  if (budget) {
    payload.thinking = { type: 'enabled', budget_tokens: budget };
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': settings.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  let fullText = '';
  let fullThinking = '';
  const blocks = new Map();

  for await (const evt of iterateSSE(res)) {
    if (evt.type === 'content_block_start') {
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

  return { content: fullText, thinking: fullThinking, tool_calls: toolCalls };
}
