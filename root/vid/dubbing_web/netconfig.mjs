// Параметры сети (network.json). На VPS1 файла нет — все значения остаются прежними (fallback).
import fs from 'node:fs';

export const NETWORK_FILE = process.env.NOA_NETWORK_FILE || '/root/.config/noa/network.json';
let cache;

export function networkConfig() {
  if (cache !== undefined) return cache;
  try { cache = JSON.parse(fs.readFileSync(NETWORK_FILE, 'utf8')); } catch { cache = null; }
  return cache;
}

export function reloadNetworkConfig() { cache = undefined; return networkConfig(); }

// Значение из network.json или прежнее значение VPS1.
export function configured(key, fallback) {
  const value = networkConfig()?.[key];
  return value === undefined || value === null || (Array.isArray(value) && !value.length) ? fallback : value;
}

// Адреса серверов (hosts.json): отдельный файл, чтобы его наличие не превращало сеть в «настроенную» (network.json).
// Формат: { "allowedHosts": [...], "serverCards": [[id, group, title, note, url], ...], "canonicalOrigin": "https://..." }
export const HOSTS_FILE = process.env.NOA_HOSTS_FILE || '/root/.config/noa/hosts.json';
let hostsCache;
export function hostsConfig() {
  if (hostsCache !== undefined) return hostsCache;
  try { hostsCache = JSON.parse(fs.readFileSync(HOSTS_FILE, 'utf8')); } catch { hostsCache = null; }
  return hostsCache;
}
export function hostsConfigured(key, fallback) {
  const value = hostsConfig()?.[key];
  return value === undefined || value === null || (Array.isArray(value) && !value.length) ? configured(key, fallback) : value;
}

// Публичный адрес ЭТОЙ сети (изоляция #150): network.json origin → DUBBING_PUBLIC_URL → адрес центра только на самом центре (NOA_NETWORK не задан).
// В любой другой сети без адреса возвращается '' — адрес центра подставлять нельзя.
export const CENTER_ORIGIN = 'https://192.0.2.10';
export function publicOrigin(centerFallback = CENTER_ORIGIN) {
  const v = configured('origin', '') || process.env.DUBBING_PUBLIC_URL || '';
  if (v) return String(v).replace(/\/+$/, '');
  const net = process.env.NOA_NETWORK;
  return !net || net === '*' ? centerFallback : '';
}
