// Runs after dotenv in both Jest configs.

// Keeps test jobs away from the video-worker container, which listens on the
// regular prefix of the same Redis.
process.env.QUEUE_PREFIX = 'streamtube-test';

// Tests act as the storage client from inside the container, where the public
// address (localhost) does not reach MinIO.
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT ?? 'http://minio:9000';
