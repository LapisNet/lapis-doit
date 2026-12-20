function normalizeOptions(value) {
  return Array.isArray(value) ? value.map((option) => String(option)).filter(Boolean).slice(0, 20) : [];
}

function normalizeQuestion(value) {
  if (typeof value === 'string') {
    const question = value.trim();
    return question ? { question, options: [], multiple: false, placeholder: '' } : null;
  }
  if (!value || typeof value !== 'object') return null;
  const question = String(value.question ?? value.prompt ?? value.text ?? '').trim();
  if (!question) return null;
  return {
    id: value.id !== undefined && value.id !== null && String(value.id).trim() ? String(value.id).trim() : '',
    question,
    options: normalizeOptions(value.options ?? value.choices),
    multiple: !!value.multiple,
    placeholder: value.placeholder ? String(value.placeholder) : '',
  };
}

function formatAnswer(answer) {
  return Array.isArray(answer) ? answer.join('、') : String(answer ?? '');
}

export function activate(api) {
  api.registerTool({
    schema: { type: 'function', function: {
      name: 'ask_user',
      description: 'Ask the user one or more questions and wait for their answers. Supports single question with optional choices, free-text answers, multi-select questions (multiple: true), and asking multiple questions at once via questions[]. Use questions[] for multiple questions in one call.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Single question to ask the user; alternatively use questions[]' },
          options: { type: 'array', items: { type: 'string' }, description: 'Optional suggested answers for the single question' },
          multiple: { type: 'boolean', description: 'Allow selecting multiple options for the single question' },
          placeholder: { type: 'string', description: 'Placeholder text for the single answer input' },
          questions: {
            type: 'array',
            description: 'Ask multiple questions in one call. Each item has question and optional id, options, multiple, placeholder.',
            items: {
              type: 'object',
              required: ['question'],
              properties: {
                id: { type: 'string', description: 'Optional identifier for the question' },
                question: { type: 'string', description: 'Question text' },
                options: { type: 'array', items: { type: 'string' }, description: 'Optional choices' },
                multiple: { type: 'boolean', description: 'Allow selecting multiple choices for this question' },
                placeholder: { type: 'string', description: 'Placeholder for the answer input' },
              },
            },
          },
        },
      },
    } },
    approval: false,
    summary: (args) => {
      const questions = Array.isArray(args.questions) ? args.questions : [];
      const first = questions.length
        ? (typeof questions[0] === 'string' ? questions[0] : questions[0]?.question ?? questions[0]?.prompt ?? '')
        : args.question;
      const suffix = questions.length > 1 ? ` 等 ${questions.length} 题` : args.multiple ? '（多选）' : '';
      return `${String(first || '向用户提问').slice(0, 100)}${suffix}`;
    },
    async run(args, { signal, card } = {}) {
      const ui = api.service('base-ui/v1');
      const prompt = typeof card?.prompt === 'function'
        ? (options) => card.prompt(options, signal)
        : typeof ui?.prompt === 'function'
          ? (options) => ui.prompt({ ...options, signal })
          : null;
      if (!prompt) throw new Error('ask_user 需要可用的 base-ui 界面');
      const promptOptions = { title: 'AI 向你提问' };
      if (Array.isArray(args.questions) && args.questions.length) {
        const questions = args.questions.map(normalizeQuestion).filter(Boolean);
        if (!questions.length) throw new Error('questions 需要包含至少一个有效问题');
        const answers = await prompt({ ...promptOptions, questions });
        if (answers === null || answers === undefined) throw new Error('用户取消了回答');
        const lines = questions.map((item, index) => {
          const answer = Array.isArray(answers) ? answers[index] : undefined;
          return `${item.id || index + 1}. ${item.question}\n回答：${formatAnswer(answer)}`;
        });
        return `用户回答：\n${lines.join('\n')}`;
      }
      const question = String(args.question ?? '').trim();
      if (!question) throw new Error('question 不能为空');
      const multiple = !!args.multiple;
      const answer = await prompt({
        ...promptOptions,
        message: question,
        options: normalizeOptions(args.options ?? args.choices),
        multiple,
        placeholder: args.placeholder || '输入回答…',
      });
      if (answer === null || answer === undefined) throw new Error('用户取消了回答');
      return `用户回答：${formatAnswer(answer)}`;
    },
  });
}
