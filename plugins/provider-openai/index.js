import { defaultModalitiesForProvider } from '../../js/core/messages.js';
import { fetchUpstreamModelInfo, fetchUpstreamModels, streamChat } from '../model-client.js';

export function activate(api) {
  api.registerProvider('openai', {
    label: 'OpenAI 兼容',
    defaultModalities: defaultModalitiesForProvider('openai'),
    fetchModels: (options) => fetchUpstreamModels({ ...options, provider: 'openai', fetcher: api.fetch }),
    fetchModelInfo: (options) => fetchUpstreamModelInfo({ ...options, provider: 'openai', fetcher: api.fetch }),
    streamChat: (options) => streamChat({
      ...options,
      fetcher: api.fetch,
      settings: { ...options.settings, provider: 'openai' },
    }),
  });
}
