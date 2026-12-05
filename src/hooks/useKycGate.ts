"use client";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { kycKeys } from "@/api/kyc/hooks";
import { identityNeededFor, type EventIdentityFields, type IdentityNeed } from "@/lib/kyc-gate";
import type { KycStatusData, KycStatusResponse } from "@/types";

// Shared by every AGM surface that lets someone act before their identity is settled
// (events/[id] and LiveRoom): stash the attempted action, prompt, and replay it once verified.
//
// Browsing is free everywhere now — nothing auto-opens this. It only ever opens because the
// caller invoked requireKyc() (or promptVerify()) from a real click, so dismissing it just
// closes the sheet and drops the pending action; there is nothing to bounce away from.
//
// What counts as "verified" comes from `identityNeededFor` and depends on the event: it used to
// be FULL_KYC everywhere, which now locks out people whose AGM has the selfie switched off and
// people Attend support verified (both stay BASIC_KYC). Pass the AGM being acted on; without one
// the old FULL_KYC rule applies.
export function useKycGate(kyc?: KycStatusData, event?: EventIdentityFields) {
  const queryClient = useQueryClient();
  const [verifyOpen, setVerifyOpen] = useState(false);
  const pendingAction = useRef<(() => void) | null>(null);

  // This gate is the BVN sheet. A NIN need belongs to the NIN sheet, which the host opens itself,
  // so it reads as nothing for the BVN sheet to do.
  const bvnNeed = (k?: KycStatusData): IdentityNeed => {
    const need = identityNeededFor(event, k);
    return need === "nin" ? "none" : need;
  };
  const need = bvnNeed(kyc);

  function requireKyc(action: () => void) {
    if (need === "none") {
      action();
      return;
    }
    pendingAction.current = action;
    setVerifyOpen(true);
  }

  /**
   * Open the sheet whatever this render thinks. For when the server refused an action on
   * identity grounds (e.g. RSVP 403 LIVENESS_REQUIRED) — the screen was stale, so trusting
   * `need` would just fire the action again.
   */
  function promptVerify(action?: () => void) {
    pendingAction.current = action ?? null;
    setVerifyOpen(true);
  }

  function runPendingKycAction() {
    const action = pendingAction.current;
    pendingAction.current = null;
    if (!action) return;

    // Re-read from the cache rather than trusting `need` from this render. Completing the sheet
    // does not guarantee the person is through — it can land in the officer review queue — and
    // the sheet's mutations await their own invalidation, so the cache is authoritative here.
    const fresh = queryClient.getQueryData<KycStatusResponse>(kycKeys.status);
    if (bvnNeed(fresh?.data) !== "none") return;

    action();
  }

  function closeVerify() {
    pendingAction.current = null;
    setVerifyOpen(false);
  }

  return {
    verifyOpen,
    /** What the BVN sheet still needs here: "none", "bvn" or "locked". */
    need,
    kycFull: need === "none",
    requireKyc,
    promptVerify,
    runPendingKycAction,
    closeVerify,
  };
}
