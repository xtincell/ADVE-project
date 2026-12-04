# ADR-0216 — La Barre native dans la session existante

Status: Accepted — code candidat, réception du déploiement distincte
Date: 2026-10-16
Phase: Shinkiro C3/C4/C7
Depends on: ADR-0166, mécanismes auth et operator-isolation existants

## Contexte

Le 16 octobre, le routeur HTTPS de La Barre ne porte que gzip et le serveur natif ne fournit pas d’authentification. GET et PUT conditionnel du corpus réel ont répondu 200 sans en-tête applicatif de compte depuis le VPS. L’exposition depuis un réseau Internet arbitraire n’a pas été mesurée. Le lecteur Fusée applique déjà une liste d’équipes autorisées, mais les liens natifs ouvrent une autre origine.

## Décision

Étendre brand-node et les routes de l’application existante : `/la-barre/[[...path]]` reçoit la session Auth.js, relit l’affectation actuelle par `getOperatorContext`, puis applique la même liste PORTFOLIO_BARRE_OPERATOR_IDS. ADMIN conserve son autorité administrative ; aucune nouvelle entreprise ou permission n’est créée. L’écriture exige ADMIN ou OPERATOR ; un droit de lecture d’équipe n’est pas un droit d’édition. Le corpus de cette installation reste une unité d’accès d’équipe, sans délégation par campagne prétendue.

Les formulaires, données, conflits, révisions et journaux restent dans La Barre. Ce transport relaie les octets et les conditions HTTP ; il ne crée ni objet métier, ni gestionnaire, ni Intent d’écriture dans une autre autorité. Seuls les chemins natifs autorisés sont relayés ; cookies et Authorization ne partent jamais au backend. Les écritures exigent l’origine courante. Aucun cache privé persistant, retry ou contournement de révision.

L’adresse amont est une configuration d’installation `PORTFOLIO_BARRE_UPSTREAM`, privée sur le réseau Docker existant ; elle ne provient jamais d’un lien ou paramètre utilisateur. Sans configuration, refus explicite. Le portefeuille lit la même source privée et les liens/fichiers pointent vers le montage authentifié. L’ancien domaine ne redirige qu’après réception de ce montage ; son routage et l’alias réseau sont conservés par la configuration Coolify/Traefik, sans nouveau service.

Sous-système : Ground / Console-Admin, INFRASTRUCTURE. Justification : les campagnes qui alimentent la production de marque doivent être accessibles à leurs exécutants et protégées des lecteurs étrangers ; le Mission Tier ne peut exploiter un corpus ouvert. Aucun appel de modèle, nouvelle identité, migration ou changement des sept Neteru.

## Conséquences

Tests comportementaux : refus anonyme et autre entreprise, révocation relue, conservation des octets/ETag/conflit, origine étrangère, absence de propagation de secrets, chemins locaux refusés, plage vidéo et noms Unicode. Réception HTTP et native réelle exigée avant livraison ; tests seuls ne prouvent pas le déploiement, la continuité ou l’isolation de toute la flotte. Le périmètre fin par campagne et les droits des autres IP restent ouverts.

## Amendement du 2026-11-26 — un refus lisible par une personne

L’audit d’adoption de La Barre (constats historique-processus-9, friction-parcours-3, fond-metier-1) relève qu’un lien direct sans session aboutissait à un 401 en texte brut, sans lien ni contact. La décision ci-dessus ne change pas : mêmes contrôles, même ordre, aucune permission, aucun compte ni modèle créé. Seule la forme du refus suit le lecteur.

- Navigation sans session : Fetch Metadata `navigate`, ou, sans Fetch Metadata (navigateurs intégrés), un GET qui nomme le HTML avec une qualité non nulle. Redirection vers la connexion existante ; l’adresse nue du montage revient à `/la-barre/index.html`.
- Lecteur qui accepte le HTML sans être redirigé (script qui déclare un autre mode, autre méthode) : page 401 autonome, sans script ni formulaire, « Se connecter avec La Fusée » et à qui demander l’accès.
- Session dont l’équipe n’est pas raccordée : page 403 qui nomme le compte connecté et la personne à contacter, sans relayer la source.
- Données (`Accept: */*`, JSON, sans Accept) : refus en texte inchangé, que le poste natif lit et que les reçus de livraison attendent (401).
- La personne à contacter est une configuration d’installation, `PORTFOLIO_BARRE_CONTACT`, jamais un compte lu en base, puisque la page est lisible sans session. À défaut, le contact public de La Fusée déjà donné par la page de mot de passe ; un réglage non vide mais invalide est signalé une fois dans le journal du serveur, sans sa valeur.

## Amendement du 2026-12-01 — les originaux de La Barre

