import { apiClient } from "@/lib/api-client";
import {
  KycStatusResponse,
  KycStep1Request,
  KycStep2Request,
  KycStep3Request,
  BvnSelfieRequest,
  BvnSelfieResponse,
  NinSubmitRequest,
  NinSelfieRequest,
  NinSelfieResponse,
  LivenessHelpRequest,
  LivenessHelpResponse,
  ApiResponse,
} from "@/types";

export const kycClient = {
  getStatus: async () => {
    const response = await apiClient.get<KycStatusResponse>(
      "/api/v1/participant/kyc",
    );
    return response.data;
  },

  // Step 1 — BVN verification (v1: record BVN)
  step1: async (data: KycStep1Request) => {
    const response = await apiClient.post<ApiResponse>(
      "/api/v1/participant/kyc/step1",
      data,
    );
    return response.data;
  },

  // Standalone BVN + selfie re-check via Dojah. Read-only — saves nothing and changes
  // no KYC state, so it is deliberately NOT named step1: it runs after step 3 (liveness)
  // purely to confirm the fresh selfie matches the BVN on file.
  bvnSelfieCheck: async (data: BvnSelfieRequest) => {
    const response = await apiClient.post<BvnSelfieResponse>(
      "/api/v1/participant/kyc/bvn-selfie/v2",
      data,
    );
    return response.data;
  },

  // Step 2 — submit CHN
  step2: async (data: KycStep2Request) => {
    const response = await apiClient.post<ApiResponse>(
      "/api/v1/participant/kyc/step2",
      data,
    );
    return response.data;
  },

  // Step 2 — skip CHN
  step2Skip: async () => {
    const response = await apiClient.post<ApiResponse>(
      "/api/v1/participant/kyc/step2/skip",
    );
    return response.data;
  },

  // "Get help" — for someone who can't pass the selfie. Puts them in Attend support's queue;
  // support then verifies them on a video call or in person. Repeat calls within 24h only move
  // `requestedAt`. 409 ALREADY_VERIFIED if their liveness is already done, 404 EVENT_NOT_FOUND
  // for an unknown eventId.
  requestLivenessHelp: async (data: LivenessHelpRequest) => {
    const response = await apiClient.post<LivenessHelpResponse>(
      "/api/v1/participant/kyc/liveness/help",
      data,
    );
    return response.data;
  },

  // Step 3 — liveness / selfie check. Every attempt is counted: 5 failures in a row lock it,
  // and from the 5th failure on it returns 423 LIVENESS_LOCKED without calling the provider.
  // 422 LIVENESS_CHECK_FAILED is an ordinary failure; 503 (provider down) is never counted.
  step3: async (data: KycStep3Request) => {
    const response = await apiClient.post<ApiResponse>(
      "/api/v1/participant/kyc/step3",
      data,
    );
    return response.data;
  },

  // NIN step 1 — lookup only. Stores the NIN on the account; does NOT pass anyone.
  // 409 duplicate / already verified, 422 lookup or name mismatch, 503 provider down.
  ninSubmit: async (data: NinSubmitRequest) => {
    const response = await apiClient.post<ApiResponse>(
      "/api/v1/participant/kyc/nin",
      data,
    );
    return response.data;
  },

  // NIN step 2 — face match against the NIMC photo. A pass sets `ninVerified`; a failed
  // match is HTTP 200 with `valid: false`. Only a provider outage is non-2xx (503).
  ninSelfie: async (data: NinSelfieRequest) => {
    const response = await apiClient.post<NinSelfieResponse>(
      "/api/v1/participant/kyc/nin-selfie",
      data,
    );
    return response.data;
  },
};
