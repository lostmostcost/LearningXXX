import { randomUUID } from "node:crypto";
import type { HostPush } from "@learningxxx/contracts";

export type RecordingCommand = { action: "start"; courseId: string; weekId?: string | undefined } | { action: "stop" };
type Push = Extract<HostPush, { kind: "recording.command" }>;

/**
 * Starts and stops a recording from outside the window (the student's Claude
 * Code, the menu bar). The microphone belongs to the window, so the window is
 * asked and answers. It may have just been opened: the question is repeated
 * until it answers, and the window acts on each one only once.
 */
export class RecordingRemote {
  readonly #o: { send: (push: Push) => void; repeatMs?: number; waitMs?: number };
  readonly #waiting = new Map<string, (error: string | undefined) => void>();
  constructor(options: { send: (push: Push) => void; repeatMs?: number; waitMs?: number }) { this.#o = options; }

  /** "waiting": no answer yet, e.g. macOS is asking the student about the microphone; it may still start. */
  async run(command: RecordingCommand): Promise<{ error?: string | undefined } | "waiting"> {
    const id = randomUUID(), push: Push = { kind: "recording.command", id, ...command };
    const answered = new Promise<{ error?: string | undefined }>((resolve) => this.#waiting.set(id, (error) => resolve({ error })));
    this.#o.send(push);
    const repeat = setInterval(() => this.#o.send(push), this.#o.repeatMs ?? 700);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([answered, new Promise<"waiting">((r) => { timer = setTimeout(() => r("waiting"), this.#o.waitMs ?? 45_000); })]); }
    finally { clearInterval(repeat); clearTimeout(timer); this.#waiting.delete(id); }
  }

  answered(id: string, error?: string): void { this.#waiting.get(id)?.(error); }
}
