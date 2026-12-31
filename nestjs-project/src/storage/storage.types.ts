export interface UploadPartRequest {
  partNumber: number;
  sizeBytes: number;
}

export interface SignedUploadPart extends UploadPartRequest {
  url: string;
}

export interface UploadedPart extends UploadPartRequest {
  etag: string;
}

export interface SignGetUrlOptions {
  /** `public` URLs are for clients; `internal` ones for the API and the worker. */
  audience: 'public' | 'internal';
  expiresInSeconds: number;
  contentType?: string;
  contentDisposition?: string;
}
