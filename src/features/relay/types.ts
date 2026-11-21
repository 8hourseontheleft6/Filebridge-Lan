/** Relay transfer domain types shared by API, service, controller and UI. */

export interface CreatedTransfer {
  id: string;
  code: string;
  uploadToken: string;
  downloadToken: string;
  name: string;
  size: number;
  chunkSize: number;
  chunks: number;
  expiresAt: number;
  publicUrl: string;
}

export interface RelayMeta {
  id: string;
  code: string;
  name: string;
  size: number;
  chunkSize: number;
  chunks: number;
  completed: boolean;
  createdAt: number;
  expiresAt: number;
}

export interface RelayLink {
  code: string;
  key: string;
  token: string;
  hash: string;
}

/** Progress sample used by both directions; `startedAt` drives speed/ETA. */
export interface RelayProgress {
  loaded: number;
  total: number;
  startedAt: number;
}

/** Result of a completed send, everything needed to render the link card. */
export interface RelayResult {
  code: string;
  link: string;
  expiresAt: number;
  name: string;
  size: number;
  chunks: number;
  hash: string;
}

/** Minimal file surface the send pipeline needs; keeps the service testable. */
export interface RelayFileSource {
  name: string;
  size: number;
  read(start: number, end: number): Promise<ArrayBuffer>;
}
