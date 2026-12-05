import { version } from "../../package.json";

/**
 * Sent with every liveness selfie (`appVersion` on POST /participant/kyc/step3) so Attend support
 * can see which build someone kept failing on. Prefixed so web attempts aren't mistaken for a
 * mobile build with the same number.
 */
export const APP_VERSION = `web-${version}`;
