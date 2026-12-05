import { ApiResponse } from "./api";
import type { LivenessStatus } from "./kyc";

export interface EventBranding {
  logoUrl?: string | null;
  brandColor?: string | null;
}

// Teaser gallery. `url` is a signed link that expires in ~urlExpiresInSeconds (~1h) — read
// fresh off the event detail response, never persisted or cached across page loads. Only
// READY items carry a usable `url`; AWAITING_UPLOAD is organiser-side only and never appears
// in the participant response, but the check costs nothing.
export interface LaunchMediaItem {
  id: string;
  mediaType: "IMAGE" | "VIDEO";
  status: "READY" | "AWAITING_UPLOAD";
  url: string | null;
  urlExpiresInSeconds?: number;
  contentType?: string;
  originalFilename?: string;
  sizeBytes?: number;
  title?: string | null;
  orderIndex?: number;
}

export interface EventListItem {
  id: string;
  title: string;
  eventType: string;
  format: string;
  status: string;
  date: string;
  startTime: string;
  venue: string;
  /**
   * Null until the organiser sets a link. Since Zoom links are no longer created
   * at event-creation time, a VIRTUAL/HYBRID event can legitimately have no join
   * link right up to (and past) its start time ΓÇö gate "Join" on this being set.
   */
  streamUrl: string | null;
  organizerName: string;
  organizerLogo: string;
  registerId?: string;
  registerName?: string;
  maximumCapacity: number;
  rsvpEnabled?: boolean;
  featured?: boolean;
  /**
   * Eligible via the shareholder register (AGMs) or invited ΓÇö not necessarily an actual
   * RSVP. Use `hasRsvped` to gate RSVP/Cancel-RSVP-style actions; this alone isn't enough
   * for that (confirmed 2026-08-17, after it drove a "confirmed" badge + a Cancel RSVP
   * button that failed with "not registered" for someone who was only on the register).
   */
  registered: boolean;
  /** True only once a real RSVP (`EventRegistration` row) exists. */
  hasRsvped?: boolean;
  /** Whether this event asks for ID before RSVP. See `EventDetail.kycRequired`. */
  kycRequired?: boolean;
  /**
   * How many people have RSVP'd. The detail response calls this `registeredCount`; the LIST
   * response calls it `rsvpCount`.
   *
   * Optional and treated as unproven: the backend's list schema declares it, but that schema is
   * known to be stale in both directions (it omits `flyerUrl`, `organizerLogo` and `branding`,
   * which list responses demonstrably do return). So every consumer must render only when it is
   * actually present rather than defaulting to 0 — a card claiming "0 registered" for an event
   * with attendees is worse than a card that says nothing.
   */
  rsvpCount?: number | null;
  branding?: EventBranding;
  flyerUrl?: string | null;
  bannerUrl?: string | null;
  brandPrimary?: string | null;
  brandAccent?: string | null;
}

export interface SpeakerItem {
  id: string;
  name: string;
  roleTitle: string;
  bio: string;
}

export interface AgendaItemDetail {
  id: string;
  time: string;
  title: string;
  speaker: string;
  orderIndex: number;
  durationMinutes?: number;
}

