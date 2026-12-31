import {
  AbortMultipartUploadCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';

async function withClient<T>(
  run: (client: S3Client, bucket: string) => Promise<T>,
): Promise<T> {
  const config = storageConfig();
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKey,
      secretAccessKey: config.secretKey,
    },
  });
  try {
    return await run(client, config.bucket);
  } finally {
    client.destroy();
  }
}

/** Removes every object under a prefix. Tests must pass a prefix they own. */
export async function deleteStoragePrefix(prefix: string): Promise<void> {
  if (!prefix) throw new Error('Refusing to delete the whole bucket');
  await withClient(async (client, Bucket) => {
    const { Contents = [] } = await client.send(
      new ListObjectsV2Command({ Bucket, Prefix: prefix }),
    );
    if (Contents.length === 0) return;
    await client.send(
      new DeleteObjectsCommand({
        Bucket,
        Delete: { Objects: Contents.map(({ Key }) => ({ Key: Key! })) },
      }),
    );
  });
}

/** Leaves an upload as the storage does after its expiry. */
export async function abortUpload(
  key: string,
  uploadId: string,
): Promise<void> {
  await withClient((client, Bucket) =>
    client.send(
      new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }),
    ),
  );
}

export function putToSignedUrl(url: string, body: Buffer): Promise<Response> {
  return fetch(url, { method: 'PUT', body: new Uint8Array(body) });
}
