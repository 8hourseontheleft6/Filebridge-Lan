import { MAX_FOLDER_BYTES, MAX_FOLDER_FILES } from '../../lib/folderPath.mjs';

export interface DropDirectoryReader {
  readEntries(success: (entries: DropFileSystemEntry[]) => void, error?: (reason: unknown) => void): void;
}

export interface DropFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?(success: (file: File) => void, error?: (reason: unknown) => void): void;
  createReader?(): DropDirectoryReader;
}

export interface FolderDropProgress {
  count: number;
  bytes: number;
}

export type DroppedUploadSelection =
  | { kind: 'files'; files: File[] }
  | { kind: 'folder'; rootName: string; files: File[]; bytes: number };

function readFileEntry(entry: DropFileSystemEntry): Promise<File> {
  if (!entry.file) return Promise.reject(new Error(`无法读取「${entry.name}」`));
  return new Promise((resolve, reject) => entry.file!(resolve, reject));
}

async function readAllChildren(reader: DropDirectoryReader): Promise<DropFileSystemEntry[]> {
  const children: DropFileSystemEntry[] = [];
  while (true) {
    const batch = await new Promise<DropFileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) return children;
    children.push(...batch);
  }
}

function attachRelativePath(file: File, relativePath: string): File {
  if (file.webkitRelativePath === relativePath) return file;
  try {
    Object.defineProperty(file, 'webkitRelativePath', {
      value: relativePath,
      configurable: true,
      enumerable: true,
    });
  } catch {
    throw new Error(`无法保留「${file.name}」的目录路径`);
  }
  if (file.webkitRelativePath !== relativePath) {
    throw new Error(`无法保留「${file.name}」的目录路径`);
  }
  return file;
}

export async function collectDroppedEntries(
  entries: DropFileSystemEntry[],
  onProgress?: (progress: FolderDropProgress) => void,
): Promise<DroppedUploadSelection> {
  if (entries.length === 0) throw new Error('没有可上传的文件');
  const directories = entries.filter((entry) => entry.isDirectory);
  const looseFiles = entries.filter((entry) => entry.isFile);
  if (directories.length > 0 && looseFiles.length > 0) {
    throw new Error('请分次拖入文件或文件夹');
  }
  if (directories.length > 1) {
    throw new Error('一次拖入一个文件夹');
  }
  if (directories.length === 0) {
    const files = await Promise.all(entries.map(readFileEntry));
    return { kind: 'files', files };
  }

  const root = directories[0];
  if (!root.createReader) throw new Error('当前浏览器无法读取文件夹');
  const files: File[] = [];
  let bytes = 0;

  const walk = async (entry: DropFileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await readFileEntry(entry);
      bytes += file.size;
      if (files.length >= MAX_FOLDER_FILES) {
        throw new Error(`一次最多上传 ${MAX_FOLDER_FILES} 个文件，请分开选择子文件夹`);
      }
      if (bytes > MAX_FOLDER_BYTES) {
        throw new Error('一次最多上传 100 GiB，请分开选择子文件夹');
      }
      const relativePath = entry.fullPath.replace(/^\/+/, '') || `${root.name}/${entry.name}`;
      files.push(attachRelativePath(file, relativePath));
      if (files.length % 50 === 0) {
        onProgress?.({ count: files.length, bytes });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      return;
    }
    if (entry.isDirectory) {
      if (!entry.createReader) throw new Error(`无法读取目录「${entry.name}」`);
      const children = await readAllChildren(entry.createReader());
      for (const child of children) await walk(child);
    }
  };

  await walk(root);
  onProgress?.({ count: files.length, bytes });
  return { kind: 'folder', rootName: root.name, files, bytes };
}
