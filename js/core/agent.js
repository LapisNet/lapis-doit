import { loadSessions, saveSessions } from '../storage.js';

const quiet = () => {};
const nullView = { thinking: quiet, delta: quiet, finish: quiet, result: quiet };

function validMessage(message) {
  if (!message || !['user', 'assistant', 'tool', 'local_tool', 'system'].includes(message.role)) return false;
  if (typeof message.content !== 'string' && !(message.role === 'assistant' && message.content === null && message.tool_calls?.length)) return false;
  if (message.role === 'tool' && typeof message.tool_call_id !== 'string') return false;
  return message.tool_calls == null || (message.role === 'assistant' && Array.isArray(message.tool_calls) &&
    message.tool_calls.every((call) => typeof call?.id === 'string' && typeof call.function?.name === 'string' &&
      typeof call.function.arguments === 'string'));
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
        const title = messages.find((message) => message.role === 'user')?.content.trim().replace(/\s+/g, ' ').slice(0, 32);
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
    async submit(text, view = {}) {
      if (paused || controller || tasks) throw new Error('请等待当前操作完成');
      const settings = api.settings();
      const limit = Number.isSafeInteger(settings.maxToolCalls) && settings.maxToolCalls > 0 ? settings.maxToolCalls : Infinity;
      let used = 0;
      const provider = api.provider(settings.provider);
      if (!provider || !settings.baseUrl || !settings.model) throw new Error('请先配置可用的模型提供商、API 地址和模型名');
      const permissionMode = () => {
        const currentSettings = api.settings();
        if (currentSettings.permissionMode === 'allow' || currentSettings.permissionMode === 'ask') return currentSettings.permissionMode;
        return currentSettings.autoApprove ? 'allow' : 'ask';
      };
      const systemPrompt = `You are PortaCode, a browser-native coding assistant. Inspect existing files before editing. Use the tools available in this workspace. ${api.runtime()?.instructions || ''}`;
      let contextNotified = false;
      controller = new AbortController();
      const { signal } = controller;
      try {
        view.busy?.(true);
        const messages = await history();
        messages.push({ role: 'user', content: text });
        const untitled = !current().title;
        if (untitled) current().title = text.trim().replace(/\s+/g, ' ').slice(0, 32);
        view.user?.(text);
        api.notify('turn:start', { text });
        await persist();
        if (untitled) api.notify('sessions:changed');
        while (true) {
          signal.throwIfAborted();
          const tools = listTools();
          const output = view.assistant?.() || nullView;
          const visible = messages.filter((message) => message.role !== 'local_tool');
          const context = api.service?.('context-manager/v1');
          let requestMessages = visible;
          if (context?.prepare) {
            const managed = await context.prepare(visible, { settings, systemPrompt, tools: [...tools.values()].map((t) => t.schema), signal });
            requestMessages = Array.isArray(managed) ? managed : managed?.messages ?? visible;
            if (!contextNotified && managed?.compacted) {
              contextNotified = true;
              view.note?.('上下文接近上限，已自动压缩较早消息后继续。可使用 /compact 手动压缩。');
            }
          }
          let reply;
          try {
            reply = await provider.streamChat({
              settings, messages: requestMessages, signal, tools: [...tools.values()].map((t) => t.schema),
              systemPrompt,
              onThinking: (_, full) => output.thinking(full), onDelta: (_, full) => output.delta(full),
            });
          } finally { output.finish(); }
          const calls = reply.tool_calls || [];
          const assistant = { role: 'assistant', content: reply.content || '' };
          if (calls.length) assistant.tool_calls = calls;
          output.result(reply, calls);
          messages.push(assistant);
          api.notify('message', assistant);
          if (!calls.length) { await persist(); break; }
          const pending = calls.map((call) => ({ role: 'tool', tool_call_id: call.id, status: 'interrupted', content: 'Tool execution did not complete.' }));
          messages.push(...pending);
          await persist();
          for (const [index, call] of calls.entries()) {
            const name = call.function.name;
            const tool = tools.get(name);
            let args;
            try { args = JSON.parse(call.function.arguments || '{}') || {}; }
            catch { args = { raw: call.function.arguments }; }
            const record = pending[index];
            record.summary = tool?.summary?.(args) || JSON.stringify(args).slice(0, 80);
            const card = view.tool?.(name, record.summary);
            let result, status = 'done';
            try {
              signal.throwIfAborted();
              if (used >= limit) throw new Error(`本轮工具调用已达上限（${limit} 次），未执行。`);
              used++;
              if (!tool) throw new Error(`未知工具：${name}`);
              if (tool.approval && permissionMode() !== 'allow' && !await card?.approve?.(args, signal)) throw new Error('User denied permission to run this tool.');
              signal.throwIfAborted();
              const value = await tool.run(args, { signal });
              result = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
            } catch (error) {
              status = 'error';
              result = `Error: ${error.message}`;
            }
            Object.assign(record, { content: result, status });
            await persist();
            card?.output?.(result, status);
            api.notify('tool:result', { name, result, status });
          }
          signal.throwIfAborted();
          if (used >= limit) {
            view.note?.(`已达到本轮工具调用上限（${limit} 次）。可在设置中调整。`);
            break;
          }
        }
      } finally {
        controller = null;
        view.busy?.(false);
        api.notify('turn:end');
      }
    },
  };
}
