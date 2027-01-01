// Shared model capability / permission helpers.

import { effectiveModelModalities } from '../../js/core/messages.js';
import { INPUT_MODALITY_KEYS } from './constants.js';

export const permissionModeOf = (settings) => {
  if (settings.permissionMode === 'allow' || settings.permissionMode === 'ask') return settings.permissionMode;
  return settings.autoApprove ? 'allow' : 'ask';
};

export const effectiveModalities = (api, s = api.settings()) => effectiveModelModalities(s, s.provider, s.model);

export const formatInputModalities = (input) =>
  `Input: [${['text', ...INPUT_MODALITY_KEYS.filter((k) => input.includes(k))].join(', ')}]`;
