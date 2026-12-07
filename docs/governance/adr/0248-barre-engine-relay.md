# ADR-0248 — Relais du moteur de La Barre

Status: Proposed — code et tests locaux reçus le 7 décembre 2026 ; rien de déployé ni de fusionné
Date: 2026-12-07
Phase: plateformes de marque dans La Barre (après #40 de La Barre), demande d’Alexandre : générer l’étape suivante d’une mission dans l’application en ligne
Depends on: ADR-0216 (session native et source privée) ; contrat de La Barre `adoption/31-moteur-serveur` (docs/MOTEUR.md)
Supersedes: None — étend le raccord ADR-0216

## Contexte

La Barre sait lire un document de marque et, depuis la branche `adoption/31-moteur-serveur`, rédiger la plateforme d’une gamme ou d’une marque à partir du cadrage d’une mission. Son moteur est Codex (OpenAI) en ligne de commande, connecté au compte ChatGPT de l’agence. Jusqu’ici il ne tournait que sur le poste de l’agence : le serveur natif refusait ces routes à toute autre machine, et La Fusée ne les relayait pas. Alexandre a choisi, après essai des deux moteurs le 7 décembre, Codex sur le serveur de La Barre plutôt que le conseil de La Fusée : sortie structurée par schéma, cadrage entier en entrée, moteur déjà écrit dans La Barre.

## Décision

**Secret.** `BARRE_MOTEUR_TOKEN`, secret machine d’au moins 32 caractères, le même sur La Fusée et sur le serveur natif. Le serveur natif ne répond aux routes du moteur qu’à sa propre machine ou à ce Bearer. Sans lui, La Fusée dit que le moteur n’est pas relié (`ingestion/etat`) et refuse le reste (503) sans rien joindre.

**Routes relayées** par `/la-barre/[[...path]]`, après la session et l’équipe raccordée, avant les règles génériques de lecture :
- `GET ingestion/etat` : état du moteur, pour toute l’équipe.
- `POST ingestion/marque` : lance une lecture ou une rédaction ; ADMIN ou OPERATOR, origine Auth.js exacte, 30 Mo au plus. Le serveur natif rend aussitôt une tâche (202) : la lecture dure plusieurs minutes et aucune requête ne reste ouverte.
- `GET ingestion/tache/<uuid>` : le résultat de la tâche quand elle est finie.
- `GET`/`POST moteur/connexion` : connexion du moteur par code à usage unique d’OpenAI (`codex login --device-auth`) ; ADMIN seulement, puisqu’elle lie le compte ChatGPT de l’agence.

Le relais pose `Authorization: Bearer`, `X-La-Barre: 1` et le type ; il ne transmet ni cookie ni en-tête de la personne. Délai de 30 s par appel. La Barre injoignable : 503 dans ses mots, sans détail interne.

## Conséquences

- Aucun modèle, migration, Intent, rôle ni permission dans La Fusée ; aucun appel de modèle depuis La Fusée : le modèle est appelé par le serveur de La Barre, sur le compte ChatGPT de l’agence, qui en porte le coût et les quotas.
- Ce que le moteur rédige n’entre dans la base que par le poste, champ par champ choisi, en proposition à contresigner (La Barre, `VAULT.proposer`).
- La connexion du moteur vit dans le volume des dépôts du serveur natif (`/app/depots/.moteur-codex`) ; le serveur natif ne sert jamais un chemin caché, et La Fusée refuse déjà toute partie de chemin qui commence par un point.
- Ordre de mise en service : le serveur natif `adoption/31-moteur-serveur` d’abord (routes fermées sans secret), puis `BARRE_MOTEUR_TOKEN` posé sur les deux applications Coolify, puis cette version ; enfin un administrateur connecte le moteur depuis La Barre. Retirer le secret de La Fusée ferme le moteur sans rien effacer.

Tests anti-dérive : `tests/unit/portfolio/barre-moteur.test.ts` (visiteur anonyme, Bearer sans cookie, installation sans secret, tâche lancée par un rôle d’écriture de la bonne origine, refus d’un lecteur ou d’une autre origine, corps de plus de 30 Mo, tâche lue par son seul identifiant, connexion réservée aux administrateurs, La Barre injoignable).
