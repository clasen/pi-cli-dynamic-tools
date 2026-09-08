import { spawn } from "node:child_process";

export const MAX_CAPTURE_BYTES = 50 * 1024;
export const MAX_OUTPUT_LINES = 2000;

export function boundedText(text: string): string {
  const head = Buffer.from(text).subarray(0, MAX_CAPTURE_BYTES - 128).toString("utf8").split("\n").slice(0, MAX_OUTPUT_LINES - 2).join("\n");
  return head === text ? text : `${head}\n[Output truncated; remainder discarded.]`;
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  failure?: string;
}

/** No shell, bounded combined capture, cancellation and a hard termination deadline. */
export function runProcess(command: string, args: string[], options: {
  cwd?: string; signal?: AbortSignal; timeout?: number;
} = {}): Promise<ProcessResult> {
  options.signal?.throwIfAborted();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, shell: false, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let failure: string | undefined;
    let finished = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let finishTimer: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch { /* Process already exited. */ }
    };
    const finish = (code: number) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(finishTimer);
      options.signal?.removeEventListener("abort", abort);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), exitCode: failure ? 1 : code, failure });
    };
    const stop = (reason: string) => {
      if (failure || finished) return;
      failure = reason;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), 250);
      finishTimer = setTimeout(() => finish(1), 1000);
    };
    const abort = () => stop("Cancelled");
    const timer = setTimeout(() => stop("Process timed out"), options.timeout ?? 30_000);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const capture = (target: Buffer[], chunk: Buffer) => {
      const remaining = Math.max(0, MAX_CAPTURE_BYTES - bytes);
      if (remaining) target.push(chunk.subarray(0, remaining));
      bytes += Math.min(remaining, chunk.length);
      if (chunk.length > remaining) stop("Output capture limit exceeded; remainder discarded");
    };
    child.stdout.on("data", (chunk: Buffer) => capture(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => capture(stderr, chunk));
    child.on("error", (error) => { failure = error.message; finish(1); });
    child.on("close", (code) => {
      // Clean up descendants still in our process group, even after the leader exits.
      kill("SIGKILL");
      finish(code ?? 1);
    });
  });
}
