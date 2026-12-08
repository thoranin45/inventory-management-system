import { BASE_URL, COMBOS, PROFILE, SETTINGS, selectRoutes } from "./support/settings";
import { resetReport } from "./support/report";

/** Starts a clean report folder and records what this run covers. */
export default function globalSetup(): void {
  const { routes, dynamicSkipped } = selectRoutes();
  resetReport({
    startedAt: new Date().toISOString(),
    baseURL: BASE_URL,
    profile: PROFILE,
    role: SETTINGS.role,
    combos: COMBOS.map((c) => c.name),
    routes,
    dynamicSkipped,
    axe: SETTINGS.axe,
    strict: SETTINGS.strict,
    screenshots: SETTINGS.screenshots,
  });
}
