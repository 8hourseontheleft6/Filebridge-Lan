import { MAX_FOLDER_BYTES, MAX_FOLDER_FILES, validFolderPath } from '../../lib/folderPath.mjs';

/** Preflight the entire picker result before the first POST. Never flatten a bad entry. */
export function folderManifest(files: File[]) {
  if (!files.length) throw new Error('所选文件夹没有可上传的文件');
  if (files.length > MAX_FOLDER_FILES) throw new Error(`一次最多上传 ${MAX_FOLDER_FILES} 个文件，请分开选择子文件夹`);
  const root = files[0].webkitRelativePath?.split('/')[0];
  const paths = new Set<string>();
  const directories = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    const path = file.webkitRelativePath;
    if (!validFolderPath(path, file.name) || path.split('/')[0] !== root) {
      throw new Error(`无法保留「${file.name}」的目录，请检查文件名、路径长度和层级`);
    }
    const key = path.toLowerCase();
    if (paths.has(key) || directories.has(key)) throw new Error(`路径重名，请先重命名「${path}」`);
    for (let i = key.indexOf('/'); i >= 0; i = key.indexOf('/', i + 1)) {
      const parent = key.slice(0, i);
      if (paths.has(parent)) throw new Error(`文件与目录重名，请先重命名「${parent}」`);
      directories.add(parent);
    }
    paths.add(key);
    bytes += file.size;
    if (bytes > MAX_FOLDER_BYTES) throw new Error('一次最多上传 100 GiB，请分开选择子文件夹');
  }
  return { root, bytes, count: files.length };
}
