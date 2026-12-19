import { defaultModalitiesForProvider } from '../../js/core/messages.js';
import { fetchUpstreamModelInfo, fetchUpstreamModels, streamChat } from '../model-client.js';

export function activate(api) {
  api.registerProvider('anthropic', {
    label: 'Anthropic Messages API',
    defaultModalities: defaultModalitiesForProvider('anthropic'),
    fetchModels: (options) => fetchUpstreamModels({ ...options, provider: 'anthropic', fetcher: api.fetch }),
    fetchModelInfo: (options) => fetchUpstreamModelInfo({ ...options, provider: 'anthropic', fetcher: api.fetch }),
    streamChat: (options) => streamChat({
      ...options,
      fetcher: api.fetch,
      settings: { ...options.settings, provider: 'anthropic' },
    }),
  });
}
