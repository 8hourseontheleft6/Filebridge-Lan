// Wire paths use '/' on every platform. Keep in sync with hub/folders.rs.
export const MAX_FOLDER_FILES = 2000;
export const MAX_FOLDER_BYTES = 100 * 1024 ** 3;

export function validFolderPath(value, name) {
  if (typeof value !== 'string' || value.length > 512 || /[\\<>:"|?*\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/u.test(value)) return false;
  const parts = value.split('/');
  return parts.length >= 2 && parts.length <= 17 && parts.at(-1) === name && parts.every(part =>
    part.length > 0 && part.length <= 200 && part.trim() === part && !part.endsWith('.') &&
    !/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i.test(part.split('.')[0].trimEnd()));
}
