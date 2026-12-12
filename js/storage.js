/**
 * js/storage.js — Pure Browser Native Storage Layer
 * - localStorage: lightweight settings
 * - IndexedDB: chat history & session persistence
 * - OPFS (Origin Private File System): persistent workspace files
 */

const SETTINGS_KEY = 'portacode_settings_v1';
const FALLBACK_FS_KEY = 'portacode_fallback_fs_v1';
const DB_NAME = 'portacode_db';
const DB_VERSION = 1;
const STORE_HISTORY = 'history';

export const DEFAULT_SETTINGS = {
  provider: 'openai', // 'openai' | 'anthropic'
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: '',
  availableModels: [],
  reasoningEffort: 'off', // 'off' | 'low' | 'medium' | 'high'
  theme: 'system', // 'system' | 'light' | 'dark'
  autoApprove: false,
  maxToolCalls: 0,
  mcpUrl: '',
  mcpToken: '',
};

/* ---------------- 1. localStorage (Settings) ---------------- */

export function readSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const settings = raw && JSON.parse(raw);
    return settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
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
    ?? readLocalHistory(`portacode_sessions:${workspace}`);
  if (saved?.sessions?.length) return saved;
  const legacy = await historyRecord(workspace === 'default' ? 'current' : `workspace:${workspace}`).catch(() => null)
    ?? readLocalHistory(workspace === 'default' ? 'portacode_history_fallback' : `portacode_history_fallback:${workspace}`);
  const messages = Array.isArray(legacy) ? legacy : [];
  const title = messages.find((message) => message.role === 'user')?.content?.trim().slice(0, 32);
  return { active: 'initial', sessions: [{ id: 'initial', title: title || (messages.length ? '旧会话' : ''), messages }] };
}

export async function saveSessions(workspace, state) {
  try { await historyRecord(`sessions:${workspace}`, state); }
  catch { localStorage.setItem(`portacode_sessions:${workspace}`, JSON.stringify(state)); }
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

  async writeFile(relPath, content) {
    const clean = this.normalize(relPath);
    if (!clean) throw new Error('需要文件路径');

    if (this.mode !== 'opfs') {
      this.memoryMap.set(clean, content);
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
      return this.memoryMap.get(clean);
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

  async listAllFiles() {
    if (this.mode !== 'opfs') {
      return Array.from(this.memoryMap.keys()).sort();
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
        const content = await this.readFile(path);
        entries.push({ path, content });
      } catch { /* skip unreadable */ }
    }
    return entries;
  }
}
