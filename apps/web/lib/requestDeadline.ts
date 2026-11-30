import type { ClientApiError } from "./clientApi";
import { networkUnavailableError } from "./requestErrors";

/** A scoped deadline also settles a stalled token lookup or response body. */
export async function boundedApiRequest<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  callerSignal?: AbortSignal | null,
): Promise<T> {
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) abortFromCaller();
  else callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutError: ClientApiError = {
    status: 0,
    code: "request_timeout",
    message: "The API took too long to respond. Try again, or narrow the date range and player selection.",
  };
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(timeoutError);
      }, timeoutMs);
    });
    // Promise.race retains rejection handlers on the operation after timeout.
    return await Promise.race([operation(controller.signal), deadline]);
  } catch (error) {
    if (timedOut) throw timeoutError;
    if (error instanceof TypeError) throw networkUnavailableError();
    throw error;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }
}
