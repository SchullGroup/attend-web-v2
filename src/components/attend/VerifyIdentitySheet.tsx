"use client";
import { useEffect, useRef, useState } from "react";
import { BadgeCheck, Camera, CreditCard, Calendar, ShieldCheck, ChevronDown, AlertCircle, LifeBuoy, MailCheck } from "lucide-react";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import { useGetMe } from "@/api/auth/hooks";
import {
  useGetKycStatus,
  useKycStep1,
  useKycStep2Skip,
  useKycStep3,
  useBvnSelfieCheck,
  useNinSubmit,
  useNinSelfie,
  useRequestLivenessHelp,
} from "@/api/kyc/hooks";
import { clearKycProgress } from "@/lib/kyc-progress";
import { isKycDeclined, isKycFull, isKycUnderReview } from "@/lib/kyc-gate";
import { APP_VERSION } from "@/lib/app-version";
import { KycStatusNotice } from "./KycStatusNotice";

// Figma's identity frames — verification as three stacked modals over the page the user is
// already on, replacing the old full-page /bvn → /chn → /liveness wizard.
//
// Two identity types share this component because the frames are the same design twice over;
// only the first stage differs.
//
//   "bvn" — AGM shareholders. Real KYC: step1 (BVN + DOB) → step2 skip → BVN/selfie match →
//           step3. CHN has no field by design (it was always optional and the frames don't
//           show one); it's settled with the skip endpoint so KYC can still reach "complete".
//
//   "nin" — the gate in front of Innovation / Launch RSVPs. NOT identity verification, and it
//           never touches `kycStatus`. Two real backend steps: the NIN lookup
//           (POST /kyc/nin, which on its own passes nobody), then a face match
//           (POST /kyc/nin-selfie, which on a pass sets `ninVerified`). The host RSVPs only
//           once `ninVerified` is true. Not skippable, by decision (2026-09-14) — so someone
//           whose camera won't open can't RSVP to those events.
//
// Neither identity number is persisted on the device. The BVN needed for the selfie re-check
// is read back from GET /participant/kyc; the NIN lives in component state for the life of
// the modal and is then gone (the backend only echoes it back once verified).
// "review" is not a step the user walks through — it's a terminal notice for the two states
// that the form cannot move: already submitted and waiting on an officer, or declined by one.
// See `isKycActionable` in lib/kyc-gate for why re-running the form there is a loop.
//
// "locked" and "help-sent" are the liveness escape route (backend, 2026-12-05): after 5 failed
// selfies in a row the backend refuses the selfie, and the person asks Attend support for help
// instead. Support verifies them on a video call or in person. BVN mode only.
// "help" is the Get help form reached from the face step (a note for support, then send).
type Stage = "id" | "face" | "done" | "review" | "locked" | "help" | "help-sent";

// The backend caps the Get help note at 500 characters.
const HELP_NOTE_MAX = 500;
type Mode = "bvn" | "nin";

// The capture is downscaled before encoding — a modern phone camera is 8-12MP, which is a
// multi-megabyte base64 string for a match that only needs a few hundred pixels.
const MAX_EDGE = 720;
const MAX_BYTES = 900_000;

const OVAL_W = 208;
const OVAL_H = 272;

const SERVICE_DOWN = "The verification service is down right now. Please try again shortly.";

// Backend's wording for both the 423 on the selfie and the 403 on RSVP (2026-12-05).
const LOCKED_COPY = "Too many failed attempts. Tap Get help and Attend support will contact you.";

