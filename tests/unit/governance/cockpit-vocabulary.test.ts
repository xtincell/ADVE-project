/**
 * Anti-drift CI — vocabulaire client du Cockpit (lot 11, audit UX 2026-07-11 §T1).
 *
 * Le Cockpit est le portail VENDU au client : le vocabulaire à l'écran est
 * 100 % business (KB `docs/governance/context/UPGRADERS-LAFUSEE-KB.md` §3).
 * Les noms mythologiques internes (Neteru), les noms de mécanismes (ADVERTIS,
 * APOGEE) et la plomberie (réfs ADR, IntentEmission, function-calling)
 * n'apparaissent pas dans une chaîne rendue, sauf les déclarations de
 * responsabilité du DAM expressément demandées par l'opérateur (2026-11-05).
 *
 * Méthode : on scanne les fichiers `.tsx` du portail cockpit, on retire les
 * commentaires (les identifiants de code — `trpc.jehuty.*`, `JehutyFeedItem`,
 * `nav.notoria` — ne matchent pas grâce aux frontières de mot et à la casse),
 * puis on cherche les motifs interdits dans les LITTÉRAUX DE CHAÎNE et le
 * TEXTE JSX uniquement. Toute nouvelle occurrence casse le build.
 *
 * Lot 0 (ADR-0123, résolution partielle réversible) : « ADVE » reste
 * client-facing (méthode vendue, glosée « Architecture des Expériences ») ;
 * « RTIS » / « ADVE-RTIS » sortent des chaînes client (arbre interne, KB §12)
 * — motif testé ci-dessous. Les lettres individuelles A…S restent en badge
 * (initiales des noms business affichés) et ne sont pas testées.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "../../..");
const SCAN_DIRS = [
  join(ROOT, "src/app/(cockpit)"),
  join(ROOT, "src/components/cockpit"),
  join(ROOT, "src/components/pillars"),
  // Dette (d) audit UX 2026-07-11 — le FUNNEL PUBLIC parle au prospect le
  // même langage que le Cockpit au founder (ADR-0123) : intake + composants
  // du funnel sous verrou.
  join(ROOT, "src/app/(intake)"),
  join(ROOT, "src/components/intake"),
  // Audit 2026-07-16 `oracle-jargon-neteru-client` — le LIVRABLE PHARE
  // (grille cockpit, page partagée publique, PDF) échappait au verrou qui
  // interdit exactement ces mots.
  join(ROOT, "src/components/strategy-presentation"),
  join(ROOT, "src/app/(shared)"),
  // SHK-0002 point 5 (2026-11-11) — la bibliothèque publique Argos dit d'où
  // vient ce qu'elle affiche : ses textes de source parlent au lecteur public.
  join(ROOT, "src/app/(public)/argos"),
  join(ROOT, "src/components/argos"),
];
// Composants hors components/cockpit mais rendus dans le portail founder,
// + sources de chaînes rendues au prospect (grille /pricing).
const EXTRA_FILES = [
  join(ROOT, "src/app/leaderboard/page.tsx"),
  join(ROOT, "src/lib/i18n/pages/leaderboard.ts"),
  // 4.11.d — écran d'attente et rapport du diagnostic, lus par le prospect.
  join(ROOT, "src/lib/i18n/pages/intake-result.ts"),
  join(ROOT, "src/app/api/intake/[token]/pdf/route.ts"),
  join(ROOT, "src/app/la-barre/[[...path]]/route.ts"),
  // Page d'entrée de La Barre, lue sans être connecté (refus de connexion et d'équipe).
  join(ROOT, "src/app/la-barre/access-page.ts"),
  join(ROOT, "src/app/la-barre/partage/[token]/[[...path]]/route.ts"),
  // Page de revue d'une pièce, lue par le client sans compte, et refus lus par l'agence (ADR-0247).
  join(ROOT, "src/server/services/brand-node/barre-revue.ts"),
  join(ROOT, "src/server/services/brand-node/barre-revue-page.ts"),
  join(ROOT, "src/server/services/brand-node/barre-context.ts"),
  join(ROOT, "src/server/services/brand-node/barre-document.ts"),
  join(ROOT, "src/server/services/brand-node/barre-document-runtime.ts"),
  join(ROOT, "src/server/services/brand-node/barre-connection.ts"),
  // LB4 — refus et accusés du bilan de campagne, lus par La Barre.
  join(ROOT, "src/server/services/brand-node/barre-review.ts"),
  join(ROOT, "src/server/services/ingestion-pipeline/barre-review.ts"),
  join(ROOT, "src/domain/barre-campaign-review.ts"),
  join(ROOT, "src/components/shared/markdown-content.tsx"),
  join(ROOT, "src/server/services/notoria/generate-typed-recos.ts"),
  join(ROOT, "src/lib/strategy/roadmap-routes.ts"),
  join(ROOT, "src/lib/types/field-labels.ts"),
  join(ROOT, "src/domain/field-provenance.ts"),
  join(ROOT, "src/domain/signal-observation.ts"),
  join(ROOT, "src/lib/release-notes.ts"),
  join(ROOT, "src/lib/operate-config.ts"),
  join(ROOT, "src/components/brand/source-preparation-option.tsx"),
  join(ROOT, "src/components/brand/source-read-dialog.tsx"),
  join(ROOT, "src/components/brand/document-library.tsx"),
  join(ROOT, "src/components/brand/asset-dossier.tsx"),
  join(ROOT, "src/components/brand/financial-document-panel.tsx"),
  join(ROOT, "src/domain/financial-document.ts"),
  join(ROOT, "src/server/services/financial-brain/break-even-docx.ts"),
  join(ROOT, "src/components/brand/public-identity-review.tsx"),
  join(ROOT, "src/components/brand/guidelines-document.tsx"),
  join(ROOT, "src/components/creative-intelligence/recipe-cards.tsx"),
  join(ROOT, "src/components/creative-intelligence/advanced-observations.tsx"),
  join(ROOT, "src/components/portfolio/BrandWorkspace.tsx"),
  join(ROOT, "src/components/portfolio/BrandNodeForm.tsx"),
  join(ROOT, "src/components/portfolio/WorkspaceAssets.tsx"),
  join(ROOT, "src/components/portfolio/PortfolioReferencesForm.tsx"),
  join(ROOT, "src/components/portfolio/PortfolioTreeView.tsx"),
  join(ROOT, "src/components/portfolio/PortfolioShell.tsx"),
  join(ROOT, "src/components/portfolio/AssetContent.tsx"),
  join(ROOT, "src/components/neteru/overton-radar.tsx"),
  join(ROOT, "src/components/neteru/apogee-maintenance-dashboard.tsx"),
  join(ROOT, "src/components/neteru/ptah-forge-button.tsx"),
  join(ROOT, "src/components/neteru/ptah-kiln-tracker.tsx"),
  join(ROOT, "src/components/neteru/ptah-asset-library.tsx"),
  join(ROOT, "src/lib/i18n/pages/production.ts"),
  // Dette 4.11.a — entrées manquantes du livrable et résumés de production,
  // rendus dans l'atelier Production du cockpit.
  join(ROOT, "src/domain/production-inputs.ts"),
  join(ROOT, "src/server/services/deliverable-orchestrator/composer.ts"),
  join(ROOT, "src/server/services/monetization/pricing-tiers.ts"),
];

/**
 * Surfaces gardées `<OperatorSurface>` — le founder ne les voit pas, la purge
 * de leur vocabulaire est tolérée le temps d'être faite. Dette (c) audit UX
 * 2026-07-11 : allowlist VIDÉE — `brand/rtis(+synthese)` sont devenues des
 * redirects vers le hub Stratégie, `apogee-maintenance` a été purgée. Toute
 * nouvelle entrée doit porter une justification.
 */
