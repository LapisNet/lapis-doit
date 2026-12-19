import {
  estimateMessageTokens,
  textTokens,
  messageText,
  summarizePart,
  messageParts,
} from '../../js/core/messages.js';

const DEFAULT_MAX_TOKENS = 16000;
const DEFAULT_RESERVE_TOKENS = 4096;
const AUTO_CONTEXT_RATIO = 0.95;
const SUMMARY_PREFIX = '[上下文摘要]';

function positiveInt(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function modelContextWindow(settings) {
  const model = settings?.model;
  const map = settings?.modelContextWindows;
  if (!model || !map || typeof map !== 'object' || Array.isArray(map) || !Object.hasOwn(map, model)) return 0;
  return positiveInt(map[model]);
}

function autoContextWindow(settings) {
  const modelContext = modelContextWindow(settings);
  return modelContext ? Math.max(1, Math.floor(modelContext * AUTO_CONTEXT_RATIO)) : 0;
}

function messageTokens(message) {
  return estimateMessageTokens(message);
}

function messagesTokens(messages) {
  return messages.reduce((sum, message) => sum + messageTokens(message), 0);
}

function messageSummary(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return messageText(content);
  const chunks = [];
  for (const part of messageParts(content)) {
    if (!part) continue;
    if (part.type === 'text') {
      const t = String(part.text ?? '').trim();
      if (t) chunks.push(t);
    } else {
      const tag = summarizePart(part);
      if (tag) chunks.push(tag);
    }
  }
  return chunks.join(' ');
}

function clipText(text, maxTokens) {
  const value = String(text ?? '');
  if (maxTokens <= 0) return '';
  if (textTokens(value) <= maxTokens) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (textTokens(value.slice(0, mid)) <= maxTokens) low = mid;
    else high = mid - 1;
  }
  if (maxTokens <= 3) return value.slice(0, low);
  return `${value.slice(0, Math.max(0, low - 1))}…`;
}

function excerpt(value, maxTokens) {
  return clipText(String(value ?? '').replace(/\s+/g, ' ').trim(), maxTokens);
}

function buildSummary(messages, maxTokens) {
  const prefix = `${SUMMARY_PREFIX}\n`;
  const prefixTokens = textTokens(prefix);
  if (maxTokens <= prefixTokens + 4) return clipText(SUMMARY_PREFIX, maxTokens);
  let remaining = maxTokens - prefixTokens;
  const lines = [];
  for (const message of messages) {
    let line = '';
    if (message.compacted) line = `- 早期摘要：${excerpt(messageSummary(message.content), Math.min(400, Math.max(40, remaining)))}`;
    else if (message.role === 'user') line = `- 用户：${excerpt(messageSummary(message.content), 180)}`;
    else if (message.role === 'assistant') {
      const parts = [];
      const summaryText = messageSummary(message.content);
      if (summaryText) parts.push(excerpt(summaryText, 160));
      for (const call of message.tool_calls || []) {
        parts.push(`调用 ${call.function?.name || 'tool'}(${excerpt(call.function?.arguments || '{}', 50)})`);
      }
      if (!parts.length) continue;
      line = `- 助手：${parts.join('；')}`;
    } else if (message.role === 'tool') {
      line = `- 工具结果：${excerpt(messageSummary(message.content), 90)}`;
    } else if (message.role === 'system') {
      line = `- 系统：${excerpt(messageSummary(message.content), 110)}`;
    }
    if (!line) continue;
    const lineTokens = textTokens(line) + 1;
    if (lineTokens > remaining) {
      if (remaining > 12) {
        const clipped = clipText(line, remaining - 1);
        if (clipped) lines.push(clipped);
      }
      break;
    }
    lines.push(line);
    remaining -= lineTokens;
  }
  if (!lines.length) return clipText(SUMMARY_PREFIX, maxTokens);
  return `${prefix}${lines.join('\n')}`;
}

function cloneMessage(message) {
  if (Array.isArray(message.content)) {
    return {
      ...message,
      content: message.content.map((part) => (part && typeof part === 'object' ? { ...part } : part)),
    };
  }
  return { ...message };
}

