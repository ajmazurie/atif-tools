/**
 * Failure with a process exit code. The CLIs write the message to stderr.
 * 1 is usage or unreadable input, 2 is a missing or unreadable database,
 * 3 is a session that cannot be exported, and 4 is a document the validator rejected.
 */
export class ToolError extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.name = "ToolError";
    this.exitCode = exitCode;
  }
}
