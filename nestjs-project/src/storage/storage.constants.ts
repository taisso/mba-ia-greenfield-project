// S3 limits a ListParts page to 1000 entries.
export const LIST_PARTS_PAGE_SIZE = 1000;

export const S3_ERROR_NAMES = {
  NO_SUCH_UPLOAD: 'NoSuchUpload',
  NOT_FOUND: 'NotFound',
  NO_SUCH_KEY: 'NoSuchKey',
} as const;
