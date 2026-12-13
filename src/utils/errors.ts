import { APICallError } from "ai";
import { WorkloadIdentityError } from "@anthropic-ai/sdk/lib/credentials/types";

/**
 * Whether an error means the credentials cannot get this call through: they
 * were refused (a rejected exchange, 401) or lack permission (403). The two
 * are told apart only in the message, by describeFailure.
 *
 * A rejected token exchange (the federation rule does not match the identity
 * token) and an API call answered with 401 or 403 both fail the same way on
 * every attempt, so neither a retry nor the text fallback can get past them —
 * each would only run the exchange or the call again (#138).
 */
export function isAuthenticationError(error: unknown): boolean {
    if (error instanceof WorkloadIdentityError) return true;
    if (APICallError.isInstance(error)) {
        return error.statusCode === 401 || error.statusCode === 403;
    }
    return false;
}

/**
 * One line for the log that says why the review failed. The SDK's own message
 * is kept as it is: for a rejected exchange it already carries the request id
 * and points at the authentication events in Claude Console.
 */
export function describeFailure(error: unknown): string {
    const message = (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " ");
    if (APICallError.isInstance(error) && error.statusCode === 403) {
        // 403 means the credentials were accepted but lack permission.
        return `❌ AI review failed: the credentials lack permission for the Claude API (403). ${message}`;
    }
    if (isAuthenticationError(error)) {
        return `❌ AI review failed: the Claude API refused the credentials (authentication). ${message}`;
    }
    return `❌ AI review failed: ${message}`;
}
