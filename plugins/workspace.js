// All built-in runtimes expose the same persistent text workspace, even before Wasm boots.
export function workspaceFiles(store) {
  const listFiles = async (dir = '.') => {
    const path = store.normalize(dir);
    return (await store.listAllFiles()).filter((file) => !path || file.startsWith(`${path}/`)).map((file) => `/workspace/${file}`);
  };
  const writeFile = async (path, content) => {
    if (typeof content !== 'string' || content.length > 2 * 1024 * 1024) throw new Error('只支持 2 MiB 以内的文本');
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
