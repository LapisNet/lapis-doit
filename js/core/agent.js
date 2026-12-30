import { loadSessions, saveSessions } from '../storage.js';
import { effectiveModelModalities, messageSummaryText, messageText, normalizeContentPart, validMessage } from './messages.js';

const quiet = () => {};
const nullView = { thinking: quiet, delta: quiet, finish: quiet, result: quiet };

function normalizeUserInput(input) {
  if (typeof input === 'string') return input;
  if (Array.isArray(input)) {
    const parts = input.map(normalizeContentPart).filter(Boolean);
    const hasAttachment = parts.some((part) => part.type !== 'text');
    if (!hasAttachment) return parts.map((part) => part.text).join('\n');
    return parts;
  }
  if (input && typeof input === 'object') {
    const text = typeof input.text === 'string' ? input.text : '';
    const rawParts = Array.isArray(input.parts) ? input.parts.map(normalizeContentPart).filter(Boolean) : [];
    const hasAttachment = rawParts.some((part) => part.type !== 'text');
    if (!hasAttachment) {
      if (!rawParts.length) return text;
      const chunks = [];
      if (text) chunks.push(text);
      for (const part of rawParts) {
        if (part.text) chunks.push(part.text);
      }
      return chunks.join('\n');
    }
    return [...(text ? [{ type: 'text', text }] : []), ...rawParts];
  }
  return String(input ?? '');
}

function acceptTransformedMessage(result) {
  if (result === undefined || result === null) return null;
  if (typeof result === 'string') return { role: 'user', content: result };
  if (Array.isArray(result)) {
    if (!result.length) return null;
    const parts = result.map(normalizeContentPart);
    if (parts.some((part) => part === null)) return null;
    return { role: 'user', content: normalizeUserInput(parts) };
  }
  if (typeof result !== 'object') return null;
  const part = normalizeContentPart(result);
  if (part) {
    return { role: 'user', content: part.type === 'text' ? part.text : [part] };
  }
  if (!Object.hasOwn(result, 'content')) return null;
  if (result.role !== undefined && result.role !== 'user') return null;
  const content = result.content;
  if (typeof content === 'string') {
    return { ...result, role: 'user', content };
  }
  if (Array.isArray(content) && content.length) {
    const parts = content.map(normalizeContentPart);
    if (parts.some((item) => item === null)) return null;
    return { ...result, role: 'user', content: normalizeUserInput(parts) };
  }
  return null;
}

function titleFromContent(content) {
  return messageSummaryText(content).trim().replace(/\s+/g, ' ').slice(0, 32);
}

function normalizeAssistantContent(reply) {
  const replyImages = Array.isArray(reply?.images)
    ? reply.images.map(normalizeContentPart).filter(Boolean)
    : [];
  if (Array.isArray(reply?.content)) {
    const parts = reply.content.map(normalizeContentPart).filter(Boolean);
    if (replyImages.length) parts.push(...replyImages);
    return parts;
  }
  if (replyImages.length) {
    const parts = [];
    const text = typeof reply?.content === 'string' ? reply.content : '';
    if (text) parts.push({ type: 'text', text });
    parts.push(...replyImages);
    return parts;
  }
  return typeof reply?.content === 'string' ? reply.content : '';
}

function normalizeToolOutput(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.content)) {
    const parts = value.content.map(normalizeContentPart).filter(Boolean);
    if (parts.length) {
      if (parts.every((part) => part.type === 'text')) return parts.map((part) => part.text).join('\n');
      return parts;
    }
  }
  return JSON.stringify(value) ?? '';
}

function limitToolMediaForModel(messages, inputModalities) {
  return messages.map((message) => {
    if (message.role !== 'tool' || !Array.isArray(message.content)) return message;
    const parts = message.content.map(normalizeContentPart).filter(Boolean);
    const unsupported = parts.filter((part) => part.type !== 'text' && !inputModalities.has(part.type));
    if (!unsupported.length) return message;
    const kept = parts.filter((part) => part.type === 'text' || inputModalities.has(part.type));
    const note = `（工具返回的 ${unsupported.map((part) => part.type).join('、')} 内容未发送：当前模型未启用对应输入模态）`;
    if (kept.some((part) => part.type !== 'text')) return { ...message, content: kept };
    return { ...message, content: [messageText(kept), note].filter(Boolean).join('\n') };
  });
}

