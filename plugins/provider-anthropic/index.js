import { fetchUpstreamModelInfo, fetchUpstreamModels, streamChat } from '../model-client.js';

export function activate(api) {
  api.registerProvider('anthropic', {
    label: 'Anthropic Messages API',
    fetchModels: (options) => fetchUpstreamModels({ ...options, provider: 'anthropic' }),
    fetchModelInfo: (options) => fetchUpstreamModelInfo({ ...options, provider: 'anthropic' }),
    streamChat: (options) => streamChat({ ...options, settings: { ...options.settings, provider: 'anthropic' } }),
  });
}
