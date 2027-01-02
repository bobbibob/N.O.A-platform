import { hostsConfigured } from './netconfig.mjs';
// Links in push notifications: only https to an allowed host (our servers, Google Drive/Docs, GitHub).
// The app opens such a link on tap; anything else is rejected (explicit url) or ignored (url found in the text).
export const PUSH_LINK_HOSTS = new Set([...hostsConfigured('allowedHosts', []), 'drive.google.com', 'docs.google.com', 'github.com']);

export function pushLink(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\s<>"']/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !PUSH_LINK_HOSTS.has(url.hostname)) return null;
  return url.href;
}

// The first allowed https link in the notification text (trailing punctuation/markdown is not part of it).
export function linkFromText(text) {
  for (const match of String(text || '').matchAll(/https:\/\/[^\s<>"'«»]+/g)) {
    const link = pushLink(match[0].replace(/[)\].,;:!?*_`'"»]+$/, ''));
    if (link) return link;
  }
  return null;
}
