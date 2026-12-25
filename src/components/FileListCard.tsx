import { Fragment, useEffect, useMemo, useRef, useState } from 'react';

import type { HubFile } from '../features/files/types';
import { hashPreview, latestUploadTime } from '../features/files/fileListDisplay';
import { formatBytes, formatUploadTime } from '../lib/format';
import { Icon } from './Icon';
import { InboxSendMenu } from './BrowserInbox';
import { FilePreviewPopover, type FilePreviewAnchor } from './FilePreviewPopover';

export interface FileListRow {
  key: string;
  item: HubFile;
  leaving: boolean;
}

interface FileListCardProps {
  files: HubFile[];
  fileRows: FileListRow[];
  selectedIds: Set<string>;
  allSelected: boolean;
  online: boolean | null;
  desktop: boolean;
  inboxToken?: string | null;
  needsPicker: boolean;
  nativePeerBatch: boolean;
  pendingFiles: File[];
  refreshSpinning: boolean;
  error: string;
  scanStatus?: string;
  savingId: string | null;
  batchSaving: boolean;
  batchDeleting: boolean;
  savedPaths: Record<string, string>;
  showHashes: boolean;
  onSelectFiles: (files: FileList | File[]) => void;
  folderEnabled: boolean;
  uploading: boolean;
  onSelectFolder: (files: File[]) => void;
  onToggleFolder: (id: string) => void;
  onUploadPending: () => void;
  onClearPending: () => void;
  onSaveSelected: () => void;
  onDeleteSelected: () => void;
  onToggleAll: () => void;
  onRefresh: () => void;
  onOpenDownloadDir: () => void;
  onToggleSelected: (id: string) => void;
  onSaveFile: (file: HubFile) => void;
  onOpenPath: (path: string) => void;
  onDeleteFile: (id: string) => void;
  downloadUrl: (file: HubFile) => string;
  onBrowserDownload: (file: HubFile) => void;
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  return ext ? ext.slice(0, 4).toUpperCase() : 'FILE';
}

function UploadTime({ value }: { value: number }) {
  const label = formatUploadTime(value);
  if (!label) return null;
  return (
    <time dateTime={new Date(value).toISOString()} title={`上传时间：${label}`} aria-label={`上传时间 ${label}`}>
      {label}
    </time>
  );
}

