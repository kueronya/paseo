import { createHash } from "node:crypto";
import { TTLCache } from "@isaacs/ttlcache";
import { toCheckoutError, type CheckoutErrorPayload } from "../../checkout-git-utils.js";

type Result =
  | { state: "succeeded"; error: null }
  | { state: "failed"; error: CheckoutErrorPayload };
type Status = Result | { state: "pending" | "unknown"; error: null };

// A reconnect can create a new Session. Receipts live on the daemon and are scoped
// to the original principal, client, checkout and request. A lookup never starts Git.
export class CheckoutOperations {
  private readonly running = new Map<string, { intent: string; result: Promise<Result> }>();
  private readonly completed = new TTLCache<string, { intent: string; result: Result }>({
    ttl: 24 * 60 * 60_000,
    max: 4096,
  });

  status(key: string): Status {
    return (
      this.completed.get(key)?.result ?? {
        state: this.running.has(key) ? "pending" : "unknown",
        error: null,
      }
    );
  }

  async run(key: string | undefined, input: object, mutate: () => Promise<void>): Promise<Result> {
    const execute = async (): Promise<Result> => {
      try {
        await mutate();
        return { state: "succeeded", error: null };
      } catch (error) {
        return { state: "failed", error: toCheckoutError(error) };
      }
    };
    if (!key) return execute();
    const intent = createHash("sha256")
      .update(JSON.stringify(input, Object.keys(input).sort()))
      .digest("hex");
    const previous = this.running.get(key) ?? this.completed.get(key);
    if (previous) {
      if (previous.intent !== intent) {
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
    const result = Promise.resolve()
      .then(execute)
      .then((outcome) => {
        this.completed.set(key, { intent, result: outcome });
        this.running.delete(key);
        return outcome;
      });
    this.running.set(key, { intent, result });
    return result;
  }
}
