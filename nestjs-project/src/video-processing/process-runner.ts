import { spawn } from 'node:child_process';

const STDERR_TAIL_CHARS = 2_000;

export interface RunProcessOptions {
  timeoutMs: number;
  maxOutputBytes: number;
}

export class ProcessFailedError extends Error {
  constructor(
    command: string,
    reason: string,
    readonly stderr: string,
  ) {
    super(`${command} ${reason}${stderr && `: ${stderr}`}`);
    this.name = 'ProcessFailedError';
  }
}

/** Query strings carry the signature of storage URLs and must not reach logs. */
function redactQueryStrings(text: string): string {
  return text.replace(/(https?:\/\/[^\s?]+)\?[^\s:]*/g, '$1');
}

/** Runs a binary without a shell and resolves with its standard output. */
export function runProcess(
  command: string,
  args: string[],
  options: RunProcessOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';
    let killReason: string | undefined;

    const kill = (reason: string) => {
      killReason ??= reason;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(
      () => kill(`timed out after ${options.timeoutMs}ms`),
      options.timeoutMs,
    );

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > options.maxOutputBytes) {
        kill(`produced more than ${options.maxOutputBytes} bytes`);
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && !killReason) {
        resolve(Buffer.concat(stdout));
        return;
      }
      reject(
        new ProcessFailedError(
          command,
          killReason ?? `exited with code ${code}`,
          redactQueryStrings(stderr.trim()),
        ),
      );
    });
  });
}
