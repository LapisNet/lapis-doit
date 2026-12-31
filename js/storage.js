/**
 * js/storage.js — Pure Browser Native Storage Layer
 * - localStorage: lightweight settings
 * - IndexedDB: chat history & session persistence
 * - OPFS (Origin Private File System): persistent workspace files
 */

import { messageText } from './core/messages.js';

const SETTINGS_KEY = 'lapis-doit_settings_v1';
const FALLBACK_FS_KEY = 'lapis-doit_fallback_fs_v1';
const DIRECTORY_PREFIX = '\0directory:';
const TEXT_PREFIX = '\0text:';
const DB_NAME = 'lapis-doit_db';
const DB_VERSION = 1;
const STORE_HISTORY = 'history';

export const DEFAULT_SETTINGS = {
  provider: 'openai', // 'openai' | 'anthropic'
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: '',
  availableModels: [],
  modelContextWindows: {},
  modelModalities: {},
  modelModalityOverrides: {},
  reasoningEffort: 'off', // 'off' | 'low' | 'medium' | 'high'
  theme: 'system', // 'system' | 'light' | 'dark'
  permissionMode: 'allow', // 'allow' | 'ask'
  autoApprove: true,
  maxToolCalls: 0,
  streamRenderIntervalMs: 20,
  contextWindow: 0,
  mcpUrl: '',
  mcpToken: '',
  mcpServers: [],
};

/* ---------------- 1. localStorage (Settings) ---------------- */

