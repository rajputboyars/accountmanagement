import { ForbiddenError } from "./errors";
import { isDemoMode } from "./env";

/**
 * On the public demo (DEMO_MODE=true) every visitor shares one synthetic owner identity, so actions that would
 * change who can sign in, reset approvals, end other people's sessions or make an irreversible accounting switch
 * are refused on the server, whatever role the caller holds. Not used in client deployments (DEMO_MODE is refused
 * there by the preflight and by the production environment check).
 */
export function assertNotDemo(what: string, source: Record<string, string | undefined> = process.env): void {
  if (isDemoMode(source)) throw new ForbiddenError(`${what} is switched off in the public demo. It works in a real installation.`);
}
