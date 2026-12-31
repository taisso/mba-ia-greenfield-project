import { ProcessFailedError, runProcess } from './process-runner';

const options = { timeoutMs: 5_000, maxOutputBytes: 1_000 };
const node = (script: string, overrides = {}) =>
  runProcess(process.execPath, ['-e', script], { ...options, ...overrides });

describe('runProcess', () => {
  it('should resolve with the standard output', async () => {
    const output = await node('process.stdout.write("hello")');

    expect(output.toString()).toBe('hello');
  });

  it('should not interpret arguments with a shell', async () => {
    const output = await runProcess('echo', ['$(id); rm -rf x'], options);

    expect(output.toString().trim()).toBe('$(id); rm -rf x');
  });

  it('should reject with the end of stderr when the exit code is not zero', async () => {
    const error = await node('console.error("boom"); process.exit(3)').catch(
      (err: unknown) => err,
    );

    expect(error).toBeInstanceOf(ProcessFailedError);
    expect((error as Error).message).toContain('exited with code 3: boom');
  });

  it('should remove URL signatures from the error', async () => {
    const error = (await node(
      'console.error("http://minio/k?X-Amz-Signature=secret: Invalid data"); process.exit(1)',
    ).catch((err: unknown) => err)) as Error;

    expect(error.message).toContain('http://minio/k: Invalid data');
    expect(error.message).not.toContain('secret');
  });

  it('should kill a process that exceeds the time limit', async () => {
    await expect(
      node('setInterval(() => {}, 1000)', { timeoutMs: 200 }),
    ).rejects.toThrow('timed out after 200ms');
  });

  it('should kill a process that produces too much output', async () => {
    await expect(
      node('setInterval(() => process.stdout.write("x".repeat(500)), 1)'),
    ).rejects.toThrow('produced more than 1000 bytes');
  });

  it('should reject when the binary does not exist', async () => {
    await expect(runProcess('no-such-binary', [], options)).rejects.toThrow(
      'ENOENT',
    );
  });
});