const OPERATOR_GATED_ALLOWLIST: ReadonlyArray<string> = [];

/** Directive explicite 2026-11-05 : le DAM est gouverné par un Neteru et
 * expose son responsable. Exception à ces textes exacts de responsabilité,
 * jamais au fichier entier ni aux autres règles de vocabulaire. */
const DAM_RESPONSIBILITY_TEXT: Readonly<Record<string, readonly string[]>> = {
  "src/app/(cockpit)/cockpit/brand/assets/page.tsx": [
    "Gouverné par Mestor",
    "Mestor gouverne la conservation, la provenance et le cycle de vie des actifs. Artemis orchestre les livrables, Glory prépare les contenus et Ptah produit les médias. Votre équipe choisit les éditions à retenir.",
  ],
  "src/components/brand/asset-dossier.tsx": ["Mestor"],
};

const FORBIDDEN: Array<{ name: string; re: RegExp }> = [
  { name: "mythologie/mécanisme", re: /\b(ADVERTIS|APOGEE|Jehuty|Notoria|Mestor|Artemis|Seshat|Ptah|Anubis|Imhotep|Thot|Tarsis|NETERU)\b/ },
  { name: "plomberie IntentEmission", re: /\bIntentEmission\b/ },
  { name: "réf ADR", re: /\bADR-\d{4}\b/ },
  { name: "function-calling", re: /function-calling/ },
  { name: "RTIS (Lot 0 — ADR-0123)", re: /\bADVE-RTIS\b|\bRTIS\b/ },
  /**
   * Valeurs d'énumération rendues telles quelles.
   *
   * Le verrou attrapait la mythologie et les réfs internes, pas les états
   * bruts du modèle de données — et c'est par là que le jargon revenait.
   * Relevé le 2026-07-29 sur le LIVRABLE PHARE (`/cockpit/brand/proposition`),
   * lu par le porteur de marque : « Manquantes (PENDING) », « REGEN forcé même
   * sur sections COMPLETE », « Périmées (STALE / FAILED) », « Complétez A·D·V·E
   * (au moins ENRICHED) ». Aucun de ces mots ne veut dire quoi que ce soit
   * hors du code.
   *
   * Seules les occurrences DANS une phrase sont visées : un littéral qui n'est
   * QUE l'identifiant (`"PENDING"`, comparaison de statut) est déjà exclu par
   * `IDENTIFIER_CHUNK`.
   */
  {
    name: "état interne brut rendu au client",
    re: /\b(PENDING|GENERATING|COMPLETE|FAILED|STALE|REGEN|ENRICHED|DRAFT|ACTIVE|ARCHIVED)\b/,
  },
];