export function readSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const settings = raw && JSON.parse(raw);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
    if (!['allow', 'ask'].includes(settings.permissionMode) && typeof settings.autoApprove === 'boolean') {
      settings.permissionMode = settings.autoApprove ? 'allow' : 'ask';
    }
    return settings;
  } catch {
    return {};
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/* ---------------- 2. IndexedDB (Chat History) ---------------- */

function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_HISTORY)) {
        db.createObjectStore(STORE_HISTORY);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function historyRecord(key, value) {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_HISTORY, value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore(STORE_HISTORY);
      const req = value === undefined ? store.get(key) : store.put(value, key);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

function readLocalHistory(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

export async function loadSessions(workspace) {
  const saved = await historyRecord(`sessions:${workspace}`).catch(() => null)
    ?? readLocalHistory(`lapis-doit_sessions:${workspace}`);
  if (saved?.sessions?.length) return saved;
  const legacy = await historyRecord(workspace === 'default' ? 'current' : `workspace:${workspace}`).catch(() => null)
    ?? readLocalHistory(workspace === 'default' ? 'lapis-doit_history_fallback' : `lapis-doit_history_fallback:${workspace}`);
  const messages = Array.isArray(legacy) ? legacy : [];
  const firstUser = messages.find((message) => message.role === 'user');
  const title = firstUser ? messageText(firstUser.content).trim().slice(0, 32) : '';
  return { active: 'initial', sessions: [{ id: 'initial', title: title || (messages.length ? '旧会话' : ''), messages }] };
}

export async function saveSessions(workspace, state) {
  try { await historyRecord(`sessions:${workspace}`, state); }
  catch { localStorage.setItem(`lapis-doit_sessions:${workspace}`, JSON.stringify(state)); }
}

/* ---------------- 3. OPFS (Workspace Files) ---------------- */

export class WorkspaceOPFS {
  constructor(id = 'default') {
    this.directory = id === 'default' ? 'workspace' : `workspace-${id}`;
    this.fallbackKey = id === 'default' ? FALLBACK_FS_KEY : `${FALLBACK_FS_KEY}:${id}`;
    this.root = null;
    this.mode = 'init'; // 'opfs' | 'localstorage'
    this.memoryMap = new Map();
  }

  async init() {
    try {
      if (navigator.storage && typeof navigator.storage.getDirectory === 'function') {
        const rootDir = await navigator.storage.getDirectory();
        this.root = await rootDir.getDirectoryHandle(this.directory, { create: true });
        this.mode = 'opfs';
        return this.mode;
      }
    } catch (err) {
      console.warn('[storage] OPFS unavailable, falling back to localStorage:', err);
    }

    this.mode = 'localstorage';
    try {
      const saved = JSON.parse(localStorage.getItem(this.fallbackKey) || '{}');
      for (const [k, v] of Object.entries(saved)) {
        this.memoryMap.set(k, v);
      }
    } catch { /* ignore */ }
    return this.mode;
  }

  normalize(path) {
    if (typeof path !== 'string' || /[\\\0]/.test(path)) throw new Error('无效的工作区路径');
    if (path.startsWith('/') && path !== '/workspace' && !path.startsWith('/workspace/')) throw new Error('路径必须在 /workspace 内');
    const parts = path.replace(/^\/workspace(?:\/|$)/, '').split('/').filter((part) => part && part !== '.');
    if (parts.includes('..')) throw new Error('路径不能包含 ..');
    return parts.join('/');
  }

  _persistFallback() {
    try {
      const obj = Object.fromEntries(this.memoryMap.entries());
      localStorage.setItem(this.fallbackKey, JSON.stringify(obj));
    } catch { /* ignore quota */ }
  }

  _encodeFallbackText(value) {
    if (!value.startsWith('\0')) return value;
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return `${TEXT_PREFIX}${btoa(binary)}`;
  }

  _decodeFallbackText(value) {
    return typeof value === 'string' && value.startsWith(TEXT_PREFIX)
      ? new TextDecoder().decode(this._decodeBase64(value.slice(TEXT_PREFIX.length))) : value;
  }

  _ensureFallbackParents(clean) {
    const parts = clean.split('/');
    const missing = [];
    for (let index = 1; index < parts.length; index++) {
      const directory = parts.slice(0, index).join('/');
      if (this.memoryMap.has(directory)) throw new DOMException(`Not a directory: ${directory}`, 'TypeMismatchError');
      if (!this.memoryMap.has(`${DIRECTORY_PREFIX}${directory}`)) missing.push(directory);
    }
    if (this.memoryMap.has(`${DIRECTORY_PREFIX}${clean}`)) throw new DOMException(`Is a directory: ${clean}`, 'TypeMismatchError');
    for (const directory of missing) this.memoryMap.set(`${DIRECTORY_PREFIX}${directory}`, '');
  }

  async writeFile(relPath, content) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('需要文件路径');
    if (typeof content !== 'string') throw new Error('文本文件内容必须是字符串');

    if (this.mode !== 'opfs') {
      this._ensureFallbackParents(clean);
      this.memoryMap.set(clean, this._encodeFallbackText(content));
      this._persistFallback();
      return;
    }

    const parts = clean.split('/');
    const fileName = parts.pop();
    let dir = this.root;
    for (const part of parts) {
      if (!part) continue;
      dir = await dir.getDirectoryHandle(part, { create: true });
    }
    const fileHandle = await dir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
  }

  async readFile(relPath) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('需要文件路径');
    if (this.mode !== 'opfs') {
      if (!this.memoryMap.has(clean)) throw new Error(`File not found: ${clean}`);
      const value = this.memoryMap.get(clean);
      return typeof value === 'string' && value.startsWith('\0bytes:')
        ? new TextDecoder().decode(this._decodeBase64(value.slice(7))) : this._decodeFallbackText(value);
    }

    const parts = clean.split('/');
    const fileName = parts.pop();
    let dir = this.root;
    for (const part of parts) {
      if (!part) continue;
      dir = await dir.getDirectoryHandle(part);
    }
    const fileHandle = await dir.getFileHandle(fileName);
    const file = await fileHandle.getFile();
    return await file.text();
  }

  _decodeBase64(value) {
    const binary = atob(value);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  }

  async readBytes(relPath) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('需要文件路径');
    if (this.mode !== 'opfs') {
      if (!this.memoryMap.has(clean)) throw new Error(`File not found: ${clean}`);
      const value = this.memoryMap.get(clean);
      if (typeof value === 'string' && value.startsWith('\0bytes:')) return this._decodeBase64(value.slice(7));
      return new TextEncoder().encode(String(this._decodeFallbackText(value)));
    }
    const parts = clean.split('/');
    const fileName = parts.pop();
    let dir = this.root;
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    return new Uint8Array(await (await (await dir.getFileHandle(fileName)).getFile()).arrayBuffer());
  }

  async fileSize(relPath) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('需要文件路径');
    if (this.mode !== 'opfs') {
      const value = this.memoryMap.get(clean);
      if (value === undefined) throw new Error(`File not found: ${clean}`);
      return typeof value === 'string' && value.startsWith('\0bytes:')
        ? this._decodeBase64(value.slice(7)).byteLength : new TextEncoder().encode(String(this._decodeFallbackText(value))).byteLength;
    }
    const parts = clean.split('/'); const name = parts.pop(); let dir = this.root;
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle(name)).getFile()).size;
  }

  async writeBytes(relPath, bytes) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('需要文件路径');
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (data.byteLength > 32 * 1024 * 1024) throw new Error('单个文件不能超过 32 MiB');
    if (this.mode !== 'opfs') {
      if (data.byteLength > 512 * 1024) throw new Error('备用存储最多支持 512 KiB 二进制文件');
      this._ensureFallbackParents(clean);
      let binary = '';
      for (let offset = 0; offset < data.length; offset += 0x8000) {
        binary += String.fromCharCode(...data.subarray(offset, offset + 0x8000));
      }
      this.memoryMap.set(clean, `\0bytes:${btoa(binary)}`);
      this._persistFallback();
      return;
    }
    const parts = clean.split('/');
    const fileName = parts.pop();
    let dir = this.root;
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
    const writable = await (await dir.getFileHandle(fileName, { create: true })).createWritable();
    await writable.write(data);
    await writable.close();
  }

  async deleteFile(relPath) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('需要文件路径');
    if (this.mode !== 'opfs') {
      this.memoryMap.delete(clean);
      this._persistFallback();
      return;
    }
    const parts = clean.split('/');
    const fileName = parts.pop();
    let dir = this.root;
    for (const part of parts) {
      if (!part) continue;
      dir = await dir.getDirectoryHandle(part);
    }
    await dir.removeEntry(fileName, { recursive: true });
  }

  async createDirectory(relPath) {
    const clean = this.normalize(relPath);
    if (!clean) return;
    if (this.mode !== 'opfs') {
      const parts = clean.split('/');
      const paths = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
      for (let index = 0; index < paths.length; index++) {
        if (this.memoryMap.has(paths[index])) throw new DOMException(`File exists: ${paths[index]}`, 'TypeMismatchError');
        if (index < paths.length - 1 && this.memoryMap.has(`${DIRECTORY_PREFIX}${paths[index]}`)) continue;
      }
      for (const path of paths) this.memoryMap.set(`${DIRECTORY_PREFIX}${path}`, '');
      this._persistFallback();
      return;
    }
    let dir = this.root;
    for (const part of clean.split('/')) dir = await dir.getDirectoryHandle(part, { create: true });
  }

  async listDirectory(relPath = '') {
    const clean = this.normalize(relPath);
    if (this.mode !== 'opfs') {
      if (clean && ![...this.memoryMap.keys()].some((key) => {
        const explicit = key.startsWith(DIRECTORY_PREFIX);
        const path = explicit ? key.slice(DIRECTORY_PREFIX.length) : key;
        return explicit ? path === clean || path.startsWith(`${clean}/`) : path.startsWith(`${clean}/`);
      })) throw new DOMException(`Directory not found: ${clean}`, 'NotFoundError');
      const entries = new Map();
      const addPath = (path, kind) => {
        const prefix = clean ? `${clean}/` : '';
        if (!path.startsWith(prefix) || path === clean) return;
        const rest = path.slice(prefix.length);
        const slash = rest.indexOf('/');
        const name = slash < 0 ? rest : rest.slice(0, slash);
        const type = kind === 'directory' || slash >= 0 ? 'directory' : 'file';
        entries.set(name, { name, type, path: clean ? `${clean}/${name}` : name });
      };
      for (const path of this.memoryMap.keys()) {
        if (path.startsWith(DIRECTORY_PREFIX)) addPath(path.slice(DIRECTORY_PREFIX.length), 'directory');
        else addPath(path, 'file');
      }
      return [...entries.values()].sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1);
    }
    let dir = this.root;
    for (const part of clean ? clean.split('/') : []) dir = await dir.getDirectoryHandle(part);
    const result = [];
    for await (const [name, handle] of dir.entries()) result.push({ name, type: handle.kind, path: clean ? `${clean}/${name}` : name });
    return result.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1);
  }

  async listAllDirectories() {
    if (this.mode !== 'opfs') {
      const result = new Set();
      for (const key of this.memoryMap.keys()) {
        const explicit = key.startsWith(DIRECTORY_PREFIX);
        const path = explicit ? key.slice(DIRECTORY_PREFIX.length) : key;
        const parts = path.split('/');
        for (let index = 1; index < parts.length; index++) result.add(parts.slice(0, index).join('/'));
        if (explicit) result.add(path);
      }
      return [...result].sort();
    }
    const result = [];
    const walk = async (dir, prefix) => {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind !== 'directory') continue;
        const path = prefix ? `${prefix}/${name}` : name;
        result.push(path);
        await walk(handle, path);
      }
    };
    await walk(this.root, '');
    return result.sort();
  }

  async deleteDirectory(relPath) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('不能删除工作区根目录');
    if (this.mode !== 'opfs') {
      for (const key of [...this.memoryMap.keys()]) {
        const path = key.startsWith(DIRECTORY_PREFIX) ? key.slice(DIRECTORY_PREFIX.length) : key;
        if (path === clean || path.startsWith(`${clean}/`)) this.memoryMap.delete(key);
      }
      this._persistFallback();
      return;
    }
    const parts = clean.split('/');
    const name = parts.pop();
    let dir = this.root;
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    await dir.removeEntry(name, { recursive: true });
  }

  async listAllFiles() {
    if (this.mode !== 'opfs') {
      return Array.from(this.memoryMap.keys()).filter((path) => !path.startsWith(DIRECTORY_PREFIX)).sort();
    }
    const files = [];
    const walk = async (dirHandle, prefix) => {
      for await (const [name, handle] of dirHandle.entries()) {
        const full = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'file') {
          files.push(full);
        } else if (handle.kind === 'directory') {
          await walk(handle, full);
        }
      }
    };
    await walk(this.root, '');
    return files.sort();
  }

  async exportAllEntries() {
    const paths = await this.listAllFiles();
    const entries = [];
    for (const path of paths) {
      try {
        const bytes = await this.readBytes(path);
        const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)) continue;
        entries.push({ path, content });
      } catch { /* skip unreadable */ }
    }
    return entries;
  }
}