export function VerifyIdentitySheet({
  open,
  onClose,
  onDismiss,
  live = false,
  onVerified,
  mode = "bvn",
  contextLabel,
  dismissLabel = "Close",
  eventId,
  selfieRequired = true,
  livenessLocked = false,
}: {
  open: boolean;
  /** The sheet is closing. Fires on every close, including after a successful verification. */
  onClose: () => void;
  /**
   * The user backed out WITHOUT verifying — the X, the backdrop, or Escape on a form stage.
   *
   * Separate from `onClose` on purpose. A host that enforces verification (bouncing the user
   * somewhere else when they decline) must not run that enforcement when they *succeed* — and
   * success also closes the sheet. Hooking a bounce to `onClose` ejects every user who just
   * verified from the page they verified for. Falls back to `onClose` when not supplied.
   */
  onDismiss?: () => void;
  /** Event is in session — the frame adds a LIVE NOW badge. */
  live?: boolean;
  onVerified?: () => void;
  mode?: Mode;
  /** Fills "confirm your attendance at ___" — e.g. "this product launch". */
  contextLabel?: string;
  /** Label for the notice's dismiss button. A host that navigates away on dismiss should say
   *  where it goes ("Back to AGMs") rather than leaving the move unannounced. */
  dismissLabel?: string;
  /** The AGM this is for. Sent with the selfie and with Get help, so Attend support knows which
   *  meeting the person was trying to join. */
  eventId?: string;
  /**
   * BVN mode: whether the selfie is part of this check. False when the organiser switched it off
   * for this AGM (or the person already satisfied it here) — the BVN alone is then enough, and
   * the sheet finishes after it. See `eventWantsSelfie` in lib/kyc-gate.
   */
  selfieRequired?: boolean;
  /** The event says the selfie is locked. The account status says so too once fresh; either is
   *  enough to skip the camera and offer Get help. */
  livenessLocked?: boolean;
}) {
  const isNin = mode === "nin";
  const idLabel = isNin ? "NIN" : "BVN";
  const where = contextLabel || (isNin ? "this event" : "this year's AGM");

  const { data: meData } = useGetMe();
  const currentUser = meData?.data;

  // Both modes read it now: BVN for its step progress and review states, NIN for `ninVerified`.
  const { data: kycResp, isLoading: kycLoading, refetch: refetchKyc } = useGetKycStatus();
  const kyc = kycResp?.data;
  const step1Done = !!kyc?.steps?.step1?.completed;
  const verifiedBvn = kyc?.bvn;
  const ninVerified = !!kyc?.ninVerified;
  // Review / declined are BVN-only states — an officer never reviews a NIN.
  const settled = !isNin && (isKycUnderReview(kyc) || isKycDeclined(kyc));
  const locked = !isNin && (livenessLocked || kyc?.livenessStatus === "LOCKED");
  // Passed the selfie, or Attend support verified them: either way the selfie is done, even
  // though support leaves `kycStatus` at BASIC_KYC.
  const livenessVerified = kyc?.livenessStatus === "VERIFIED";
  // BVN mode is through when FULL_KYC, or when the BVN is on file and this event either doesn't
  // want the selfie or the selfie is already done.
  const bvnModeDone = isKycFull(kyc) || (step1Done && (!selfieRequired || livenessVerified));
  // Where to go once the BVN is on file.
  const afterBvn = (): Stage => (!selfieRequired || livenessVerified ? "done" : locked ? "locked" : "face");

  const [stage, setStage] = useState<Stage>("id");
  const [idNumber, setIdNumber] = useState("");
  const [dob, setDob] = useState("");
  const [hasConsented, setHasConsented] = useState(false);
  const [showDisclosure, setShowDisclosure] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Set after a selfie fails, so the face stage can offer Get help without waiting for the lock.
  const [selfieFailed, setSelfieFailed] = useState(false);
  const [helpRequestedAt, setHelpRequestedAt] = useState<string | null>(null);
  // Optional note for Attend support ("camera won't focus"). Shown to them in their queue.
  const [helpNote, setHelpNote] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const { mutate: submitStep1, isPending: step1Pending } = useKycStep1();
  const { mutate: skipStep2 } = useKycStep2Skip();
  const { mutate: bvnSelfieCheck } = useBvnSelfieCheck();
  const { mutate: submitStep3 } = useKycStep3();
  const { mutate: submitNin, isPending: ninPending } = useNinSubmit();
  const { mutate: ninSelfieCheck } = useNinSelfie();
  const { mutate: requestHelp, isPending: helpPending } = useRequestLivenessHelp();

  // Both numbers are 11 digits. Both modes need the consent box ticked; BVN also needs a DOB.
  const isIdValid = /^\d{11}$/.test(idNumber);
  const isDobValid = /^(0[1-9]|[12][0-9]|3[01])\/(0[1-9]|1[0-2])\/\d{4}$/.test(dob);
  const canSubmitId = isNin ? isIdValid && hasConsented : isIdValid && isDobValid && hasConsented;

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }

  // Pick the opening stage from what the backend already has.
  //   • BVN: a BVN already on file has nothing to re-enter — open on the face step.
  //   • NIN: already passed → straight to "done" (host then RSVPs). Otherwise the NIN step,
  //     even if one was submitted on an earlier visit: the backend only echoes the NIN back
  //     once verified, and the face step has to send it, so it must be re-entered.
  //
  // This effect re-runs when the KYC query resolves. If that lands while the user is already
  // typing (the query was still in flight when the sheet opened), jumping the stage would throw
  // their input away — so once they've started, leave them alone.
  const userStartedTyping = useRef(false);
  useEffect(() => {
    if (!open) {
      userStartedTyping.current = false;
      return;
    }
    if (userStartedTyping.current) return;
    // Order matters: a settled status (under review / declined) outranks resuming the form,
    // because for those the form has nothing left to achieve.
    if (settled) setStage("review");
    else if (isNin) setStage(ninVerified ? "done" : "id");
    else setStage(step1Done ? afterBvn() : "id");
    setErrorMsg(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- afterBvn reads the flags listed
  }, [open, isNin, step1Done, settled, ninVerified, locked, selfieRequired, livenessVerified]);

  useEffect(() => stopCamera, []);
  useEffect(() => {
    if (!open) stopCamera();
  }, [open]);

  function handleDobChange(rawVal: string) {
    const digits = rawVal.replace(/\D/g, "").slice(0, 8);
    if (digits.length <= 2) setDob(digits);
    else if (digits.length <= 4) setDob(`${digits.slice(0, 2)}/${digits.slice(2)}`);
    else setDob(`${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`);
  }

  // NIN step 1 — the lookup. A 200 only means the number exists and matches the account's
  // name; it passes nobody. The face step is next.
  function onSubmitNin() {
    submitNin(
      // `consent: true` only reaches here with the box ticked (`canSubmitId`). The backend
      // timestamps it as an audit record, so it must reflect a real tick on this screen.
      { nin: idNumber, consent: true },
      {
        onSuccess: () => setStage("face"),
        onError: async (err: any) => {
          const code = err?.response?.status;
          const msg: string | undefined = err?.response?.data?.message;
          if (code === 409) {
            // Two meanings: already verified on THIS account (nothing left to do), or linked to
            // another account. Ask the server which rather than parsing its wording.
            const res = await refetchKyc();
            if (res.data?.data?.ninVerified) {
              setStage("done");
              return;
            }
            setErrorMsg(msg || "This NIN is already linked to another account.");
            return;
          }
          if (code === 422) {
            setErrorMsg(msg || "These details don't match the name on your account. Please check your NIN.");
            return;
          }
          if (code === 503) {
            setErrorMsg(SERVICE_DOWN);
            return;
          }
          setErrorMsg(msg || "We couldn't check your NIN. Please try again.");
        },
      },
    );
  }

  function onSubmitId(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmitId) return;
    setErrorMsg(null);

    if (isNin) {
      onSubmitNin();
      return;
    }

    const [day, month, year] = dob.split("/");
    const payload = {
      bvn: idNumber,
      dob: `${year}-${month}-${day}`,
      ...(currentUser?.firstName ? { firstName: currentUser.firstName } : {}),
      ...(currentUser?.lastName ? { lastName: currentUser.lastName } : {}),
      consent: true,
      hasConsent: true,
      bvnConsent: true,
      consentToBvnLookup: true,
    };

    submitStep1(payload, {
      // Step 2 (CHN) is optional and has no field here, but it still has to be settled or KYC
      // never reaches "complete". A failure isn't worth blocking on — the face step is what
      // the user came for.
      // Then the selfie, unless this AGM has it switched off (BVN alone is enough there).
      onSuccess: () => skipStep2(undefined, { onSettled: () => setStage(afterBvn()) }),
      onError: (err: any) => {
        const msg = err?.response?.data?.message || err?.message || "";
        if (/already.*verif/i.test(msg)) {
          setStage(afterBvn());
          return;
        }
        setErrorMsg(
          msg || "We couldn't verify your BVN. Please check your BVN and Date of Birth and try again."
        );
      },
    });
  }

  async function startCamera() {
    setErrorMsg(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCapturing(true);
    } catch (err: any) {
      // A camera that won't open is one of the main reasons someone needs support at all.
      setSelfieFailed(true);
      // The browser says why; the fix is different for each, so say which. "Please allow camera
      // access" for all of them sent people who'd already allowed it looking for a setting.
      const name: string | undefined = err?.name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        setErrorMsg("Camera access is blocked. Allow it from the camera icon in your address bar, then try again.");
      } else if (name === "NotReadableError" || name === "AbortError") {
        setErrorMsg("Your camera is being used by another app (like Zoom or Teams). Close it and try again.");
      } else if (name === "NotFoundError" || name === "OverconstrainedError" || !navigator.mediaDevices) {
        setErrorMsg("We couldn't find a camera on this device. Tap Get help below.");
      } else {
        setErrorMsg("We couldn't access your camera. Please allow camera access and try again.");
      }
    }
  }

  function capture() {
    const video = videoRef.current;
    const canvas = canvasRef.current;

    // videoWidth stays 0 until the first frame lands — capturing before then photographs
    // nothing and reads to the user as a failed attempt on a perfectly good camera.
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) {
      setErrorMsg("Your camera wasn't ready yet. Please hold still and try again.");
      return;
    }

    const scale = Math.min(1, MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);

    const ctx = canvas.getContext("2d");
    let selfieImage = "";
    if (ctx) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.8, 0.6, 0.45]) {
        selfieImage = canvas.toDataURL("image/jpeg", quality).split(",")[1] ?? "";
        if (selfieImage.length <= MAX_BYTES) break;
      }
    }
    stopCamera();
    setCapturing(false);

    if (!selfieImage) {
      setErrorMsg("We couldn't capture a clear image. Please try again.");
      return;
    }

    if (isNin) {
      submitNinSelfie(selfieImage);
      return;
    }
    submitSelfie(selfieImage);
  }

  // NIN step 2 — the face match. This is the step that actually passes someone: on a match the
  // backend sets `ninVerified`, and the hook awaits the status refetch before this onSuccess
  // runs, so "done" (and the host's RSVP gate) read the fresh flag.
  function submitNinSelfie(selfieImage: string) {
    setSubmitting(true);
    ninSelfieCheck(
      { nin: idNumber, selfieImage },
      {
        // A failed match is still HTTP 200 — `data.valid` is the result, not the status code.
        onSuccess: (res) => {
          setSubmitting(false);
          if (res?.data?.valid) {
            setStage("done");
            return;
          }
          setErrorMsg(
            res?.data?.message ||
              "Your face didn't match your NIN photo. Please try again facing the camera, in good light."
          );
        },
        onError: (err: any) => {
          setSubmitting(false);
          const code = err?.response?.status;
          const msg: string | undefined = err?.response?.data?.message;
          if (code === 503) {
            setErrorMsg(SERVICE_DOWN);
            return;
          }
          if (code === 409) {
            // No NIN on file for this account, a different NIN from step 1, or it's since been
            // verified on another account — in every case the NIN step has to be redone.
            setStage("id");
            setErrorMsg(msg || "Please enter your NIN again.");
            return;
          }
          setErrorMsg(msg || "We couldn't check your photo. Please try again.");
        },
      },
    );
  }

  function submitSelfie(selfieImage: string) {
    setSubmitting(true);

    const doStep3 = () =>
      submitStep3(
        { selfieImage, appVersion: APP_VERSION, ...(eventId ? { eventId } : {}) },
        {
          onSuccess: () => {
            clearKycProgress();
            setSubmitting(false);
            setSelfieFailed(false);
            setStage("done");
          },
          onError: async (err: any) => {
            const status = err?.response?.status;
            const code = err?.response?.data?.code;
            // 5 failures in a row: the backend stops calling the provider and answers 423. No
            // point in another photo — send them to Get help. Refetch so the count and status
            // shown everywhere else agree.
            if (status === 423 || code === "LIVENESS_LOCKED") {
              await refetchKyc();
              setSubmitting(false);
              setErrorMsg(null);
              setStage("locked");
              return;
            }
            if (status === 503) {
              setErrorMsg(SERVICE_DOWN);
              setSubmitting(false);
              return;
            }
            // An ordinary failure (422 LIVENESS_CHECK_FAILED). It counted, so refresh the
            // attempts left before showing it.
            setSelfieFailed(true);
            await refetchKyc();
            setErrorMsg(
              err?.response?.data?.message || err?.message || "Liveness check failed. Please try again."
            );
            setSubmitting(false);
          },
        }
      );

    if (!verifiedBvn) {
      doStep3();
      return;
    }

    bvnSelfieCheck(
      { bvn: verifiedBvn, selfieImage },
      {
        // A failed match is still HTTP 200 — `data.valid` is the result, not the status code.
        onSuccess: (res) => {
          if (res?.data?.valid) {
            doStep3();
            return;
          }
          // The face didn't match the BVN photo. This check runs before step 3 and doesn't count
          // toward the lock, so without this flag the most common failure never offered Get help.
          setSelfieFailed(true);
          setErrorMsg(
            res?.data?.message || "Face match failed. Please ensure good lighting and a clear photo."
          );
          setSubmitting(false);
        },
        onError: (err: any) => {
          // 503 = Dojah unreachable. Nothing was saved and it's safe to retry, so don't tell
          // the user their face didn't match — that isn't what happened.
          if (err?.response?.status === 503) {
            setErrorMsg("Verification service is temporarily unavailable. Please try again in a moment.");
            setSubmitting(false);
            return;
          }
          const msg = err?.response?.data?.message || err?.message || "";
          if (/already.*verif/i.test(msg)) {
            doStep3();
            return;
          }
          setSelfieFailed(true);
          setErrorMsg(msg || "We couldn't verify your photo. Please try again.");
          setSubmitting(false);
        },
      }
    );
  }

  // Get help — joins Attend support's queue. Safe to tap again (it only moves `requestedAt`).
  function askForHelp(withEvent = true) {
    stopCamera();
    setCapturing(false);
    setErrorMsg(null);
    const note = helpNote.trim().slice(0, HELP_NOTE_MAX);
    requestHelp({ ...(withEvent && eventId ? { eventId } : {}), ...(note ? { message: note } : {}) }, {
      onSuccess: (res) => {
        setHelpRequestedAt(res?.data?.requestedAt ?? null);
        setStage("help-sent");
      },
      onError: async (err: any) => {
        const code = err?.response?.data?.code;
        const status = err?.response?.status;
        // Already verified — support got there first, or a selfie passed meanwhile.
        if (code === "ALREADY_VERIFIED" || status === 409) {
          await refetchKyc();
          setStage("done");
          return;
        }
        // The event id didn't resolve. The request matters more than the context: send it bare.
        if ((code === "EVENT_NOT_FOUND" || status === 404) && withEvent && eventId) {
          askForHelp(false);
          return;
        }
        setErrorMsg(err?.response?.data?.message || "We couldn't send your request. Please try again.");
      },
    });
  }

  function close() {
    stopCamera();
    setCapturing(false);
    onClose();
  }

  /** Backed out without verifying. The only path that triggers a host's enforcement. */
  function dismiss() {
    stopCamera();
    setCapturing(false);
    (onDismiss ?? onClose)();
  }

  function finish() {
    // onVerified BEFORE close, deliberately. The host's onClose treats a close as a dismissal
    // and discards whatever action the gate was holding; running it the other way round would
    // clear that action before this callback could use it, which is exactly the bug where
    // verifying an AGM never actually submitted the RSVP it was gating.
    onVerified?.();
    // `close`, never `dismiss` — reaching here means the user finished, so a host that bounces
    // declining users must not bounce this one.
    close();
  }

  // ── Terminal notice: submitted-and-waiting, or declined ─────────────────────
  //
  // Reached two ways: opened while already in one of those states (the stage effect above), or
  // landed in one after submitting (the `done` stage below falls through to here). Deliberately
  // offers no automatic retry — an officer decline that silently re-runs the form is the loop
  // this whole design exists to prevent, so "Try again" is an explicit choice.
  if (stage === "review") {
    return (
      <Dialog open={open} onClose={dismiss} className="max-w-[380px]">
        <KycStatusNotice
          kyc={kyc}
          isLoading={kycLoading}
          actions={
            <>
              {isKycDeclined(kyc) && (
                <Button
                  fullWidth
                  size="lg"
                  onClick={() => {
                    userStartedTyping.current = true; // don't let the stage effect pull us back
                    setErrorMsg(null);
                    setStage("id");
                  }}
                >
                  Try again
                </Button>
              )}
              <Button
                fullWidth
                size="lg"
                variant={isKycDeclined(kyc) ? "outline" : undefined}
                onClick={dismiss}
              >
                {dismissLabel}
              </Button>
            </>
          }
        />
      </Dialog>
    );
  }

  // The optional note for support, shared by the locked screen and the Get help form.
  const helpNoteField = (
    <div className="w-full text-left">
      <label htmlFor="helpNote" className="mb-1.5 block text-xs font-medium text-foreground/70">
        Tell support what&apos;s going wrong (optional)
      </label>
      <textarea
        id="helpNote"
        value={helpNote}
        onChange={(e) => {
          // Don't let a status refresh pull the stage out from under a half-written note.
          userStartedTyping.current = true;
          setHelpNote(e.target.value.slice(0, HELP_NOTE_MAX));
        }}
        rows={3}
        maxLength={HELP_NOTE_MAX}
        placeholder="e.g. My camera won't focus"
        className="w-full rounded-xl border border-transparent bg-foreground/4 p-3 text-sm tracking-[-0.14px] text-foreground outline-none transition-colors placeholder:text-foreground/40 focus:border-primary focus:bg-white"
      />
      {helpNote.length > HELP_NOTE_MAX - 50 && (
        <p className="mt-1 text-right text-[11px] text-foreground/50">
          {helpNote.length}/{HELP_NOTE_MAX}
        </p>
      )}
    </div>
  );

  // ── Get help form, reached from the face step ───────────────────────────────
  //
  // Not locked yet, so "Back" returns to the camera: the person can still try again.
  if (stage === "help") {
    return (
      <Dialog open={open} onClose={dismiss} className="max-w-[380px]">
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <LifeBuoy className="h-12 w-12 text-primary" />
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.4px] text-foreground">
              Get help from Attend support
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed tracking-[-0.14px] text-foreground/60">
              Support will contact you to verify you on a video call or in person.
            </p>
          </div>
          {helpNoteField}
          {errorMsg && (
            <div className="w-full rounded-lg border border-red-200 bg-red-50 p-3 text-left text-sm text-red-600">
              {errorMsg}
            </div>
          )}
          <Button fullWidth size="lg" loading={helpPending} onClick={() => askForHelp()}>
            Send request
          </Button>
          <Button
            fullWidth
            size="lg"
            variant="outline"
            onClick={() => {
              setErrorMsg(null);
              setStage("face");
            }}
          >
            Back to the camera
          </Button>
        </div>
      </Dialog>
    );
  }

  // ── Selfie locked: 5 failures in a row ──────────────────────────────────────
  //
  // The backend refuses the selfie now (423) without even calling the provider, so the camera is
  // never offered here. The only way forward is Attend support, who verify the person on a video
  // call or in person; until then every AGM that wants the selfie refuses their RSVP.
  if (stage === "locked") {
    return (
      <Dialog open={open} onClose={dismiss} className="max-w-[380px]">
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <AlertCircle className="h-12 w-12 text-amber-500" />
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.4px] text-foreground">
              Face check locked
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed tracking-[-0.14px] text-foreground/60">
              {LOCKED_COPY}
            </p>
          </div>
          {helpNoteField}
          {errorMsg && (
            <div className="w-full rounded-lg border border-red-200 bg-red-50 p-3 text-left text-sm text-red-600">
              {errorMsg}
            </div>
          )}
          <Button fullWidth size="lg" loading={helpPending} onClick={() => askForHelp()}>
            <LifeBuoy className="mr-1.5 h-4 w-4" />
            Get help
          </Button>
          <Button fullWidth size="lg" variant="outline" onClick={dismiss}>
            {dismissLabel}
          </Button>
        </div>
      </Dialog>
    );
  }

  // ── Get help sent ───────────────────────────────────────────────────────────
  //
  // Not verified yet — support acts later — so this closes with `dismiss`, never `finish`: the
  // host must not replay the action it was holding (the RSVP would just be refused again).
  if (stage === "help-sent") {
    const when = helpRequestedAt ? new Date(helpRequestedAt) : null;
    return (
      <Dialog open={open} onClose={dismiss} className="max-w-[380px]">
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <MailCheck className="h-12 w-12 text-emerald-600" />
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.4px] text-foreground">
              Help is on the way
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed tracking-[-0.14px] text-foreground/60">
              Attend support will contact you to verify you on a video call or in person. Once
              they have, come back and confirm your attendance.
            </p>
            {when && !Number.isNaN(when.getTime()) && (
              <p className="mt-2 text-xs text-foreground/50">
                Requested {when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
              </p>
            )}
          </div>
          <Button fullWidth size="lg" onClick={dismiss}>
            {dismissLabel === "Close" ? "Done" : dismissLabel}
          </Button>
        </div>
      </Dialog>
    );
  }

  // ── Stage 3: confirmed ──────────────────────────────────────────────────────
  if (stage === "done") {
    // NIN: only claim success when the backend's own flag says so. We reach "done" in NIN mode
    // on a passed face match (whose hook awaits the status refetch) or when the flag was already
    // set, so this should never show — but if the refetch came back without it, "You're
    // Confirmed!" would be a lie the host's RSVP gate then contradicts by not RSVPing. Say so.
    if (isNin && !ninVerified) {
      return (
        <Dialog open={open} onClose={dismiss} className="max-w-[380px]">
          <div className="flex flex-col items-center gap-4 py-2 text-center">
            <AlertCircle className="h-12 w-12 text-amber-500" />
            <div>
              <h2 className="text-lg font-semibold tracking-[-0.4px] text-foreground">
                We couldn&apos;t confirm your check
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed tracking-[-0.14px] text-foreground/60">
                Please take the photo again.
              </p>
            </div>
            <Button
              fullWidth
              size="lg"
              onClick={() => {
                userStartedTyping.current = true;
                setErrorMsg(null);
                setStage(idNumber ? "face" : "id");
              }}
            >
              Try again
            </Button>
            <Button fullWidth size="lg" variant="outline" onClick={dismiss}>
              {dismissLabel}
            </Button>
          </div>
        </Dialog>
      );
    }

    // A completed submission does not always mean verified — it can land in the KYC-officer
    // review queue, or come back declined. Showing "You're Confirmed!" for those was a lie the
    // gates then contradicted by blocking the user, so defer to the notice instead. This reads
    // a status that `useKycStep3` has already refetched (it returns its invalidation promise).
    //
    // Not FULL_KYC alone any more: a BVN on file is enough when this AGM has the selfie switched
    // off, and Attend support's verification leaves `kycStatus` at BASIC_KYC. See `bvnModeDone`.
    if (!isNin && !bvnModeDone) {
      return (
        <Dialog open={open} onClose={finish} className="max-w-[380px]">
          <KycStatusNotice
            kyc={kyc}
            isLoading={kycLoading}
            actions={
              <Button fullWidth size="lg" onClick={finish}>
                Done
              </Button>
            }
          />
        </Dialog>
      );
    }

    return (
      <Dialog open={open} onClose={finish} className="max-w-[380px]">
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <BadgeCheck className="h-16 w-16 fill-emerald-500 text-white" />
          <div>
            <h2 className="text-lg font-semibold tracking-[-0.4px] text-foreground">
              You&apos;re Confirmed!
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed tracking-[-0.14px] text-foreground/60">
              Your identity has been verified and your{isNin ? "" : " AGM"} attendance is
              confirmed. See you there!
            </p>
          </div>
          <Button fullWidth size="lg" onClick={finish}>
            Done
          </Button>
        </div>
      </Dialog>
    );
  }

  // ── Stage 2: face registration (dark panel per the frame) ───────────────────
  if (stage === "face") {
    return (
      <Dialog open={open} onClose={dismiss} className="max-w-[340px] border-white/10 bg-[#1c1c1c]">
        <div className="flex flex-col items-center gap-1 text-center">
          <div className="flex w-full items-start justify-between">
            <span />
            <button
              onClick={dismiss}
              aria-label="Close"
              className="flex h-8 w-8 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white"
            >
              <span aria-hidden className="text-lg leading-none">&times;</span>
            </button>
          </div>

          <h2 className="text-base font-semibold tracking-[-0.32px] text-white">Face Registration</h2>
          <p className="text-xs tracking-[-0.12px] text-white/60">
            Position your face inside the oval and tap capture
          </p>

          {errorMsg && (
            <div className="mt-3 w-full rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-left text-xs text-red-300">
              {errorMsg}
            </div>
          )}

          <button
            type="button"
            onClick={capturing ? capture : startCamera}
            disabled={submitting}
            aria-label={capturing ? "Capture photo" : "Start camera"}
            className="relative mt-5 overflow-hidden bg-white/10 transition-opacity disabled:opacity-60"
            style={{ width: OVAL_W, height: OVAL_H, borderRadius: OVAL_W / 2 }}
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={cn(
                "absolute inset-0 h-full w-full object-cover",
                capturing ? "block" : "hidden"
              )}
              style={{ transform: "scaleX(-1)" }}
            />
            {!capturing && (
              <span className="absolute inset-0 flex items-center justify-center">
                <Camera className="h-10 w-10 text-white/70" />
              </span>
            )}
          </button>

          <p className="mt-5 text-xs tracking-[-0.12px] text-white/50">
            {submitting
              ? "Verifying your photo…"
              : capturing
                ? "Tap the oval to capture"
                : "Ensure your face is well-lit and clearly visible"}
          </p>

          {/* After a failed selfie (BVN mode): how many tries are left before the lock, and a way
              out to Attend support without waiting for it. NIN failures don't count toward the
              lock and support doesn't handle them, so NIN mode shows neither. */}
          {!isNin && selfieFailed && !submitting && (
            <div className="mt-3 flex flex-col items-center gap-1.5">
              {/* Only once one has been used: a BVN face-match failure doesn't count, and "5
                  attempts left" straight after a failure reads like a bug. */}
              {typeof kyc?.livenessAttemptsRemaining === "number" && kyc.livenessAttemptsRemaining < 5 && (
                <p className="text-xs text-amber-300">
                  {kyc.livenessAttemptsRemaining === 1
                    ? "1 attempt left"
                    : `${kyc.livenessAttemptsRemaining} attempts left`}
                </p>
              )}
              <button
                type="button"
                // Opens the Get help form (note + send) rather than sending straight away.
                onClick={() => {
                  stopCamera();
                  setCapturing(false);
                  setErrorMsg(null);
                  setStage("help");
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-white underline-offset-2 hover:underline"
              >
                <LifeBuoy className="h-3.5 w-3.5" />
                Can&apos;t get past this? Get help
              </button>
            </div>
          )}

          {/* No "I'll do this later" here any more — NIN is a real gate now and not skippable
              (decision 2026-09-14). The AGM/BVN path never had one. */}

          <canvas ref={canvasRef} className="hidden" />
        </div>
      </Dialog>
    );
  }

  // ── Stage 1: identity number (+ DOB for BVN, and a consent box for both) ────
  return (
    <Dialog open={open} onClose={dismiss} className="max-w-[420px]">
      <form onSubmit={onSubmitId} className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            {live && (
              <span className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-red-600 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-white">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> Live now
              </span>
            )}
            <h2 className="text-base font-semibold tracking-[-0.32px] text-foreground">
              Verify your identity
            </h2>
            <p className="mt-1 text-sm tracking-[-0.14px] text-foreground/60">
              {!isNin && live
                ? "This AGM is currently in session. Verify your BVN to join immediately."
                : `Enter your ${idLabel} to confirm your attendance at ${where}.`}
            </p>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Close"
            className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-foreground/50 transition-colors hover:bg-foreground/4 hover:text-foreground"
          >
            <span aria-hidden className="text-lg leading-none">&times;</span>
          </button>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-600">
            {errorMsg}
          </div>
        )}

        <div>
          <Input
            name={isNin ? "nin" : "bvn"}
            label={idLabel}
            inputMode="numeric"
            placeholder={idLabel}
            leftIcon={<CreditCard className="h-4 w-4" />}
            value={idNumber}
            onChange={(e) => {
              userStartedTyping.current = true;
              setIdNumber(e.target.value.replace(/\D/g, "").slice(0, 11));
            }}
          />
          <p className="mt-1.5 text-xs text-foreground/60">
            Dial{" "}
            <span className="font-semibold text-emerald-600">{isNin ? "*346#" : "*565*0#"}</span> to
            retrieve it.
          </p>
        </div>

        {/* BVN only. Step 1 verifies the BVN *against* a date of birth, so the lookup needs it
            even though the frame shows a lone field. NIN deliberately doesn't ask for one — it's
            optional on the backend and left out by decision (2026-09-14). */}
        {!isNin && (
          <Input
            name="dob"
            label="Date of Birth"
            inputMode="numeric"
            placeholder="DD/MM/YYYY"
            leftIcon={<Calendar className="h-4 w-4" />}
            value={dob}
            onChange={(e) => {
              userStartedTyping.current = true;
              handleDobChange(e.target.value);
            }}
          />
        )}

        {/* NIN consent — one short line with a tick box (decision 2026-09-14), without BVN's long
            disclosure section. Unticked by default and gates submit. The backend requires
            `consent: true` and timestamps it as an audit record, so it must come from a real tick
            here. Signup's passive "you agree to our Terms" line was deliberately NOT reused: it
            never mentions NIN, and it isn't recorded anywhere. */}
        {isNin && (
          <label
            htmlFor="ninConsent"
            className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-foreground/6 bg-foreground/3 p-3 text-xs leading-relaxed text-foreground"
          >
            <input
              id="ninConsent"
              name="ninConsent"
              type="checkbox"
              checked={hasConsented}
              onChange={(e) => setHasConsented(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-foreground/20 accent-primary"
            />
            <span>I agree to Attend checking my NIN with NIMC.</span>
          </label>
        )}

        {/* Mandatory NDPA/CBN consent for the BVN lookup — un-ticked by default, gates submit. */}
        {!isNin && (
          <div className="space-y-2.5 rounded-xl border border-foreground/6 bg-foreground/3 p-3">
            <label
              htmlFor="bvnConsent"
              className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-foreground"
            >
              <input
                id="bvnConsent"
                name="bvnConsent"
                type="checkbox"
                checked={hasConsented}
                onChange={(e) => setHasConsented(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-foreground/20 accent-primary"
              />
              <span>
                I consent to the processing of my BVN and Date of Birth for identity verification.
              </span>
            </label>

            <button
              type="button"
              onClick={() => setShowDisclosure((v) => !v)}
              aria-expanded={showDisclosure}
              className="flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Read regulatory disclosure
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showDisclosure && "rotate-180")} />
            </button>

            {showDisclosure && (
              <div className="space-y-2 rounded-lg border border-foreground/6 bg-white p-3 text-[11px] leading-relaxed text-foreground/60">
                <p className="font-semibold text-foreground">
                  Pursuant to the Nigeria Data Protection Act (NDPA 2023) &amp; CBN Regulations:
                </p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>
                    We require your explicit consent to retrieve and validate your BVN biodata via our
                    licensed verification partners (Dojah / NIBSS).
                  </li>
                  <li>
                    Your identity details are used <strong>solely</strong> to verify your eligibility for
                    shareholder participation and voting.
                  </li>
                  <li>
                    Your BVN will <strong>never</strong> be shared with unauthorized third parties or used
                    to access your bank accounts.
                  </li>
                </ul>
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-900">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span>
                    By ticking the box above, you authorize Attend and its licensed partners to verify
                    your BVN details.
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        <Button
          type="submit"
          fullWidth
          size="lg"
          loading={step1Pending || ninPending}
          disabled={!canSubmitId}
        >
          {step1Pending || ninPending ? "Verifying…" : "Verify & Confirm"}
        </Button>

        <p className="text-center text-xs text-foreground/50">
          {isNin
            ? "Your NIN is encrypted and used only for this check."
            : `Your ${idLabel} is encrypted and used only to verify your identity.`}
        </p>
      </form>
    </Dialog>
  );
}