/**
 * Chunks « identifiants » à ignorer : littéraux qui détectent des codes
 * backend (`readiness/RTIS_CASCADE`, kinds `*_RTIS*`, kinds SCREAMING_SNAKE
 * comme `MAINTAIN_APOGEE`) — jamais rendus tels quels, ce sont des
 * comparaisons de kinds ou de messages d'erreur.
 */
const IDENTIFIER_CHUNK = /RTIS_|_RTIS|readiness\/|^["'`][A-Z][A-Z0-9_]{2,}["'`]$/;

/**
 * Chaînes de CLASSES CSS — jamais lues par un humain.
 *
 * Un gabarit de `className` contient couramment une comparaison de statut
 * (`${d.status === "PENDING" ? "text-success" : …}`) : le littéral entier
 * remonte alors comme un seul morceau et déclenche un faux positif sur les
 * états internes. On les écarte à la signature Tailwind, jamais au nom de
 * fichier — un vrai texte n'a pas de `rounded-full px-2 py-0.5`.
 */
const CSS_CLASS_CHUNK =
  /\b(?:rounded-|text-\[?(?:xs|sm|base|lg|xl|2xs)|bg-|border-|px-\d|py-\d|h-\d|w-\d|flex-|gap-\d|font-(?:medium|semibold|bold)|tracking-|shrink-0)/;

/**
 * Morceaux qui sont du CODE, pas de la prose.
 *
 * L'extracteur ratisse large (littéraux + texte JSX) : il capte donc aussi des
 * fragments d'expression — `r.status === "PENDING"`, `.filter(n => …)`. Une
 * phrase destinée à l'écran ne contient ni `===`, ni `=>`, ni `.status`.
 * Sans ce discriminant, le motif « état interne » serait noyé de faux positifs
 * et finirait allowlisté par lassitude — c'est-à-dire désarmé.
 */
const CODE_CHUNK = /===|!==|=>|\.status\b|\.filter\(|\.map\(|\?\?|&&/;

function walk(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, acc);
    else if (/\.tsx?$/.test(entry) && !/\.(test|stories)\.tsx?$/.test(entry)) acc.push(p);
  }
  return acc;
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

/** Extrait ce qui atteint potentiellement l'écran : littéraux + texte JSX. */
function renderableChunks(src: string): Array<{ chunk: string; line: number }> {
  const out: Array<{ chunk: string; line: number }> = [];
  const lineOf = (idx: number) => src.slice(0, idx).split("\n").length;
  // Littéraux de chaîne (doubles, simples, template) — multi-lignes inclus.
  const literalRe = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  for (const m of src.matchAll(literalRe)) {
    out.push({ chunk: m[0], line: lineOf(m.index ?? 0) });
  }
  // Texte JSX entre balises : `>Texte<` (sans expressions — celles-ci passent
  // par les littéraux ci-dessus).
  const jsxTextRe = />([^<>{}]*[A-Za-zÀ-ÿ][^<>{}]*)</g;
  for (const m of src.matchAll(jsxTextRe)) {
    out.push({ chunk: m[1]!, line: lineOf(m.index ?? 0) });
  }
  return out;
}

/**
 * Extension audit 2026-07-16 (`lafusee-jargon-hors-verrou-adr0123`) — la plus
 * grosse surface LEAD (marketing/landing/upgraders) était sans verrou. Sous-
 * ensemble interdit dédié : les 7 noms Neteru en ACCENT typographique et
 * « APOGEE » (registre aéronautique) sont des décisions DA documentées
 * (marketing-gouverneurs.tsx header) et restent permis ; les sous-marques
 * internes (Notoria/Tarsis/Jehuty), « ADVERTIS », les pseudo-outils
 * (« Mestor.scan ») et la plomberie restent interdits.
 */
const MARKETING_SCAN_DIRS = [
  join(ROOT, "src/app/(marketing)"),
  join(ROOT, "src/components/landing"),
  join(ROOT, "src/components/upgraders"),
  join(ROOT, "src/components/marketing"),
];
const MARKETING_FORBIDDEN: Array<{ name: string; re: RegExp }> = [
  { name: "sous-marque/mécanisme interne", re: /\b(ADVERTIS|Jehuty|Notoria|Tarsis|NETERU)\b/ },
  { name: "pseudo-outil interne", re: /\b(?:Mestor|Artemis|Seshat|Ptah|Thot|Anubis|Imhotep)\.\w+/ },
  { name: "plomberie IntentEmission", re: /\bIntentEmission\b/ },
  { name: "réf ADR", re: /\bADR-\d{4}\b/ },
  { name: "function-calling", re: /function-calling/ },
  // NB (audit adversarial 2026-07-22) : « RTIS » n'est PAS interdit ici. Sur le site
  // AGENCE UPgraders (lead pré-signup), « ADVE/RTIS » est le nom PROPRIÉTAIRE de la
  // méthode (~20 chaînes cohérentes) — décision de design (MARKETING_FORBIDDEN l'omet
  // délibérément). ADR-0123 Lot 0 borne l'interdiction RTIS aux surfaces CLIENT du
  // PRODUIT (cockpit/intake/shared/strategy-presentation), pas au marketing agence.
];

describe("Marketing — vocabulaire lead (audit 2026-07-16)", () => {
  const files = MARKETING_SCAN_DIRS.flatMap((d) => walk(d));

  it("scanne un périmètre non vide", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("aucune sous-marque/plomberie interne dans les chaînes rendues au lead", () => {
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      const src = stripComments(readFileSync(file, "utf-8"));
      for (const { chunk, line } of renderableChunks(src)) {
        if (IDENTIFIER_CHUNK.test(chunk) || CSS_CLASS_CHUNK.test(chunk) || CODE_CHUNK.test(chunk)) continue;
        for (const { name, re } of MARKETING_FORBIDDEN) {
          const m = chunk.match(re);
          if (m) violations.push(`${rel}:${line} [${name}] → ${m[0]} dans ${chunk.slice(0, 80)}`);
        }
      }
    }
    expect(
      violations,
      `Vocabulaire interne rendu au lead (funnel marketing) :\n${violations.join("\n")}`,
    ).toEqual([]);
  });
});

describe("Cockpit — vocabulaire client (lot 11, T1)", () => {
  const files = [...SCAN_DIRS.flatMap((d) => walk(d)), ...EXTRA_FILES.filter((f) => existsSync(f))];

  it("scanne un périmètre non vide", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("limite la déclaration de responsabilité du DAM aux textes toujours rendus", () => {
    for (const [file, texts] of Object.entries(DAM_RESPONSIBILITY_TEXT)) {
      expect(files).toContain(join(ROOT, file));
      const chunks = renderableChunks(stripComments(readFileSync(join(ROOT, file), "utf-8"))).map(({ chunk }) => chunk.trim());
      for (const text of texts) expect(chunks.filter(chunk => chunk === text), `${file}: ${text}`).toHaveLength(1);
    }
    expect(Object.values(DAM_RESPONSIBILITY_TEXT).flat()).toHaveLength(3);
  });

  it("aucun vocabulaire interne dans les chaînes rendues du portail founder", () => {
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      if (OPERATOR_GATED_ALLOWLIST.includes(rel)) continue;
      const src = stripComments(readFileSync(file, "utf-8"));
      for (const { chunk, line } of renderableChunks(src)) {
        if (IDENTIFIER_CHUNK.test(chunk) || CSS_CLASS_CHUNK.test(chunk) || CODE_CHUNK.test(chunk)) continue;
        for (const { name, re } of FORBIDDEN) {
          if (name === "mythologie/mécanisme" && DAM_RESPONSIBILITY_TEXT[rel]?.includes(chunk.trim())) continue;
          const m = chunk.match(re);
          if (m) violations.push(`${rel}:${line} [${name}] → ${m[0]} dans ${chunk.slice(0, 80)}`);
        }
      }
    }
    expect(
      violations,
      `Vocabulaire interne rendu au client (KB §3) :\n${violations.join("\n")}\n` +
        "→ Traduire en vocabulaire business, ou si la surface est gardée <OperatorSurface>, " +
        "l'ajouter à OPERATOR_GATED_ALLOWLIST avec justification.",
    ).toEqual([]);
  });

  // RESIDUAL-DEBT « Accents hors funnel » (2026-07-19) — garde structurelle :
  // les mots FR fréquents rendus SANS accent (« Authenticite », « Strategie »…)
  // signent une chaîne dégradée. Liste conservatrice (mots sans homonyme
  // anglais plausible dans une chaîne rendue), frontières de mot strictes.
  const MISSING_ACCENT = /\b(Authenticite|Strategie|Completude|Communaute|Notoriete|Visibilite|Credibilite|Coherence narrative|Echoue|Reussie?s?\b|Demarree?s?\b|Terminee?s?\b)\b/;

  it("aucun mot FR fréquent rendu sans accent (sweep F5 étendu)", () => {
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      if (OPERATOR_GATED_ALLOWLIST.includes(rel)) continue;
      const src = stripComments(readFileSync(file, "utf-8"));
      for (const { chunk, line } of renderableChunks(src)) {
        if (IDENTIFIER_CHUNK.test(chunk) || CSS_CLASS_CHUNK.test(chunk) || CODE_CHUNK.test(chunk)) continue;
        const m = chunk.match(MISSING_ACCENT);
        if (m) violations.push(`${rel}:${line} → « ${m[0]} » dans ${chunk.slice(0, 80)}`);
      }
    }
    expect(
      violations,
      `Chaînes rendues sans accents (registre RESIDUAL-DEBT « Accents hors funnel ») :\n${violations.join("\n")}\n` +
        "→ Restaurer les accents (remplacement exact, jamais de regex aveugle).",
    ).toEqual([]);
  });
});