// Keep an interleaved upload together, without merging two folders with the same name.
function groupRows(rows: FileListRow[]) {
  const groups = new Map<string, FileListRow[]>();
  for (const row of rows) {
    const key = row.item.folderId ? `folder:${row.item.folderId}` : row.key;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return Array.from(groups.values()).flatMap(group => group.map((row, i) => ({
    ...row, members: i === 0 && row.item.folderId ? group.filter(member => !member.leaving) : [],
  })));
}

/** File list card: presentation and page-level button wiring only. */
export function FileListCard({
  files,
  fileRows,
  selectedIds,
  allSelected,
  online,
  desktop,
  inboxToken = null,
  needsPicker,
  nativePeerBatch,
  pendingFiles,
  refreshSpinning,
  error,
  scanStatus = '',
  savingId,
  batchSaving,
  batchDeleting,
  savedPaths,
  showHashes,
  onSelectFiles,
  folderEnabled,
  uploading,
  onSelectFolder,
  onToggleFolder,
  onUploadPending,
  onClearPending,
  onSaveSelected,
  onDeleteSelected,
  onToggleAll,
  onRefresh,
  onOpenDownloadDir,
  onToggleSelected,
  onSaveFile,
  onOpenPath,
  onDeleteFile,
  downloadUrl,
  onBrowserDownload,
}: FileListCardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const previewTimerRef = useRef<number | null>(null);
  const [preview, setPreview] = useState<{ file: HubFile; anchor: FilePreviewAnchor } | null>(null);
  const rows = useMemo(() => groupRows(fileRows), [fileRows]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const pendingFolder = pendingFiles[0]?.webkitRelativePath?.split('/')[0];
  const uploadDisabled = online === false || uploading || Boolean(pendingFolder) || Boolean(scanStatus);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const selecting = selectedIds.size > 0;
  const batchDisabled = online === false || batchSaving || batchDeleting || savingId !== null;
  const saveLabel = `${desktop || nativePeerBatch ? '保存所选' : '下载所选'} (${selectedIds.size})`;
  const zip = selectedIds.size > 1 || files.some(file => file.relativePath && selectedIds.has(file.id));
  const saveTitle = !desktop && !nativePeerBatch && zip ? `${saveLabel} · ZIP` : saveLabel;
  const deleteLabel = batchDeleting ? '删除中…' : `删除所选 (${selectedIds.size})`;

  const hidePreview = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPreview(null);
  };

  const showPreview = (file: HubFile, target: HTMLElement) => {
    if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = window.setTimeout(() => {
      const row = target.closest<HTMLElement>('.file-row') || target;
      setPreview({ file, anchor: row.getBoundingClientRect() });
      previewTimerRef.current = null;
    }, 280);
  };

  useEffect(() => () => {
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
  }, []);

  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [preview]);

  return (
    <article className="card files-card">
      <div className={`card-head files-card-head${selecting ? ' is-selecting' : folderEnabled ? ' has-folder-picker' : ''}`}>
        <div className="files-card-title">
          <h2>文件列表</h2>
          <span className="count-badge">{files.length}</span>
        </div>
        <div className="card-actions">
          {files.length > 0 && (
            <button
              type="button"
              className={`btn btn-ghost btn-icon-round files-select-all${allSelected ? ' is-active' : ''}`}
              onClick={onToggleAll}
              disabled={online === false}
              aria-pressed={allSelected}
              aria-label={allSelected ? '取消全选' : '全选'}
              title={allSelected ? '取消全选' : '全选'}
            >
              <Icon name="check" size={15} />
            </button>
          )}
          {desktop && inboxToken && selecting && (
            <InboxSendMenu
              token={inboxToken}
              fileIds={files.filter((file) => selectedIds.has(file.id)).map((file) => file.id)}
              disabled={online === false || batchDeleting}
            />
          )}
          <button
            type="button"
            className="btn btn-ghost btn-icon-round"
            onClick={selecting ? onSaveSelected : () => inputRef.current?.click()}
            disabled={selecting ? batchDisabled : uploadDisabled}
            aria-label={selecting ? saveLabel : '选择文件上传'}
            title={selecting ? saveTitle : '选择文件上传'}
          >
            <Icon name={selecting ? 'download' : 'plus'} size={15} />
          </button>
          {folderEnabled && !selecting && (
            <button type="button" className="btn btn-ghost btn-icon-round" aria-label="上传文件夹" title="上传文件夹"
              disabled={uploadDisabled || pendingFiles.length > 0} onClick={() => folderRef.current?.click()}>
              <Icon name="folder-upload" size={17} />
            </button>
          )}
          {(desktop || selecting) && (
            <button
              type="button"
              className={`btn btn-${selecting ? 'danger' : 'ghost'} btn-icon-round${selecting ? '' : ' files-open-directory'}`}
              onClick={selecting ? onDeleteSelected : onOpenDownloadDir}
              disabled={selecting && batchDisabled}
              title={selecting ? deleteLabel : '打开下载文件夹'}
              aria-label={selecting ? deleteLabel : '打开下载文件夹'}
            >
              <Icon name={selecting ? 'trash' : 'folder'} size={14} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-icon-round files-refresh"
            aria-label="刷新文件列表"
            title="刷新"
            onClick={onRefresh}
          >
            <Icon name="refresh" size={14} className={refreshSpinning ? 'is-spinning' : undefined} />
          </button>
        </div>
      </div>

      {online === false && (
        <p className="offline-cache-note" role="status">
          <Icon name="alert" size={14} /> 离线缓存，可能已过期
        </p>
      )}

      {folderEnabled && (
        <input ref={folderRef} type="file" multiple {...{ webkitdirectory: '' }} hidden
          disabled={uploadDisabled || pendingFiles.length > 0} aria-label="选择要上传的文件夹"
          onChange={event => {
            onSelectFolder(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }} />
      )}

      {needsPicker && !selecting && !pendingFolder && (
        <div className="ios-media-picker">
          <button type="button" className="btn btn-small btn-ghost" onClick={() => mediaInputRef.current?.click()} disabled={uploadDisabled}>
            选择照片 / 视频
          </button>
          <span>Safari 可连续选择多张；iCloud 照片请先下载原片</span>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        multiple
        disabled={online === false}
        aria-label="选择要上传的文件"
        style={{ display: 'none' }}
        onChange={(event) => {
          if (event.target.files && event.target.files.length > 0) {
            onSelectFiles(event.target.files);
          }
          event.target.value = '';
        }}
      />

      <input
        ref={mediaInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        disabled={online === false}
        aria-label="选择照片或视频"
        style={{ display: 'none' }}
        onChange={(event) => {
          if (event.target.files && event.target.files.length > 0) {
            onSelectFiles(event.target.files);
          }
          event.target.value = '';
        }}
      />

      {pendingFiles.length > 0 && (
        <div className="pending-files" role="status">
          {pendingFolder ? (
            <p className="folder-summary"><strong title={pendingFolder}>{pendingFolder}</strong>
              {pendingFiles.length} 个文件 · {formatBytes(pendingFiles.reduce((sum, file) => sum + file.size, 0))} · 不含空目录</p>
          ) : <p>已选择 {pendingFiles.length} 个文件，可继续添加后统一上传。</p>}
          <div className="pending-actions">
            {!pendingFolder && <button type="button" className="btn btn-small btn-ghost" onClick={() => mediaInputRef.current?.click()} disabled={uploadDisabled}>
              继续选择
            </button>}
            <button type="button" className="btn btn-small btn-primary" onClick={onUploadPending} disabled={online === false || uploading}>
              开始上传
            </button>
            <button type="button" className="btn btn-small btn-ghost" onClick={onClearPending}>
              清空
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-error form-error">{error}</p>}
      {scanStatus && <p className="folder-scan-status hint" role="status">{scanStatus}</p>}

      <div className={`file-list-wrap${files.length > 0 ? ' has-files' : ''}`}>
        <div className="file-list">
          {fileRows.length === 0 && (
            <p className="file-list-empty">
              拖入文件或点 <Icon name="plus" size={13} /> 上传{folderEnabled && <>，点 <Icon name="folder-upload" size={15} /> 选择文件夹</>}
            </p>
          )}
          {rows.map(({ key, item: file, leaving, members }) => {
            const folderExpanded = Boolean(file.folderId && expandedFolders.has(file.folderId));
            const groupSelected = members.length > 0 && members.every(row => selectedIds.has(row.item.id));
            const folderName = file.relativePath?.split('/')[0] || file.name;
            const folderUploadTime = latestUploadTime(members.map(member => member.item));
            const hash = hashPreview(file.sha256, showHashes);
            return (
            <Fragment key={key}>
            {members.length > 0 && file.folderId && (
              <div className="folder-group">
                <button type="button" className="folder-group-toggle"
                  aria-expanded={folderExpanded}
                  aria-label={`${folderExpanded ? '收起' : '展开'}文件夹 ${folderName}`}
                  onClick={() => setExpandedFolders(prev => {
                    const next = new Set(prev);
                    if (next.has(file.folderId!)) next.delete(file.folderId!);
                    else next.add(file.folderId!);
                    return next;
                  })}>
                  <Icon name="chevron-down" size={14} className="folder-group-chevron" />
                  <Icon name="folder" size={16} />
                  <span className="folder-group-main">
                    <strong title={folderName}>{folderName}</strong>
                    <span className="folder-group-meta">
                      <span className="folder-group-stats">
                        {members.length === file.folderCount ? `${members.length} 个文件` : `已有 ${members.length}/${file.folderCount} 个`}
                        {' · '}{formatBytes(members.reduce((sum, member) => sum + member.item.size, 0))}
                      </span>
                      {folderUploadTime !== null && <UploadTime value={folderUploadTime} />}
                    </span>
                  </span>
                </button>
                <button type="button" className="btn btn-small btn-ghost folder-group-select" disabled={batchDisabled}
                  aria-pressed={groupSelected}
                  aria-label={`${groupSelected ? '取消选择' : '选择'}文件夹 ${folderName} 中的全部文件`}
                  onClick={() => onToggleFolder(file.folderId!)}>
                  {groupSelected ? '取消选择' : '选择全部'}
                </button>
              </div>
            )}
            <div className={`reveal folder-member${leaving ? ' is-leaving' : ''}`}
              hidden={Boolean(file.folderId) && !folderExpanded}
              aria-hidden={leaving || (Boolean(file.folderId) && !folderExpanded) || undefined}>
              <div className={`file-item file-row${selectedIds.has(file.id) ? ' selected' : ''}`}>
                <label className="file-select-hit">
                  <input
                    type="checkbox"
                    className="file-select"
                    checked={selectedIds.has(file.id)}
                    onChange={() => onToggleSelected(file.id)}
                    disabled={online === false}
                    aria-label={`选择 ${file.relativePath || file.name}`}
                  />
                </label>
                <span className="file-icon file-ext" aria-hidden>{fileExtension(file.name)}</span>
                <div
                  className="file-main"
                  title={file.relativePath || file.name}
                  onMouseEnter={(event) => showPreview(file, event.currentTarget)}
                  onMouseLeave={hidePreview}
                >
                  <div className="file-name">{file.name}</div>
                  {file.relativePath && <div className="file-status folder-parent">{file.relativePath.slice(0, -file.name.length - 1)}</div>}
                  <div className="file-status file-meta">
                    {!file.folderId && <UploadTime value={file.createdAt} />}
                    <span>{formatBytes(file.size)}</span>
                    {hash && (
                      <span className="file-hash" title={`SHA-256: ${file.sha256}`}>
                        <span className="file-hash-label">SHA</span>
                        <span className="file-hash-value">{hash}</span>
                      </span>
                    )}
                  </div>
                </div>
                <div className="file-actions">
                  {desktop ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-small btn-ghost"
                        onClick={() => onSaveFile(file)}
                        disabled={online === false || savingId !== null || batchSaving || batchDeleting}
                        title={`保存 ${file.relativePath || file.name}`}
                      >
                        {savingId === file.id ? '保存中…' : savedPaths[file.id] ? '重新保存' : (<><Icon name="download" size={14} /> 保存</>)}
                      </button>
                      {savedPaths[file.id] && (
                        <button
                          type="button"
                          className="btn btn-icon"
                          onClick={() => onOpenPath(savedPaths[file.id])}
                          title="打开所在文件夹"
                          aria-label="打开所在文件夹"
                        >
                          <Icon name="folder" size={14} />
                        </button>
                      )}
                    </>
                  ) : (
                    <a
                      className={`btn btn-small btn-ghost${online === false ? ' is-disabled' : ''}`}
                      href={downloadUrl(file)}
                      download={file.name}
                      aria-disabled={online === false}
                      onClick={(event) => {
                        if (online === false) {
                          event.preventDefault();
                          return;
                        }
                        onBrowserDownload(file);
                      }}
                      title={`下载 ${file.relativePath || file.name}`}
                      aria-label={`下载 ${file.relativePath || file.name}`}
                    >
                      <Icon name="download" size={14} />
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn btn-icon"
                    onClick={() => onDeleteFile(file.id)}
                    disabled={online === false}
                    title={`删除 ${file.relativePath || file.name}`}
                    aria-label={`删除 ${file.relativePath || file.name}`}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
            </div>
            </Fragment>
            );
          })}
        </div>
      </div>
      {preview && <FilePreviewPopover file={preview.file} anchor={preview.anchor} />}
    </article>
  );
}
