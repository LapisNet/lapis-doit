// All built-in runtimes expose the same persistent text workspace, even before Wasm boots.
export const DEFAULT_MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

function positiveBytes(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function envBytes(value) {
  if (typeof value !== 'string') return 0;
  const number = Number.parseInt(value.trim(), 10);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

export function workspaceFileLimit(api) {
  return positiveBytes(api.settings?.().maxTextFileBytes) ||
    envBytes(api.config?.workspace?.env?.maxTextFileBytes) ||
    DEFAULT_MAX_TEXT_FILE_BYTES;
}

export function workspaceFiles(store, maxTextFileBytes = DEFAULT_MAX_TEXT_FILE_BYTES) {
  const readLimit = () => {
    const value = typeof maxTextFileBytes === 'function' ? maxTextFileBytes() : maxTextFileBytes;
    return positiveBytes(value) || DEFAULT_MAX_TEXT_FILE_BYTES;
  };
  const listFiles = async (dir = '.') => {
    const path = store.normalize(dir);
    return (await store.listAllFiles()).filter((file) => !path || file.startsWith(`${path}/`)).map((file) => `/workspace/${file}`);
  };
  const writeFile = async (path, content) => {
    const limit = readLimit();
    if (typeof content !== 'string' || new TextEncoder().encode(content).byteLength > limit) {
      throw new Error(`只支持 ${limit} 字节以内的文本（workspace.env.maxTextFileBytes）`);
    }
    await store.writeFile(path, content);
    return `/workspace/${store.normalize(path)}`;
  };
  return {
    readFile: (path) => store.readFile(path), writeFile, listFiles,
    readBytes: (path) => store.readBytes(path), writeBytes: (path, bytes) => store.writeBytes(path, bytes), fileSize: (path) => store.fileSize(path),
    deleteFile: (path) => store.deleteFile(path),
    listDirectory: (path = '.') => store.listDirectory(path),
    createDirectory: (path) => store.createDirectory(path), deleteDirectory: (path) => store.deleteDirectory(path),
    sync: async () => (await store.listAllFiles()).length,
  };
}
