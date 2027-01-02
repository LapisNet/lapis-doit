import { httpUrl } from './sources.js';

export function workspaceNetworkPolicy(settings, workspace) {
  const policies = settings?.networkPolicies;
  return policies && Object.hasOwn(policies, workspace.id) ? policies[workspace.id] : workspace.network;
}

export function proxyTemplate(value) {
  if (typeof value !== 'string') return '';
  const template = value.trim();
  if (!template) return '';
  if (!/\{url(?:Encoded)?\}/.test(template)) {
    throw new Error('代理 URL 需要包含 {url} 或 {urlEncoded} 占位符');
  }
  httpUrl(template
    .replaceAll('{urlEncoded}', encodeURIComponent('https://example.com/'))
    .replaceAll('{url}', 'https://example.com/'));
  return template;
}

export function proxiedUrl(template, target) {
  const url = target instanceof URL ? target : httpUrl(target);
  if (!template) return url.href;
  return httpUrl(template
    .replaceAll('{urlEncoded}', encodeURIComponent(url.href))
    .replaceAll('{url}', url.href)).href;
}
