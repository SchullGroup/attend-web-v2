import type { KycStatusData, KycStatusResponse, LivenessStatus } from "@/types";

/**
 * One derivation of "what does this KYC status mean", shared by every gate.
 *
 * Three places decide things from KYC state — the /agm route gate, the event detail page's
 * prompt, and the verification sheet's opening stage. They used to each compare
 * `kycStatus === "FULL_KYC"` inline, which is correct for *entitlement* but silently wrong for
 * deciding whether to **prompt**: it lumps "hasn't started" together with "already submitted,
 * waiting on an officer" and "declined by an officer".
 *
 * That distinction is the whole reason this file exists. See `kycActionable`.
 */

/**
 * The entitlement. Only FULL_KYC may vote, appoint a proxy, or join an AGM — every action gate
 * keeps using exactly this, and nothing below widens it.
 */
export function isKycFull(kyc?: KycStatusData): boolean {
  return kyc?.kycStatus === "FULL_KYC";
}

/** Submitted and sitting in the KYC-officer review queue. */
export function isKycUnderReview(kyc?: KycStatusData): boolean {
  return kyc?.kycStatus === "PENDING_REVIEW" || !!kyc?.pendingOfficerReview;
}

/** An officer declined it. `kyc.rejectionReason` carries the why, when the backend sends one. */
export function isKycDeclined(kyc?: KycStatusData): boolean {
  return kyc?.kycStatus === "REJECTED" || !!kyc?.rejected;
}

/**
 * True when opening the verification sheet can actually move the user forward — i.e. the form
 * has a point. NO_KYC / PENDING / BASIC_KYC qualify.
 *
 * PENDING_REVIEW and REJECTED do NOT: re-running BVN + selfie cannot make an officer approve
 * you. Auto-prompting those states is an infinite loop — the user is not FULL_KYC, so the gate
 * fires; they complete the form; they're still not FULL_KYC; the gate fires again. They get an
 * informational notice instead, which never re-opens itself.
 *
 * **Never use this for access control.** It is about whether to prompt, not about permission —
 * an unresolved status reads as actionable here (prompting is harmless) while `isKycFull` reads
 * as unverified (blocking is safe). Those two defaults are deliberately opposite.
 */
export function isKycActionable(kyc?: KycStatusData): boolean {
  return !isKycFull(kyc) && !isKycUnderReview(kyc) && !isKycDeclined(kyc);
}

/** BVN on file and verified (step 1). FULL_KYC implies it. */
export function isBvnVerified(kyc?: KycStatusData): boolean {
  return isKycFull(kyc) || !!kyc?.steps?.step1?.completed;
}

/**
 * What an event still needs from this person before they can RSVP or act on it.
 *   none    nothing, go ahead
 *   bvn     the BVN sheet: BVN, then the selfie (it resumes at whichever is missing)
 *   locked  the selfie is locked after 5 failures: offer Get help, never the camera
 *   nin     the NIN sheet (non-AGM events with `kycRequired`)
 */
export type IdentityNeed = "none" | "bvn" | "locked" | "nin";

/** The event fields the rule reads. Both list items and event detail fit. */
export interface EventIdentityFields {
  eventType?: string;
  hasRsvped?: boolean;
  kycRequired?: boolean;
  livenessRequired?: boolean | null;
  livenessSatisfied?: boolean | null;
  livenessStatus?: LivenessStatus | null;
}

const isAgmType = (t?: string) => t === "AGM_EGM";
const isNinTypeByDefault = (t?: string) =>
  t === "HACKATHON" || t === "INNOVATION_CHALLENGE" || t === "PRODUCT_LAUNCH";

/**
 * The single rule for "does this event need ID from this person" (backend, 2026-12-04/05).
 *
 * Until then the app decided by event type alone: every AGM action needed FULL_KYC, and
 * Innovation/Launch RSVPs needed a NIN. Two things broke that:
 *   - Organisers now set `kycRequired` per event, so a General Event can need a NIN and an AGM
 *     can need nothing.
 *   - The selfie can be satisfied without FULL_KYC. When an organiser switches the selfie off
 *     for an AGM, or Attend support verifies someone on a video call, `kycStatus` stays
 *     BASIC_KYC. Gating on FULL_KYC would lock those people out of exactly what the switch and
 *     the support desk exist to let them into.
 *
 * `kycRequired` missing means an older backend (the field is never null once deployed), and
 * the old by-type rules apply unchanged, so nothing shifts before the backend does.
 *
 * Once someone has RSVP'd on the new backend, AGM actions (proxy, pre-vote, ballot, live room)
 * need nothing more: the RSVP already passed this check, and the backend checks none of those
 * actions against KYC. That also keeps someone who RSVP'd while the selfie was switched off
 * (a `WAIVED` registration, which stays valid if it's switched back on) from being asked again.
 *
 * Gate on this; the server still re-checks the RSVP and answers with an error code if the
 * screen was stale (see the RSVP handler on the event page).
 */
export function identityNeededFor(
  event: EventIdentityFields | undefined,
  kyc?: KycStatusData,
): IdentityNeed {
  const legacy = event?.kycRequired === undefined || event?.kycRequired === null;

  // Older backend, or no event to read (a caller that only knows it's an AGM): the old rules.
  if (!event || legacy) {
    if (!event || isAgmType(event.eventType)) return isKycFull(kyc) ? "none" : "bvn";
    if (isNinTypeByDefault(event.eventType)) return kyc?.ninVerified ? "none" : "nin";
    return "none";
  }

  if (!event.kycRequired) return "none";

  // Same as an AGM below: an RSVP already passed the NIN check, so nothing after it (the live
  // room, for one) asks again.
  if (event.hasRsvped) return "none";

  if (!isAgmType(event.eventType)) return kyc?.ninVerified ? "none" : "nin";
  if (isKycFull(kyc)) return "none";
  if (!isBvnVerified(kyc)) return "bvn";
  // `=== false`: an AGM should always carry the flag; if it doesn't, ask (fail closed).
  if (event.livenessRequired === false) return "none";
  // The event's own answer, or the account's. They agree once fresh, but the account status is
  // what the verification sheet refreshes, so it catches up first.
  if (event.livenessSatisfied === true || kyc?.livenessStatus === "VERIFIED") return "none";
  if (event.livenessStatus === "LOCKED" || kyc?.livenessStatus === "LOCKED") return "locked";
  return "bvn";
}

/**
 * Whether the BVN sheet should ask for the selfie for this event, once the BVN is on file.
 * False when the organiser switched it off, or the person already satisfied it here. An older
 * backend sends no flag, and the selfie has always been part of the flow there.
 */
export function eventWantsSelfie(event: EventIdentityFields | undefined): boolean {
  if (!event || event.kycRequired === undefined || event.kycRequired === null) return true;
  if (!event.kycRequired) return false;
  return event.livenessRequired !== false && event.livenessSatisfied !== true;
}

/** Convenience for the common `kycResp?.data` unwrap. */
export function kycOf(resp?: KycStatusResponse): KycStatusData | undefined {
  return resp?.data;
}
