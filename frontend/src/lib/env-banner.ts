/**
 * UI pack 3c: the test-system banner, drawn by the app itself.
 *
 * The UAT frontend container sets ENVIRONMENT_BANNER=uat at runtime (server
 * side only, never in the browser bundle); production leaves it unset, so
 * production shows no banner. Before 3c, nginx injected the banner from
 * outside the app: the page became 36 px taller than the window and every
 * drawer made the whole app jump (see the Owner's canvas, board 21).
 */
export type EnvironmentBanner = "uat";

export const ENV_BANNER_HEIGHT_PX = 36;

export function environmentBanner(value: string | undefined = process.env.ENVIRONMENT_BANNER): EnvironmentBanner | null {
  return (value ?? "").trim().toLowerCase() === "uat" ? "uat" : null;
}