Le chantier S5a de l’audit d’adoption de La Barre (constats friction-parcours-1, fond-metier-6, benchmark-adoption-8 et friction-parcours-7) fait monter les vrais fichiers du poste. Le serveur natif reçoit en flux des originaux jusqu’à 200 Mo sur son propre serveur, GIF et films QuickTime compris ; à travers La Fusée, la taille d’un envoi reste bornée par l’infrastructure (ci-dessous). La décision ci-dessus ne change pas : mêmes contrôles, même ordre, aucune permission, aucun compte ni modèle créé. Comme dans La Barre, 1 Mo vaut ici 1 048 576 octets.

- Écriture : `gif`, `mov` et `m4v` s’ajoutent sous `assets/review/`, comme sur le serveur natif. Les deux listes blanches s’élargissent ensemble (contrainte C-6 du plan).
- Délai : pour un fichier de `assets/review/originaux/` ou de `assets/review/preuves/` (le serveur natif accepte une preuve jusqu’à 24 Mo), une heure par la route de l’équipe : c’est le délai de réception du serveur natif. Il vaut pleinement pour la lecture ; à l’envoi, l’infrastructure coupe avant (limites établies, ci-dessous). Une base (`depots/*.json`, jusqu’à 24 Mo) a dix minutes par la route de l’équipe, à la lecture comme à l’enregistrement : le poste la lit d’un bloc par `fetch`, qui ne reprend pas un corps coupé comme le fait un lecteur vidéo (environ 70 Mo à 1 Mbit/s, contre 7 Mo en une minute). Une minute partout ailleurs.
- Lien partagé : dix minutes pour un original ou une preuve, pas une heure. Cette route n’a pas de session : un simple lien ne doit pas tenir une connexion vers le serveur natif aussi longtemps que l’équipe connectée. Elle ne fait que lire, et un lecteur vidéo lit par plages : une coupure lui fait redemander la suite, sans tout reprendre.
- Échéance portée par le corps. Constat, sans cause établie : dans la recette Chrome du 2 décembre, un film relayé avec un délai de 4 s a continué d’arriver pendant 13,1 s ; une sonde avec ramassage forcé n’a vu aucun relais coupé sur six, quand trois sondes de même forme, faites ensuite, coupaient à chaque fois. Le correctif n’en dépend pas : le signal borne l’attente des en-têtes ; le corps relayé porte sa propre échéance et annule la lecture du serveur natif à l’heure dite.
- L’en-tête `X-La-Barre-Taille` est relayé, pour que le serveur natif refuse un corps abîmé en route. Les cookies ne le sont toujours pas.
- Corps entier : `/la-barre/assets/review/` et `/la-barre/depots/` sortent du matcher du proxy de Next (`src/proxy.ts`). Next copie le corps de toute requête que ce proxy traite et coupe la copie à `proxyClientMaxBodySize` (16 Mo) : la route relayait un corps tronqué, que le serveur natif refusait (taille différente pour un original, JSON illisible pour une base). Pour ces adresses, le proxy ne faisait que la redirection vers le domaine canonique ; la route garde la session, le rôle d’équipe et la même origine. La limite n’est pas relevée : la copie est tenue en mémoire, jusqu’à la taille du corps.
- Document partagé : sous un film que le navigateur ne lit pas (un `.mov` ProRes hors de Safari, toutes les sources en échec), une phrase le dit et propose de demander un `.mp4` à l’agence ; sous une lecture coupée (erreur réseau ou de décodage), une autre phrase propose de réessayer depuis le même lien. Un film en échec avant le script est rattrapé. À l’impression, la phrase est masquée comme le film. C’est le seul script de la page, sous son nonce ; la politique de contenu ne change pas.
- Limites établies, hors du relais. Le serveur standalone de Next (`node server.js`, comme `next start`) ne règle pas `requestTimeout` : Node coupe toute requête dont le corps arrive encore après 300 s, et ce délai ne se règle ni par `next.config` ni par une variable d’environnement. Chrome renvoie alors une fois le corps entier sans rien dire : le poste n’apprend l’échec qu’après environ 2 × 300 s (constaté en local, sans Traefik : 40 Mo à 1 Mbit/s, message générique au bout d’environ 10 min 30). Un envoi tient donc en 300 s : environ 36 Mo à 1 Mbit/s en montée, 179 Mo à 5 Mbit/s. Le proxy d’entrée lit la requête en 60 s par défaut sous Traefik v3 (environ 7 Mo à 1 Mbit/s), tant que l’entrypoint de Coolify n’est pas relevé. 200 Mo ne sont donc pas promis à travers La Fusée. Relever le `readTimeout` de Traefik demande l’accord d’Alexandre ; le plafond se constate ensuite avec un débit montant mesuré. Pour dépasser 300 s, trois voies restent à choisir par Alexandre : un serveur personnalisé, un module préchargé au démarrage qui règle `requestTimeout` pour tout le serveur, ou un envoi par morceaux côté La Barre.
