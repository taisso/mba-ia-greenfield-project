import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';

/** Removes every object under a prefix. Tests must pass a prefix they own. */
export async function deleteStoragePrefix(prefix: string): Promise<void> {
  if (!prefix) throw new Error('Refusing to delete the whole bucket');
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
    const { Contents = [] } = await client.send(
      new ListObjectsV2Command({ Bucket: config.bucket, Prefix: prefix }),
    );
    if (Contents.length === 0) return;
    await client.send(
      new DeleteObjectsCommand({
        Bucket: config.bucket,
        Delete: { Objects: Contents.map(({ Key }) => ({ Key: Key! })) },
      }),
    );
  } finally {
    client.destroy();
  }
}