export interface EventDetail {
  id: string;
  title: string;
  description: string;
  eventType: string;
  format: string;
  status: string;
  date: string;
  startTime: string;
  venue: string;
  /** Null until the organiser sets a link ΓÇö see the note on `EventListItem.streamUrl`. */
  streamUrl: string | null;
  organizerName: string;
  organizerLogo: string;
  organizerPrimaryColor: string;
  registerId?: string;
  registerName?: string;
  maximumCapacity: number;
  registeredCount: number;
  rsvpEnabled?: boolean;
  featured?: boolean;
  /** RSVP'd OR on the register (backend, 2026-10-15). Not proof of either on its own: use
   *  `hasRsvped` for RSVP actions and `isShareholder` for shareholder-only ones. */
  registered: boolean;
  /** On this AGM's shareholder register (active), whether or not they RSVP'd. Always false for
   *  non-AGM events. Decides voting, proxy and pre-vote. Added by the backend 2026-10-15. */
  isShareholder?: boolean;
  /** True only once a real RSVP (`EventRegistration` row) exists. */
  hasRsvped?: boolean;
  /**
   * Whether this event asks for ID before RSVP (backend, 2026-12-04). Organisers set it per
   * event, so it decides the gate, not the event type:
   *   false            nothing, just RSVP
   *   true + AGM/EGM   verified BVN, plus the selfie unless `livenessRequired` is false
   *   true + any other verified NIN
   * Optional only until that backend change is deployed: `undefined` means an older backend, and
   * the app falls back to the old by-type rules (see lib/kyc-gate `identityNeededFor`).
   */
  kycRequired?: boolean;
  /** AGM/EGM only (null otherwise). False when the organiser switched the selfie off for this
   *  AGM, or when `kycRequired` is false. */
  livenessRequired?: boolean | null;
  /** AGM/EGM only. Already passed for THIS event: their own selfie, or Attend support. */
  livenessSatisfied?: boolean | null;
  /** AGM/EGM only. LOCKED means don't open the camera: offer Get help instead. */
  livenessStatus?: LivenessStatus | null;
  agmProxyEnabled: boolean;
  speakers?: SpeakerItem[];
  agenda?: AgendaItemDetail[];
  // Design-main UI fields ΓÇö kept ready for when the backend provides them.
  tags?: string[];
  waitlisted?: boolean;
  pressKitReleased?: boolean;
  branding?: EventBranding;
  flyerUrl?: string | null;
  bannerUrl?: string | null;
  brandPrimary?: string | null;
  brandAccent?: string | null;
  /** Resolved AGM override → organisation setting → platform default. Never null per the backend. */
  supportEmail?: string | null;
  /** Teaser images/videos. Generalised to every event type as of 2026-09-14; was Launch-only. */
  launchMedia?: LaunchMediaItem[];
  /** Known before the event goes live. A webinar's join link is `zoom.us/w/…`, not `/j/`. */
  zoomType?: "MEETING" | "WEBINAR" | null;
  /**
   * The SDK join number — the webinar id for a webinar. Prefer this over reading the number
   * out of the join link. Participant detail: set whenever the event has a Zoom session.
   * Guest /view: null until the event is LIVE.
   */
  zoomMeetingNumber?: number | string | null;
  /** The real SDK passcode. A join link's `pwd` is an encoded token, not always this. */
  zoomPassword?: string | null;
  /**
   * Guest /join and /view only. Always set: the proxy's email when one was given at assignment,
   * otherwise a per-session placeholder. Pass as the SDK `userEmail` (mandatory for webinars);
   * never show it to the guest. Signed-in users use their own account email instead.
   */
  zoomUserEmail?: string | null;
  /** Guest /view's name for the join link. */
  zoomJoinUrl?: string | null;
  /** The signed-in user's own webinar panelist token (the tk= in their Zoom panelist link).
   *  Only present when they are a panelist on this event's webinar. Backend ask 2026-10-09. */
  zoomPanelistToken?: string | null;
  /** Alternative to zoomPanelistToken: their full panelist join link; the token is read from it. */
  zoomPanelistJoinUrl?: string | null;
  /** Guest proxy sessions only; null when none was given at assignment. */
  proxyEmail?: string | null;
}

// Public guest browse (`GET /guest/events`) returns a deliberately slim event ΓÇö no
// module, capacity or registration state, since the caller isn't authenticated yet.
export interface GuestEventListItem {
  id: string;
  title: string;
  date: string;
  /** Last day of a multi-day event. Keeps an ongoing event on the guest list past its start. */
  endDate?: string | null;
  startTime: string;
  branding?: EventBranding;
  eventType?: string;
  status?: string;
  flyerUrl?: string | null;
  bannerUrl?: string | null;
}

export interface GuestEventsListData {
  events: GuestEventListItem[];
  page: number;
  size: number;
  totalCount: number;
}

export type GuestEventsListResponse = ApiResponse<GuestEventsListData>;

export interface MyTicket {
  registrationId: string;
  eventId: string;
  eventTitle: string;
  eventDate: string;
  eventVenue: string;
  participantName: string;
  participantEmail: string;
  qrToken: string;
  checkedIn: boolean;
  checkedInAt: string;
  registeredAt: string;
}

export interface EventsListData {
  totalCount: number;
  page: number;
  size: number;
  events: EventListItem[];
}

export interface EventsQueryParams {
  search?: string;
  eventType?: string;
  status?: string;
  page?: number;
  size?: number;
}

export type EventsListResponse = ApiResponse<EventsListData>;
export type EventDetailResponse = ApiResponse<EventDetail>;
export type MyTicketResponse = ApiResponse<MyTicket>;

export interface ActivePollOption {
  id: string;
  text: string;
}

export interface ActivePollResponse {
  id: string;
  question: string;
  options: ActivePollOption[];
  myResponse: string | null;
  status: "OPEN" | "CLOSED";
}

export interface FileItem {
  id: string;
  // The live API returns `name`; `title` was in the (outdated) Swagger schema ΓÇö
  // keep it optional as a fallback.
  name: string;
  title?: string;
  sizeLabel: string;
  status: "RELEASED" | "EMBARGOED";
  releaseMode: "MANUAL" | "SCHEDULED";
  scheduledReleaseAt: string | null;
  releasedAt: string | null;
  uploadedAt: string;
  downloadUrl: string;
}

export interface PressKitResponse {
  releasedCount: number;
  totalCount: number;
  files: FileItem[];
}

export type ApiResponseActivePollResponse = ApiResponse<ActivePollResponse>;
export type ApiResponsePressKitResponse = ApiResponse<PressKitResponse>;