export function createAgent(api) {
  const workspace = api.config.workspace.id;
  let state;
  let loading;
  let controller;
  let tasks = 0;
  let paused = false;
  const load = async () => state ?? (await (loading ||= loadSessions(workspace).then((saved) => (state = saved))));
  const current = () => state.sessions.find((session) => session.id === state.active);
  const history = async () => { await load(); return current().messages; };
  const persist = () => saveSessions(workspace, state);
  const newSession = () => ({ id: crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'), title: '', messages: [] });
  const changeSessions = async (change) => {
    await load();
    const previous = state;
    state = { ...state, sessions: state.sessions.map((session) => ({ ...session })) };
    try { change(); await persist(); }
    catch (error) { state = previous; throw error; }
    api.notify('sessions:changed');
  };
  const findSession = (id) => {
    const session = state.sessions.find((item) => item.id === id);
    if (!session) throw new Error('找不到会话');
    return session;
  };
  const listTools = () => {
    const tools = new Map(api.tools);
    for (const source of api.toolSources()) {
      for (const tool of source()) {
        const name = tool.schema.function.name;
        if (!tools.has(name)) tools.set(name, tool);
      }
    }
    return tools;
  };
  const runPromptInjectors = async ({ input, kind, settings, systemPrompt, messages, signal }) => {
    const injectors = [...(api.promptInjectors?.() || [])];
    const result = { topSystemPrompt: '', bottomSystemPrompt: '', topUserPrompt: '', bottomUserPrompt: '' };
    if (!injectors.length) return result;
    const prompt = messageText(input);
    const ctx = {
      input,
      prompt,
      kind,
      settings,
      workspace,
      sessionId: current().id,
      messages,
      systemPrompt,
      signal,
    };
    const topSystem = [];
    const bottomSystem = [];
    const topUser = [];
    const bottomUser = [];
    const addString = (target, value) => {
      if (value == null) return;
      if (Array.isArray(value)) { for (const item of value) addString(target, item); return; }
      if (typeof value === 'string' && value.trim()) target.push(value);
    };
    for (const entry of injectors) {
      const output = await entry.run(ctx);
      const userParts = entry.position === 'top' ? topUser : bottomUser;
      const systemParts = entry.position === 'top' ? topSystem : bottomSystem;
      if (typeof output === 'string' || Array.isArray(output)) {
        addString(userParts, output);
      } else if (output && typeof output === 'object') {
        addString(userParts, output.prompt ?? output.userPrompt);
        addString(systemParts, output.systemPrompt);
      }
    }
    return {
      topSystemPrompt: topSystem.join('\n\n'),
      bottomSystemPrompt: bottomSystem.join('\n\n'),
      topUserPrompt: topUser.join('\n\n'),
      bottomUserPrompt: bottomUser.join('\n\n'),
    };
  };
  const runUserMessageTransformers = async ({ content, kind, settings, systemPrompt, messages, signal }) => {
    let message = { role: 'user', content };
    for (const entry of api.userMessageTransformers?.() || []) {
      const text = messageText(message.content);
      const ctx = {
        content: message.content,
        text,
        prompt: text,
        kind,
        settings,
        workspace,
        sessionId: current().id,
        messages,
        systemPrompt,
        signal,
      };
      const output = await entry.run(ctx);
      const next = acceptTransformedMessage(output);
      if (next) message = next;
    }
    return message;
  };

  const runLoop = async (messages, view, { limit, provider, settings, systemPrompt, signal, userPromptInjection = null }) => {
    const permissionMode = () => {
      const currentSettings = api.settings();
      if (currentSettings.permissionMode === 'allow' || currentSettings.permissionMode === 'ask') return currentSettings.permissionMode;
      return currentSettings.autoApprove ? 'allow' : 'ask';
    };
    const runModel = api.runModelInterceptors || ((ctx, fn) => fn());
    const runTool = api.runToolInterceptors || ((ctx, fn) => fn());
    const inputModalities = new Set(effectiveModelModalities(settings, settings.provider, settings.model).input);
    let used = 0;
    let contextNotified = false;
    while (true) {
      signal.throwIfAborted();
      const tools = listTools();
      const toolSchemas = [...tools.values()].map((t) => t.schema);
      const output = view.assistant?.() || nullView;
      const visible = (() => {
        const list = messages.filter((message) => message.role !== 'local_tool');
        const top = userPromptInjection?.top || '';
        const bottom = userPromptInjection?.bottom || '';
        if (!top && !bottom) return list;
        let index = -1;
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].role === 'user') { index = i; break; }
        }
        if (index < 0) return list;
        const source = list[index];
        let content;
        if (Array.isArray(source.content)) {
          const parts = [...source.content];
          if (top) parts.unshift({ type: 'text', text: top });
          if (bottom) parts.push({ type: 'text', text: bottom });
          content = parts;
        } else {
          content = [top, source.content ?? '', bottom].filter(Boolean).join('\n\n');
        }
        return [...list.slice(0, index), { ...source, content }, ...list.slice(index + 1)];
      })();
      const context = api.service?.('context-manager/v1');
      let requestMessages = visible;
      if (context?.prepare) {
        const managed = await context.prepare(visible, { settings, systemPrompt, tools: toolSchemas, signal });
        requestMessages = Array.isArray(managed) ? managed : managed?.messages ?? visible;
        if (!contextNotified && managed?.compacted) {
          contextNotified = true;
          view.note?.('上下文接近上限，已自动压缩较早消息后继续。可使用 /compact 手动压缩。');
        }
      }
      requestMessages = limitToolMediaForModel(requestMessages, inputModalities);
      let thinkingStart = 0;
      let thinkingEnd = 0;
      let thinkingLocked = false;
      const onThinking = (_, full) => {
        const now = Date.now();
        if (!thinkingStart) thinkingStart = now;
        if (!thinkingLocked) thinkingEnd = now;
        output.thinking(full);
      };
      const onDelta = (_, full) => {
        if (thinkingStart && !thinkingLocked) {
          thinkingEnd = Date.now();
          thinkingLocked = true;
        }
        output.delta(full);
      };
      const modelCtx = {
        provider: settings.provider,
        settings: { ...settings },
        systemPrompt,
        messages: structuredClone(requestMessages),
        tools: structuredClone(toolSchemas),
        headers: {},
        extraBody: {},
        signal,
        meta: { workspace, sessionId: current().id, kind: 'model' },
      };
      let usedTerminal = false;
      let reply;
      try {
        reply = await runModel(modelCtx, async () => {
          usedTerminal = true;
          const activeProvider = api.provider(modelCtx.provider) || provider;
          return await activeProvider.streamChat({
            settings: modelCtx.settings,
            messages: modelCtx.messages,
            signal: modelCtx.signal,
            tools: modelCtx.tools,
            systemPrompt: modelCtx.systemPrompt,
            headers: modelCtx.headers,
            extraBody: modelCtx.extraBody,
            onThinking,
            onDelta,
          });
        });
        if (!usedTerminal && reply) {
          if (reply.thinking) onThinking(reply.thinking, reply.thinking);
          const replyText = messageText(reply.content);
          if (replyText) onDelta(replyText, replyText);
        }
      } finally {
        if (thinkingStart && !thinkingLocked) {
          thinkingEnd = Date.now();
          thinkingLocked = true;
        }
        output.finish();
      }
      const calls = reply.tool_calls || [];
      const thinking = typeof reply.thinking === 'string' ? reply.thinking : '';
      const computedDuration = thinkingStart ? Math.max(0, thinkingEnd - thinkingStart) : undefined;
      const thinkingDurationMs = typeof reply.thinkingDurationMs === 'number' && Number.isFinite(reply.thinkingDurationMs) && reply.thinkingDurationMs >= 0
        ? reply.thinkingDurationMs
        : computedDuration;
      const assistant = { role: 'assistant', content: normalizeAssistantContent(reply) };
      if (thinking) {
        assistant.thinking = thinking;
        if (thinkingDurationMs !== undefined) assistant.thinkingDurationMs = thinkingDurationMs;
      }
      if (calls.length) assistant.tool_calls = calls;
      const displayReply = (thinking && thinkingDurationMs !== undefined && reply.thinkingDurationMs === undefined)
        ? { ...reply, thinkingDurationMs }
        : reply;
      output.result(displayReply, calls);
      messages.push(assistant);
      api.notify('message', assistant);
      if (!calls.length) { await persist(); break; }
      const pending = calls.map((call) => ({
        role: 'tool',
        tool_call_id: call.id,
        status: 'interrupted',
        content: 'Tool execution did not complete.',
      }));
      messages.push(...pending);
      await persist();
      for (const [index, call] of calls.entries()) {
        const name = call.function.name;
        const tool = tools.get(name);
        let args;
        try { args = JSON.parse(call.function.arguments || '{}') || {}; }
        catch { args = { raw: call.function.arguments }; }
        const record = pending[index];
        const baseApproval = Boolean(tool?.approval);
        const initialSummary = tool?.summary?.(args) || JSON.stringify(args).slice(0, 80);
        const toolCtx = {
          name,
          callId: call.id,
          args,
          summary: initialSummary,
          approval: baseApproval,
          signal,
          meta: { workspace, sessionId: current().id, kind: 'tool' },
        };
        let card;
        let cardShown = false;
        const ensureCard = () => {
          if (!cardShown) {
            cardShown = true;
            record.summary = toolCtx.summary || tool?.summary?.(toolCtx.args) || JSON.stringify(toolCtx.args).slice(0, 80);
            card = view.tool?.(name, record.summary);
          }
          return card;
        };
        let result, status = 'done';
        try {
          signal.throwIfAborted();
          if (used >= limit) throw new Error(`本轮工具调用已达上限（${limit} 次），未执行。`);
          used++;
          if (!tool) throw new Error(`未知工具：${name}`);
          const value = await runTool(toolCtx, async () => {
            signal.throwIfAborted();
            const needsApproval = baseApproval || Boolean(toolCtx.approval);
            if (toolCtx.summary === initialSummary && tool?.summary) {
              toolCtx.summary = tool.summary(toolCtx.args) || initialSummary;
            }
            const activeCard = ensureCard();
            if (needsApproval && permissionMode() !== 'allow' && !await activeCard?.approve?.(toolCtx.args, signal)) {
              throw new Error('User denied permission to run this tool.');
            }
            signal.throwIfAborted();
            return await tool.run(toolCtx.args, { signal, card: activeCard, view });
          });
          result = normalizeToolOutput(value);
        } catch (error) {
          status = 'error';
          result = `Error: ${error.message}`;
        }
        const activeCard = ensureCard();
        Object.assign(record, { content: result, status });
        await persist();
        activeCard?.output?.(result, status);
        api.notify('tool:result', { name, result, status });
      }
      signal.throwIfAborted();
      if (used >= limit) {
        view.note?.(`已达到本轮工具调用上限（${limit} 次）。可在设置中调整。`);
        break;
      }
    }
  };
  return {
    get busy() { return !!controller || tasks > 0; },
    setPaused(value) { paused = value; },
    stop() { controller?.abort(); },
    async task(run) {
      if (paused || controller || tasks) throw new Error('请等待当前操作完成');
      tasks++;
      try { return await run(); } finally { tasks--; }
    },
    async history(id) {
      await load();
      return structuredClone((id === undefined ? current() : findSession(id)).messages);
    },
    async importSessions(histories) {
      if (!Array.isArray(histories) || !histories.length) throw new Error('没有可导入的会话');
      const imported = histories.map((messages, index) => {
        if (!Array.isArray(messages) || !messages.every(validMessage)) throw new Error(`第 ${index + 1} 个会话的 messages 格式无效`);
        const title = titleFromContent(messages.find((message) => message.role === 'user')?.content);
        return { ...newSession(), title: title || `导入会话 ${index + 1}`, messages: structuredClone(messages) };
      });
      await this.task(() => changeSessions(() => { state.sessions = imported.concat(state.sessions); }));
      return imported.map(({ id }) => id);
    },
    async sessions() {
      await load();
      return { active: state.active, items: state.sessions.map(({ id, title }) => ({ id, title: title || '新会话' })) };
    },
    newSession() {
      return this.task(() => changeSessions(() => {
        const session = newSession();
        state.sessions.unshift(session);
        state.active = session.id;
      }));
    },
    forkSession(id) {
      return this.task(() => changeSessions(() => {
        const source = findSession(id);
        const fork = newSession();
        fork.title = `${(source.title || '新会话').slice(0, 73)} · Fork`;
        fork.messages = structuredClone(source.messages);
        state.sessions.unshift(fork);
        state.active = fork.id;
      }));
    },
    selectSession(id) {
      return this.task(() => changeSessions(() => { state.active = findSession(id).id; }));
    },
    renameSession(id, name) {
      return this.task(() => changeSessions(() => {
        const title = name.trim();
        if (!title || title.length > 80) throw new Error('会话名称须为 1–80 个字符');
        findSession(id).title = title;
      }));
    },
    deleteSession(id) {
      return this.task(() => changeSessions(() => {
        findSession(id);
        state.sessions = state.sessions.filter((item) => item.id !== id);
        if (!state.sessions.length) state.sessions.push(newSession());
        if (state.active === id) state.active = state.sessions[0].id;
      }));
    },
    async clear() { await changeSessions(() => { current().messages = []; }); },
    async replaceHistory(messages) {
      if (!Array.isArray(messages) || !messages.every(validMessage)) throw new Error('会话消息格式无效');
      await changeSessions(() => { current().messages = structuredClone(messages); });
      api.notify('history:changed');
    },
    async localTool({ name, input, summary, run, output }) {
      return this.task(async () => {
        const entry = { role: 'local_tool', name, input, summary, status: 'interrupted', content: '执行未完成' };
        (await history()).push(entry);
        await persist();
        try { Object.assign(entry, await run()); }
        catch (error) { Object.assign(entry, { status: 'error', content: error.message }); }
        await persist();
        output(entry.content, entry.status);
      });
    },
    async submit(input, view = {}) {
      if (paused || controller || tasks) throw new Error('请等待当前操作完成');
      const settings = api.settings();
      const limit = Number.isSafeInteger(settings.maxToolCalls) && settings.maxToolCalls > 0 ? settings.maxToolCalls : Infinity;
      const provider = api.provider(settings.provider);
      if (!provider || !settings.baseUrl || !settings.model) throw new Error('请先配置可用的模型提供商、API 地址和模型名');
      const baseSystemPrompt = `You are Lapis DoIt, a browser-native coding assistant. Inspect existing files before editing. Use the tools available in this workspace. ${api.runtime()?.instructions || ''}`;
      controller = new AbortController();
      const { signal } = controller;
      try {
        view.busy?.(true);
        const messages = await history();
        const userMessage = await runUserMessageTransformers({
          content: normalizeUserInput(input),
          kind: 'submit',
          settings,
          systemPrompt: baseSystemPrompt,
          messages,
          signal,
        });
        const userContent = userMessage.content;
        messages.push(userMessage);
        const untitled = !current().title;
        if (untitled) current().title = titleFromContent(userContent);
        view.user?.(userContent);
        api.notify('turn:start', { text: messageText(userContent), content: userContent });
        await persist();
        if (untitled) api.notify('sessions:changed');
        const injected = await runPromptInjectors({ input: userContent, kind: 'submit', settings, systemPrompt: baseSystemPrompt, messages, signal });
        const systemPrompt = [injected.topSystemPrompt, baseSystemPrompt, injected.bottomSystemPrompt].filter(Boolean).join('\n\n');
        await runLoop(messages, view, { limit, provider, settings, systemPrompt, signal, userPromptInjection: { top: injected.topUserPrompt, bottom: injected.bottomUserPrompt } });
      } finally {
        controller = null;
        view.busy?.(false);
        api.notify('turn:end');
      }
    },
    async retryLast(view = {}) {
      if (paused || controller || tasks) throw new Error('请等待当前操作完成');
      const settings = api.settings();
      const limit = Number.isSafeInteger(settings.maxToolCalls) && settings.maxToolCalls > 0 ? settings.maxToolCalls : Infinity;
      const provider = api.provider(settings.provider);
      if (!provider || !settings.baseUrl || !settings.model) throw new Error('请先配置可用的模型提供商、API 地址和模型名');
      const baseSystemPrompt = `You are Lapis DoIt, a browser-native coding assistant. Inspect existing files before editing. Use the tools available in this workspace. ${api.runtime()?.instructions || ''}`;
      const messages = await history();
      let lastUserIndex = -1;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user') { lastUserIndex = i; break; }
      }
      if (lastUserIndex < 0) throw new Error('没有可重试的用户消息');
      const userContent = messages[lastUserIndex].content;
      controller = new AbortController();
      const { signal } = controller;
      try {
        view.busy?.(true);
        const keptLocal = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'local_tool');
        messages.splice(lastUserIndex + 1, messages.length, ...keptLocal);
        await persist();
        api.notify('turn:start', { text: messageText(userContent), content: userContent, retry: true });
        const injected = await runPromptInjectors({ input: userContent, kind: 'retry', settings, systemPrompt: baseSystemPrompt, messages, signal });
        const systemPrompt = [injected.topSystemPrompt, baseSystemPrompt, injected.bottomSystemPrompt].filter(Boolean).join('\n\n');
        await runLoop(messages, view, { limit, provider, settings, systemPrompt, signal, userPromptInjection: { top: injected.topUserPrompt, bottom: injected.bottomUserPrompt } });
      } finally {
        controller = null;
        view.busy?.(false);
        api.notify('turn:end');
      }
    },
  };
}
