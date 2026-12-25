import { Refusal as CoreRefusal } from "../core/refusal.ts";

/** The workspace's refusal with structured detail. `code` is stable; the CLI reports it as `refused`. */
export class Refusal extends CoreRefusal {
  readonly detail: Readonly<Record<string, unknown>>;
  constructor(code: string, message: string, detail: Readonly<Record<string, unknown>> = {}) {
    super(code, message);
    this.detail = detail;
  }
}
