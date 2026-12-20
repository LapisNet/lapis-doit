const JSZIP = 'https://esm.sh/jszip@3.10.1?bundle';
export const FILE_LIMIT = 5000;
const BYTE_LIMIT = 64 * 1024 * 1024;
const absolute = (path) => `/workspace/${path}`;
const parent = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

async function loadZip() {
  const module = await import(JSZIP);
  return module.default || module;
}

function checkPath(path) {
  if (!path || /[\\\0]|^[a-z]:/i.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`无效的相对路径：${path}`);
  }
  return path;
}

function workspacePath(value, allowRoot = false) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请提供工作区路径');
  if (allowRoot && ['.', '/workspace', '/workspace/'].includes(value)) return '';
  return checkPath(value.replace(/^\/workspace\//, '').replace(/\/$/, ''));
}

async function lookup(fs, path) {
  if (!path) return { type: 'directory' };
  try {
    const entries = await fs.listDirectory(absolute(parent(path)));
    return entries.find((entry) => entry.name === path.split('/').at(-1));
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
}

function checkSize(bytes) {
  if (bytes > BYTE_LIMIT) throw new Error('ZIP 内容超过 64 MiB 限制');
}

export async function createZip(fs, source, destination, directory, signal) {
  const Zip = await loadZip();
  const zip = new Zip();
  let count = 0, total = 0, entries = 0;
  const add = async (path, name, isDir) => {
    signal?.throwIfAborted();
    if (path === destination) throw new Error('压缩目标不能与源文件相同');
    if (++entries > FILE_LIMIT) throw new Error(`ZIP 最多支持 ${FILE_LIMIT} 项`);
    checkPath(name);
    if (isDir) {
      zip.folder(name);
      await walk(path);
    } else {
      checkSize(total + await fs.fileSize(absolute(path)));
      const data = await fs.readBytes(absolute(path));
      total += data.byteLength;
      checkSize(total);
      zip.file(name, data);
      count++;
    }
  };
  const walk = async (dir) => {
    for (const entry of await fs.listDirectory(absolute(dir))) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (path === destination) continue;
      const name = source ? path.slice(source.length + 1) : path;
      await add(path, name, entry.type === 'directory');
    }
  };
  if (directory) await walk(source);
  else await add(source, source.split('/').at(-1), false);
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  signal?.throwIfAborted();
  return { bytes, count };
}

// Limit actual output while inflating, independently of the sizes reported by the ZIP header.
function inflate(entry, budget, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const stream = entry.internalStream('uint8array');
    stream.on('data', (chunk) => {
      try {
        signal?.throwIfAborted();
        size += chunk.byteLength;
        checkSize(budget + size);
        chunks.push(chunk);
      } catch (error) {
        stream.pause();
        reject(error);
      }
    }).on('error', reject).on('end', () => {
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      resolve(bytes);
    }).resume();
  });
}

async function extractZip(fs, source, destination, signal) {
  // Allow room for DEFLATE overhead and the central directory.
  if (await fs.fileSize(absolute(source)) > BYTE_LIMIT + 8 * 1024 * 1024) throw new Error('ZIP 文件超过 72 MiB 限制');
  const Zip = await loadZip();
  const zip = await Zip.loadAsync(await fs.readBytes(absolute(source)));
  const entries = Object.values(zip.files);
  if (entries.length > FILE_LIMIT) throw new Error(`ZIP 最多支持 ${FILE_LIMIT} 项`);
  const files = new Map(), dirs = new Set(), seen = new Set();
  let total = 0;
  for (const entry of entries) {
    signal?.throwIfAborted();
    // JSZip normalizes relative components on load. Reject rewritten file names.
    if (entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name) throw new Error('ZIP 包含不安全的路径');
    const name = checkPath(entry.dir ? entry.name.replace(/\/$/, '') : entry.name);
    if (seen.has(name)) throw new Error(`ZIP 包含重复路径：${name}`);
    seen.add(name);
    if (entry.dir) dirs.add(name);
    else {
      const data = await inflate(entry, total, signal);
      total += data.byteLength;
      files.set(name, data);
    }
    for (let dir = parent(name); dir && !dirs.has(dir); dir = parent(dir)) {
      dirs.add(dir);
      if (dirs.size > FILE_LIMIT) throw new Error('ZIP 子目录过多');
    }
  }
  for (const dir of dirs) if (files.has(dir)) throw new Error(`ZIP 文件和目录重名：${dir}`);
  if (await lookup(fs, destination)) throw new Error('目标目录已存在');
  signal?.throwIfAborted();
  const root = absolute(destination);
  await fs.createDirectory(root);
  try {
    for (const dir of [...dirs].sort((a, b) => a.length - b.length)) {
      signal?.throwIfAborted();
      await fs.createDirectory(`${root}/${dir}`);
    }
    for (const [name, data] of files) {
      signal?.throwIfAborted();
      await fs.writeBytes(`${root}/${name}`, data);
    }
  } catch (error) {
    try { await fs.deleteDirectory(root); } catch { /* Preserve the extraction error. */ }
    throw error;
  }
  return `已解压 ${files.size} 个文件到 ${root}`;
}

export function registerArchiveTools(api, fs) {
  for (const name of ['zip_files', 'unzip_files']) {
    const pack = name === 'zip_files';
    api.registerTool({
      approval: true,
      schema: { type: 'function', function: {
        name, description: pack ? 'Compress a file or directory contents into a new ZIP in /workspace.' : 'Extract a ZIP into a new directory in /workspace.',
        parameters: { type: 'object', required: ['source', 'destination'], properties: {
          source: { type: 'string', description: pack ? 'Workspace file or directory, including /workspace' : 'Workspace ZIP file' },
          destination: { type: 'string', description: pack ? 'New ZIP file path' : 'New directory path; must not exist' },
        } },
      } },
      async run(args, { signal } = {}) {
        const source = workspacePath(args.source, true);
        const destination = workspacePath(args.destination);
        if ((pack ? destination : source).split('/').at(-1).toLowerCase().endsWith('.zip') === false) {
          throw new Error(pack ? '压缩目标必须使用 .zip 扩展名' : '解压源文件必须使用 .zip 扩展名');
        }
        if (await lookup(fs, destination)) throw new Error(`目标已存在：${absolute(destination)}`);
        if (!pack) return extractZip(fs, source, destination, signal);
        const entry = await lookup(fs, source);
        if (!entry) throw new Error(`源路径不存在：${absolute(source)}`);
        const { bytes, count } = await createZip(fs, source, destination, entry.type === 'directory', signal);
        await fs.createDirectory(absolute(parent(destination)));
        await fs.writeBytes(absolute(destination), bytes);
        return `已创建 ${absolute(destination)}，包含 ${count} 个文件`;
      },
    });
  }
}
