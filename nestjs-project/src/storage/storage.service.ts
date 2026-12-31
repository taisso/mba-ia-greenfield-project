import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { LIST_PARTS_PAGE_SIZE, S3_ERROR_NAMES } from './storage.constants';
import type {
  SignedUploadPart,
  SignGetUrlOptions,
  UploadedPart,
  UploadPartRequest,
} from './storage.types';

function isS3Error(err: unknown, ...names: string[]): boolean {
  return err instanceof Error && names.includes(err.name);
}

@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly bucket: string;
  private readonly client: S3Client;
  /** Only signs URLs: the host is part of the signature, and clients cannot reach the internal one. */
  private readonly publicClient: S3Client;

  constructor(
    @Inject(storageConfig.KEY)
    config: ConfigType<typeof storageConfig>,
  ) {
    this.bucket = config.bucket;
    this.client = this.createClient(config, config.endpoint);
    this.publicClient = this.createClient(config, config.publicEndpoint);
  }

  onModuleDestroy(): void {
    this.client.destroy();
    this.publicClient.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const { UploadId } = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!UploadId) throw new Error('Storage did not return an upload id');
    return UploadId;
  }

  /** Each URL only accepts a body of exactly `sizeBytes`. */
  async signUploadParts(
    key: string,
    uploadId: string,
    parts: UploadPartRequest[],
    expiresInSeconds: number,
  ): Promise<SignedUploadPart[]> {
    return Promise.all(
      parts.map(async (part) => ({
        ...part,
        url: await getSignedUrl(
          this.publicClient,
          new UploadPartCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumber: part.partNumber,
            ContentLength: part.sizeBytes,
          }),
          {
            expiresIn: expiresInSeconds,
            signableHeaders: new Set(['host', 'content-length']),
          },
        ),
      })),
    );
  }

  /** Returns `null` when the upload was completed, aborted or expired. */
  async listUploadedParts(
    key: string,
    uploadId: string,
  ): Promise<UploadedPart[] | null> {
    const parts: UploadedPart[] = [];
    let marker: string | undefined;

    try {
      do {
        const page = await this.client.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            MaxParts: LIST_PARTS_PAGE_SIZE,
            PartNumberMarker: marker,
          }),
        );
        for (const part of page.Parts ?? []) {
          parts.push({
            partNumber: part.PartNumber!,
            sizeBytes: part.Size!,
            etag: part.ETag!,
          });
        }
        marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
      } while (marker);
    } catch (err) {
      if (isS3Error(err, S3_ERROR_NAMES.NO_SUCH_UPLOAD)) return null;
      throw err;
    }

    return parts;
  }

  /** Returns `false` when the upload was already completed, aborted or expired. */
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: UploadedPart[],
  ): Promise<boolean> {
    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: [...parts]
              .sort((a, b) => a.partNumber - b.partNumber)
              .map((part) => ({
                PartNumber: part.partNumber,
                ETag: part.etag,
              })),
          },
        }),
      );
      return true;
    } catch (err) {
      if (isS3Error(err, S3_ERROR_NAMES.NO_SUCH_UPLOAD)) return false;
      throw err;
    }
  }

  /** Returns `null` when the object does not exist. */
  async getObjectSize(key: string): Promise<number | null> {
    try {
      const head = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return head.ContentLength ?? 0;
    } catch (err) {
      if (
        isS3Error(err, S3_ERROR_NAMES.NOT_FOUND, S3_ERROR_NAMES.NO_SUCH_KEY)
      ) {
        return null;
      }
      throw err;
    }
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async signGetUrl(key: string, options: SignGetUrlOptions): Promise<string> {
    return getSignedUrl(
      options.audience === 'public' ? this.publicClient : this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: options.contentType,
        ResponseContentDisposition: options.contentDisposition,
      }),
      { expiresIn: options.expiresInSeconds },
    );
  }

  private createClient(
    config: ConfigType<typeof storageConfig>,
    endpoint: string,
  ): S3Client {
    return new S3Client({
      endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
      // The default adds a checksum to presigned part URLs, computed without
      // the bytes the client will send.
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
  }
}
