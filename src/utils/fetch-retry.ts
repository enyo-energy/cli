/**
 * `fetch` for registry calls that are safe to send again, retried on what is
 * transient: no response at all, a 5xx, or a 429.
 *
 * Node's fetch reports every connection-level failure as a bare
 * `TypeError: fetch failed` and puts the real reason (ECONNRESET, a socket
 * closed by the load balancer, a DNS hiccup) in `error.cause`. On 2026-12-13
 * that cost two production releases: the bundle was uploaded, the
 * `finish-release` call never reached the API, and the log said only "fetch
 * failed". The release stayed created but unpublished, and the package stayed
 * on its old version.
 *
 * Only for idempotent calls. `create-release` is not one: each call mints a
 * new version, so a retried create after a lost response would leave two.
 */

export interface FetchRetryOptions {
    /** Total attempts, the first one included. */
    attempts?: number;
    /** Delay before the first retry; doubles with every further one. */
    initialDelayMs?: number;
    /** What the call is, for the retry log line. */
    label: string;
    /** Injected in tests. */
    sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The status codes worth sending the same request again for. */
export const isRetryableStatus = (status: number): boolean => status === 429 || status >= 500;

/**
 * "fetch failed: ECONNRESET (socket hang up)" instead of "fetch failed": the
 * cause chain is where Node puts what actually went wrong.
 */
export const describeFetchError = (error: unknown): string => {
    if (!(error instanceof Error)) return String(error);
    const parts = [error.message];
    let cause: unknown = (error as {cause?: unknown}).cause;
    for (let depth = 0; cause && depth < 3; depth++) {
        if (cause instanceof Error) {
            const code = (cause as {code?: string}).code;
            parts.push(code ? `${code} (${cause.message})` : cause.message);
            cause = (cause as {cause?: unknown}).cause;
        } else {
            parts.push(typeof cause === 'string' ? cause : JSON.stringify(cause));
            break;
        }
    }
    return parts.join(': ');
};

export const fetchWithRetry = async (
    url: string,
    init: RequestInit,
    {attempts = 4, initialDelayMs = 1000, label, sleep = defaultSleep}: FetchRetryOptions
): Promise<Response> => {
    let delay = initialDelayMs;
    for (let attempt = 1; ; attempt++) {
        let failure: string;
        try {
            const response = await fetch(url, init);
            if (!isRetryableStatus(response.status) || attempt >= attempts) {
                return response;
            }
            failure = `HTTP ${response.status}`;
            // Drain it so the connection goes back to the pool.
            await response.text().catch(() => undefined);
        } catch (error) {
            if (attempt >= attempts) {
                // Message only, no `cause`: it already carries the cause chain,
                // and handleError would print it twice.
                throw new Error(`${label} failed after ${attempts} attempt(s): ${describeFetchError(error)}`);
            }
            failure = describeFetchError(error);
        }
        console.log(`⚠️ ${label} failed (${failure}), retrying in ${delay / 1000}s (attempt ${attempt + 1}/${attempts})...`);
        await sleep(delay);
        delay *= 2;
    }
};
