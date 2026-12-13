import assert from 'node:assert/strict';
import test from 'node:test';

import { BATCH_DOWNLOAD_NAME, batchDownloadFilename } from './filesApi.ts';

function file(id, folderId, relativePath) {
  return { id, name: relativePath.split('/').at(-1), folderId, relativePath, size: 1, sha256: 'a', mime: '', createdAt: 0 };
}

test('a selection inside one folder uses the folder root as the archive name', () => {
  const files = [
    file('a', 'folder-a', '项目资料/图纸/说明.txt'),
    file('b', 'folder-a', '项目资料/样本/说明.txt'),
  ];
  assert.equal(batchDownloadFilename(files), '项目资料.zip');
  assert.equal(batchDownloadFilename([files[0]]), '项目资料.zip');
});

test('mixed folders and malformed roots keep the generic archive name', () => {
  assert.equal(batchDownloadFilename([
    file('a', 'folder-a', '项目资料/a.txt'),
    file('b', 'folder-b', '项目资料/b.txt'),
  ]), BATCH_DOWNLOAD_NAME);
  assert.equal(batchDownloadFilename([
    file('a', 'folder-a', '项目资料/a.txt'),
    file('b', 'folder-a', '另一个目录/b.txt'),
  ]), BATCH_DOWNLOAD_NAME);
  assert.equal(batchDownloadFilename([
    file('a', 'folder-a', '../项目资料/a.txt'),
  ]), BATCH_DOWNLOAD_NAME);
});

test('a folder already ending in .zip is not double-suffixed', () => {
  assert.equal(batchDownloadFilename([
    file('a', 'folder-a', '归档.ZIP/a.txt'),
    file('b', 'folder-a', '归档.ZIP/b.txt'),
  ]), '归档.ZIP');
});
