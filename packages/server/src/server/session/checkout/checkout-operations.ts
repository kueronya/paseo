import { resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { TTLCache } from "@isaacs/ttlcache";
import { toCheckoutError, type CheckoutErrorPayload } from "../../checkout-git-utils.js";

type Result =
  | { state: "succeeded"; error: null }
  | { state: "failed"; error: CheckoutErrorPayload };
type Status =
  | Result
  | { state: "pending" | "unknown"; error: CheckoutErrorPayload | null; canDiscard?: boolean };

// A reconnect can create a new Session. Receipts live on the daemon and are scoped
// to the original principal, client, checkout and request. A lookup never starts Git.
export class CheckoutOperations {
  // Preparation immediately precedes local persistence and transmission. A crashed
  // client only needs a short admission lease. Completed receipts live longer.
  private readonly permits = new TTLCache<string, string>({ ttl: 60_000, max: 4096 });
  private readonly writingCheckouts = new Set<string>();
  private readonly running = new Map<
    string,
    { scope: string; intent: string; result: Promise<Result> }
  >();
  private readonly completed = new TTLCache<
    string,
    { scope: string; intent: string | null; result: Result }
  >({
    ttl: 24 * 60 * 60_000,
    max: 4096,
  });

  prepare(scope: string): string {
    const id = "prepared:" + randomUUID();
    this.permits.set(id, scope);
    return id;
  }

  status(scope: string, id: string, retireIfUnstarted: boolean): Status {
    const key = id.startsWith("prepared:") ? id : JSON.stringify([scope, id]);
    const finished = this.completed.get(key);
    const active = this.running.get(key);
    const permit = this.permits.get(id);
    const owner = finished?.scope ?? active?.scope ?? permit;
    if (owner !== undefined && scope !== owner) {
      return {
        state: "unknown",
        // Never disclose the other source's result. A terminal write cannot arrive late.
        canDiscard: Boolean(finished),
        error: {
          code: "NOT_ALLOWED",
          message: "Use the original host identity to check this Git action, or check again later.",
        },
      };
    }
    if (finished) return finished.result;
    if (active) return { state: "pending", error: null };
    if (permit && retireIfUnstarted) {
      this.permits.delete(id);
      const result: Result = {
        state: "failed",
        error: { code: "UNKNOWN", message: "The Git action did not start. You can retry it." },
      };
      this.completed.set(key, { scope, intent: null, result });
      return result;
    }
    return { state: permit ? "pending" : "unknown", error: null };
  }

  async run(
    scope: string,
    id: string | undefined,
    input: { cwd: string },
    mutate: () => Promise<void>,
  ): Promise<Result> {
    const execute = async (): Promise<Result> => {
      try {
        await mutate();
        return { state: "succeeded", error: null };
      } catch (error) {
        return { state: "failed", error: toCheckoutError(error) };
      }
    };
    if (!id) return execute();
    const prepared = id.startsWith("prepared:");
    const key = prepared ? id : JSON.stringify([scope, id]);
    const intent = createHash("sha256")
      .update(JSON.stringify(input, Object.keys(input).sort()))
      .digest("hex");
    const previous = this.running.get(key) ?? this.completed.get(key);
    if (previous) {
      if (previous.scope !== scope || (previous.intent !== null && previous.intent !== intent)) {
        return {
          state: "failed",
          error: {
            code: "UNKNOWN",
            message: "Git operation ID was already used for another request.",
          },
        };
      }
      return previous.result;
    }
    const absolute = resolve(input.cwd);
    const checkout = process.platform === "win32" ? absolute.toLowerCase() : absolute;
    if (prepared) {
      // An expired, retired or pre-restart permit can never start a late write.
      if (this.permits.get(id) !== scope)
        return {
          state: "failed",
          error: {
            code: "NOT_ALLOWED",
            message:
              "This Git action is no longer authorized to start. Check its result before retrying.",
          },
        };
      this.permits.delete(id);
      if (this.writingCheckouts.has(checkout)) {
        const busy: Result = {
          state: "failed",
          error: {
            code: "UNKNOWN",
            message: "Another Git write is already running in this checkout.",
          },
        };
        this.completed.set(key, { scope, intent, result: busy });
        return busy;
      }
      this.writingCheckouts.add(checkout);
    }
    const result = Promise.resolve()
      .then(execute)
      .then((outcome) => {
        this.completed.set(key, { scope, intent, result: outcome });
        this.running.delete(key);
        if (prepared) this.writingCheckouts.delete(checkout);
        return outcome;
      });
    this.running.set(key, { scope, intent, result });
    return result;
  }
}
