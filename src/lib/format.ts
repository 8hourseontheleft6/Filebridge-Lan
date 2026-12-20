export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0B';
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)}MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--';
  if (seconds < 1) return '<1s';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  if (minutes < 60) return `${minutes}m ${secs}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Upload completion time from the Hub, in local time with seconds so two
 * uploads with the same filename remain distinguishable. Returns an empty
 * string for old or malformed metadata instead of displaying the epoch.
 */
export function formatUploadTime(value: number, now: number = Date.now()): string {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(now)) return '';
  const date = new Date(value);
  const reference = new Date(now);
  if (Number.isNaN(date.getTime()) || Number.isNaN(reference.getTime())) return '';

  const clock = `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`;
  const startOfDay = (item: Date) => new Date(item.getFullYear(), item.getMonth(), item.getDate()).getTime();
  const dayDifference = Math.round((startOfDay(reference) - startOfDay(date)) / 86_400_000);
  if (dayDifference === 0) return `今天 ${clock}`;
  if (dayDifference === 1) return `昨天 ${clock}`;

  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  if (date.getFullYear() === reference.getFullYear()) return `${monthDay} ${clock}`;
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())} ${clock}`;
}
