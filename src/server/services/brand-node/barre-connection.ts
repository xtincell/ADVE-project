import { PORTFOLIO_BARRE_INSTANCE } from "@/domain/portfolio-reference";

/** The configured agency corpus is not a grant to another company. */
export function canAccessBarre(actor: { role: string; operatorId: string | null }) {
  return actor.role === "ADMIN" || Boolean(actor.operatorId &&
    (process.env.PORTFOLIO_BARRE_OPERATOR_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean).includes(actor.operatorId));
}

/** Installation-controlled address, never a request parameter or a source reference. */
export function barreUpstreamUrl(path: string[]) {
  const configured = process.env.PORTFOLIO_BARRE_UPSTREAM;
  if (!configured) throw new Error("La connexion de votre équipe à La Barre reste à configurer.");
  const base = new URL(configured);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password ||
      base.pathname !== "/" || base.search || base.hash ||
      path.some((part) => !part || part === "." || part === ".." || /[\\/\u0000-\u001f\u007f]/.test(part))) {
    throw new Error("La connexion à La Barre n’est pas valide.");
  }
  return new URL(path.map(encodeURIComponent).join("/"), base);
}

/**
 * Relay delay for a native path. An original (a review film up to 200 MB, an
 * animated GIF, a BAT PDF) is sent from a slow uplink or read back by a video
 * player: a minute cuts it. Only `assets/review/originaux/` gets the long delay
 * (one hour, La Barre's own reception delay); everything else keeps 60 s.
 */
export const BARRE_RELAY_TIMEOUT_MS = 60_000;
export const BARRE_ORIGINAL_TIMEOUT_MS = 3_600_000;
export function barreRelayTimeout(rel: string) {
  return /^assets\/review\/originaux\/[^/]+$/.test(rel) ? BARRE_ORIGINAL_TIMEOUT_MS : BARRE_RELAY_TIMEOUT_MS;
}

/** Business source identity stays stable across a deployment's restoration. */
export function barreBinding() {
  const instance = process.env.PORTFOLIO_BARRE_INSTANCE ?? PORTFOLIO_BARRE_INSTANCE;
  const depot = process.env.PORTFOLIO_BARRE_DEPOT ?? "beignet-paradise.json";
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(instance) ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}\.json$/.test(depot)) {
    throw new Error("L’identité de la connexion à La Barre n’est pas valide.");
  }
  return { instance, depot };
}