function safeStart(messages, index) {
  while (index > 0 && messages[index]?.role === 'tool') index--;
  return index;
}

function longestTextPart(message) {
  if (!Array.isArray(message.content)) return null;
  let best = null;
  let bestTokens = 0;
  for (const part of message.content) {
    if (part && part.type === 'text' && typeof part.text === 'string') {
      const t = textTokens(part.text);
      if (t > bestTokens) {
        best = part;
        bestTokens = t;
      }
    }
  }
  return best ? { part: best, tokens: bestTokens } : null;
}

function shrinkMessages(messages, budget) {
  for (let pass = 0; pass < 64 && messagesTokens(messages) > budget; pass++) {
    const total = messagesTokens(messages);
    const excess = total - budget;
    const candidate = messages
      .map((message) => {
        if (typeof message.content === 'string') {
          const tokens = messageTokens(message);
          return tokens > 8 ? { kind: 'string', message, tokens } : null;
        }
        const textPart = longestTextPart(message);
        if (textPart && textPart.tokens > 8) {
          return { kind: 'part', message, part: textPart.part, tokens: textPart.tokens };
        }
        return null;
      })
      .filter(Boolean)
      .sort((a, b) => b.tokens - a.tokens)[0];
    if (!candidate) break;
    if (candidate.kind === 'string') {
      const next = clipText(candidate.message.content, Math.max(4, candidate.tokens - excess - 8));
      candidate.message.content = next === candidate.message.content
        ? candidate.message.content.slice(0, Math.max(0, Math.floor(candidate.message.content.length / 2)))
        : next;
    } else {
      const next = clipText(candidate.part.text, Math.max(4, candidate.tokens - excess - 8));
      candidate.part.text = next === candidate.part.text
        ? candidate.part.text.slice(0, Math.max(0, Math.floor(candidate.part.text.length / 2)))
        : next;
    }
  }
  while (messagesTokens(messages) > budget && messages.length > 2) {
    messages.splice(1, 1);
    while (messages.length > 1 && messages[1].role === 'tool') messages.splice(1, 1);
  }
  if (messagesTokens(messages) > budget && messages.length) {
    const first = messages[0];
    const excess = messagesTokens(messages) - budget;
    if (typeof first.content === 'string') {
      first.content = clipText(first.content, Math.max(4, messageTokens(first) - excess - 8));
    } else {
      const textPart = longestTextPart(first);
      if (textPart) {
        textPart.part.text = clipText(textPart.part.text, Math.max(4, textPart.tokens - excess - 8));
      }
    }
  }
  return messages;
}
function compactMessages(messages, budget, { force = false, keepRecent = 4 } = {}) {
  const beforeTokens = messagesTokens(messages);
  if (!messages.length) return { messages: [], compacted: false, beforeTokens, afterTokens: 0 };
  const summaryTokens = Math.min(1400, Math.max(120, Math.floor(budget * 0.25)));
  let start;
  if (force) {
    const keepCount = Math.min(keepRecent, Math.max(1, Math.floor(messages.length / 2)));
    start = safeStart(messages, Math.max(0, messages.length - keepCount));
  } else {
    const keepBudget = Math.max(0, budget - summaryTokens);
    let used = 0;
    start = messages.length;
    for (let index = messages.length - 1; index >= 0; index--) {
      const tokens = messageTokens(messages[index]);
      if (start === messages.length || used + tokens <= keepBudget) {
        start = index;
        used += tokens;
      } else break;
    }
    start = safeStart(messages, start);
  }
  const dropped = messages.slice(0, start);
  const kept = messages.slice(start).map(cloneMessage);
  if (!dropped.length) {
    const result = shrinkMessages(kept, budget);
    return { messages: result, compacted: false, beforeTokens, afterTokens: messagesTokens(result) };
  }
  const summaryBudget = Math.max(40, Math.min(summaryTokens, budget - 32));
  const summary = { role: 'user', content: buildSummary(dropped, summaryBudget), compacted: true };
  const result = shrinkMessages([summary, ...kept], budget);
  return {
    messages: result,
    compacted: true,
    beforeTokens,
    afterTokens: messagesTokens(result),
    dropped: dropped.length,
  };
}

