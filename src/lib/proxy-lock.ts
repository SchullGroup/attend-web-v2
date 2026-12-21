import type { VoteReceiptItem } from "@/types";

/**
 * Once registrar staff have recorded a counted vote for an app/website proxy to the Chairman,
 * the backend locks that proxy: change and revoke both answer 409 `PROXY_HAS_VOTED` (2026-12-19).
 * The message is the backend's own and says what happened, so show it as written.
 */
const FALLBACK =
  "Your proxy has already voted for you, so the appointment can no longer be changed or revoked.";

/** The message to show when a revoke was refused because the proxy is locked, else null. */
export function proxyLockedMessage(err: any): string | null {
  const status = err?.response?.status;
  const code = err?.response?.data?.code;
  if (code !== "PROXY_HAS_VOTED" && !(status === 409 && /voted/i.test(err?.response?.data?.message ?? ""))) {
    return null;
  }
  return err?.response?.data?.message || FALLBACK;
}

/**
 * A vote a proxy cast for the shareholder. `castBy` is the new field; `castByProxy` is the older
 * one, which older backends still send.
 */
export function isProxyVote(v: Pick<VoteReceiptItem, "castByProxy" | "castBy">): boolean {
  return !!v.castByProxy || v.castBy === "PROXY";
}
