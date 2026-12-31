# Classeur (minitcg)

PWA de suivi de collection TCG (Pokémon FR/EN/JP/CN, One Piece, Gundam, Dragon Ball), en français. En ligne : https://mhfayssal.github.io/minitcg/. Fonctions et architecture : voir `README.md`.

## Contraintes
- Infra gratuite uniquement : GitHub Pages, GitHub Actions, Firebase offre Spark. Ne jamais passer Firebase en payant.
- Aucun secret dans le dépôt (il est public). La config web Firebase est publique par nature.
- Nouvel écran ou refonte visuelle : montrer une maquette avant de coder. Correctifs : directement.
- Ne pas aspirer les sites marchands.

## Façon de travailler
- Une branche par sujet, PR vers `main` (jamais vers une autre branche). Fayssal merge ; le déploiement prend environ 5 min.
- Toute modif dans `public/` : incrémenter `VERSION` dans `public/sw.js`, et ajouter tout nouveau fichier à `SHELL`.
- Tests : `npm i --no-save playwright && npx playwright install chromium && node --test tests/*.test.mjs` (`SHOTS=dossier` pour les captures). Ils vérifient débordements à 360 px, geste retour, calendrier, mise à jour et hors-ligne.
- tcgcsv.com et les données en ligne ne sont pas toujours joignables depuis la session : lire le journal du dernier run « Prix + déploiement ».

## Repères
- `public/app.js` : toute l'interface. `showView(v)` change d'écran ; `track()` tient l'historique (geste retour). Un sous-écran s'ajoute dans `navHere()` et `navApply()`.
- `public/alerts.js` : règles d'alertes, partagées avec `sw.js` (notifications quotidiennes, Android installé seulement).
- `public/importer.js` (CSV, listes), `scan.js` et `phash.js` (scan), `sync.js` et `social.js` (Firebase), `dex.js` (Pokédex).
- `public/radar.js` : « En magasin » (carte des signalements), 48 h de vie. Team : `teams/{id}/spots`. Public : `zones/{case}/reports`, un document par magasin et par personne (auteur = empreinte de l'uid), regroupés par `gatherReports` ; compteur `quotas/{uid}`, 40 par jour. Carte Leaflet (`public/vendor/`), tuiles et magasins OpenStreetMap, adresses data.geopf.fr. Toute modif de `firestore.rules` doit être collée à la main dans la console Firebase.
- `public/opening.js` : mode « Ouverture » (booster carte par carte) ; `PackReader` décide quand une carte est reconnue, `PackScanner` (`scan.js`) tient la caméra. L'extension est choisie avant, la comparaison se limite à ses cartes. Brouillon dans IndexedDB (`opening`).
- `public/trade.js` : « Comparer un échange » (brouillon dans IndexedDB, `trade`). Pour ajouter une carte, il ouvre l’écran « Ajouter » avec `setPick('give'|'get')` : tant que `pickSide` est rempli, `addFromResult` et `openForm` envoient la carte à l’échange. Validé : les cartes données passent en vente « Échange ».
- `public/rarity.js` : rareté Pokémon (symboles FR/EN, lettres JP/CN) ; les libellés de `RATE_LABEL` doivent rester ceux de `scripts/rentabilite.mjs` (un test le vérifie). Dans le doute, pas de symbole.
- `public/images.js` : remplace les vignettes par une taille adaptée à l'écran, pour toute image de l'appli (écoute `load`). Une nouvelle source d'images s'ajoute dans `HOSTS`.
- `public/flatten.js` : remet à plat une carte photographiée de travers (coins, perspective) avant lecture ; utilisé par `scanCard` si l'écart dépasse 3 %.
- `public/phash.js` : le calcul doit rester identique au bit près (empreintes du catalogue en cache) ; sinon changer `V` dans `scripts/hashes.mjs`.
- `scripts/build-prices.mjs` : chaque nuit, écrit `public/data/*.json` (non versionné). `covers.mjs`, `rentabilite.mjs`, `sorties.mjs` en dépendent.
- `scripts/sorties-fr.json` : dates françaises officielles Pokémon, **tenues à la main** (aucune source gratuite). À compléter à chaque annonce ; `note` = événement qui n'est pas la sortie.
- `scripts/coffrets.json` : contenu des coffrets de « Ça vaut le coup ? », **tenu à la main** (boosters par extension, numéros MEP). Le journal du build affiche les promos et produits scellés retrouvés.
- `scripts/cs-sets.json` : chinois simplifié, **tenu à la main** (source : pages « (ATCG) » de Bulbapedia). `from` = extensions japonaises d'où viennent les cartes, les principales d'abord (la reconnaissance s'y limite, `public/cs.js`) ; `name`/`total`/`date` si TCGdex n'a pas l'extension ; `jp` = extension japonaise aux mêmes numéros. Le journal du build affiche les codes introuvables.
- Énergies de base : pas de numéro, un code (`FIG`, `MET`…) devant l'illustrateur ; `energyIn` dans `public/cs.js`, tolérant aux erreurs de lecture.
- Ligne de catalogue : `[id, nom, set, numéro, rareté, prix, alias, image, abrégé, tendance]`.

## Pistes ouvertes
- Publication Play Store.
