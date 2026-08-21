interface ImportMeta {
  readonly dir: string;
}

declare const Bun: {
  spawnSync(
    command: string[],
    options?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      timeout?: number;
      stdout?: "pipe" | "inherit";
      stderr?: "pipe" | "inherit";
    },
  ): {
    stdout: Uint8Array;
    stderr: Uint8Array;
    exitCode: number;
  };
};
