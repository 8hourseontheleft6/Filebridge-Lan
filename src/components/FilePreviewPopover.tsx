import { createPortal } from 'react-dom';
import { formatBytes, formatUploadTime } from '../lib/format';
import type { HubFile } from '../features/files/types';

export interface FilePreviewAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
}

export function FilePreviewPopover({ file, anchor }: { file: HubFile; anchor: FilePreviewAnchor }) {
  if (typeof window === 'undefined') return null;
  const width = Math.min(344, window.innerWidth - 24);
  const estimatedHeight = 210;
  const left = Math.min(Math.max(12, anchor.left), Math.max(12, window.innerWidth - width - 12));
  let top = anchor.bottom + 8;
  if (top + estimatedHeight > window.innerHeight - 12) {
    top = Math.max(12, anchor.top - estimatedHeight - 8);
  }
  const uploadTime = formatUploadTime(file.createdAt);
  const path = file.relativePath || file.name;

  return createPortal(
    <div
      className="file-preview-popover"
      role="tooltip"
      style={{ left, top, width }}
    >
      <div className="file-preview-head">
        <strong>{file.name}</strong>
        {file.relativePath && file.relativePath !== file.name && <span>{file.relativePath}</span>}
      </div>
      <dl className="file-preview-facts">
        <div><dt>路径</dt><dd title={path}>{path}</dd></div>
        <div><dt>大小</dt><dd>{formatBytes(file.size)}</dd></div>
        {uploadTime && <div><dt>上传</dt><dd>{uploadTime}</dd></div>}
        {file.mime && <div><dt>类型</dt><dd>{file.mime}</dd></div>}
        {file.sha256 && <div className="file-preview-hash"><dt>SHA-256</dt><dd>{file.sha256}</dd></div>}
      </dl>
    </div>,
    document.body,
  );
}