export async function activate(api) {
  const budgetFor = (settings, overhead = 0) => {
    const effective = settings || api.settings();
    const maxTokens = positiveInt(effective.contextWindow) ||
      autoContextWindow(effective) ||
      positiveInt(api.options?.maxTokens) || DEFAULT_MAX_TOKENS;
    const configuredReserve = positiveInt(api.options?.reserveTokens);
    const reserve = configuredReserve
      ? Math.min(configuredReserve, Math.max(128, maxTokens - 512))
      : Math.min(DEFAULT_RESERVE_TOKENS, Math.max(256, Math.floor(maxTokens * 0.2)));
    return Math.max(256, maxTokens - reserve - overhead);
  };
  api.registerService('context-manager/v1', {
    prepare(messages, { settings, systemPrompt = '', tools = [] } = {}) {
      const overhead = textTokens(systemPrompt) + textTokens(JSON.stringify(tools)) + 64;
      const budget = budgetFor(settings || api.settings(), overhead);
      const beforeTokens = messagesTokens(messages);
      if (beforeTokens <= budget) {
        return { messages, compacted: false, beforeTokens, afterTokens: beforeTokens, budget };
      }
      return { ...compactMessages(messages, budget), budget };
    },
    compact(messages, { settings } = {}) {
      return compactMessages(messages, budgetFor(settings || api.settings(), 256), { force: true });
    },
    estimate: messagesTokens,
  });
  api.registerCommand('/compact', '压缩当前会话上下文', async () => {
    const history = await api.agent.history();
    if (history.length <= 2) return '当前上下文较短，无需压缩';
    const result = compactMessages(history, budgetFor(api.settings(), 256), { force: true });
    if (!result.compacted || result.messages.length >= history.length) return '当前上下文无需压缩';
    await api.agent.replaceHistory(result.messages);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return `已压缩上下文：${history.length} 条 → ${result.messages.length} 条（约 ${result.beforeTokens} → ${result.afterTokens} tokens）`;
  });
  api.registerCommand('/continue', '继续上一条回复', async (args, context = {}) => {
    const text = (args || []).join(' ').trim() || '继续';
    if (!context.view) return '当前界面不支持直接继续，请发送消息继续。';
    if (!(await api.agent.history()).length) throw new Error('当前会话没有可继续的内容');
    await api.agent.submit(text, context.view);
    return undefined;
  }, { managesTask: true });
  await api.addTemplate({ slot: 'settings', html: `<fieldset data-context-settings>
    <legend>上下文管理</legend>
    <label><span>上下文窗口（估算 token，超出时自动压缩较早消息；0 或留空表示自动使用模型上下文的 95%，未知时默认 ${DEFAULT_MAX_TOKENS}）</span>
      <input type="number" data-context-window min="0" max="9007199254740991" step="1" placeholder="0（自动）">
    </label>
    <div class="row-actions">
      <button type="button" class="btn-secondary" data-context-save>保存上下文设置</button>
      <span role="status" data-context-status class="status-inline"></span>
    </div>
  </fieldset>` });
  api.afterMount((root) => {
    const panel = root.querySelector('[data-context-settings]');
    if (!panel) return;
    const input = panel.querySelector('[data-context-window]');
    const status = panel.querySelector('[data-context-status]');
    if (!input || !status) return;
    const read = () => { input.value = positiveInt(api.settings().contextWindow) || ''; };
    read();
    api.on('settings', read);
    panel.querySelector('[data-context-save]')?.addEventListener('click', () => {
      const raw = input.value.trim();
      const value = raw === '' ? 0 : Number(raw);
      if (!Number.isSafeInteger(value) || value < 0 || (value > 0 && value < 1024)) {
        status.textContent = '请输入 0（自动）或不小于 1024 的整数';
        return;
      }
      api.updateSettings({ contextWindow: value });
      const effective = autoContextWindow(api.settings()) || DEFAULT_MAX_TOKENS;
      status.textContent = value
        ? `上下文窗口已设为 ${value} tokens`
        : `上下文窗口已设为自动（${modelContextWindow(api.settings()) ? effective : `默认 ${DEFAULT_MAX_TOKENS}`} tokens）`;
    }, { signal: api.signal });
  });
}
