import { fetchUpstreamModelInfo, fetchUpstreamModels, streamChat } from '../model-client.js';

export function activate(api) {
  api.registerProvider('openai', {
    label: 'OpenAI 兼容',
    fetchModels: (options) => fetchUpstreamModels({ ...options, provider: 'openai' }),
    fetchModelInfo: (options) => fetchUpstreamModelInfo({ ...options, provider: 'openai' }),
    streamChat: (options) => streamChat({ ...options, settings: { ...options.settings, provider: 'openai' } }),
  });
}
