# Classeur — ma collection TCG

PWA perso pour suivre une collection Pokémon (FR / JP / CN), Gundam, Dragon Ball et One Piece avec leur cote. Coût d'infra : 0 €.

## Ce que fait l'appli

- **Accueil** : tes trois cartes les plus chères en éventail, la valeur du classeur, la courbe sur 7 j / 30 j / 1 an (glisse le doigt pour lire une date), ce que tu as payé et ta plus-value, la répartition par jeu et les cartes qui ont le plus bougé.
- **Classeur** : pages de 9 pochettes comme un vrai classeur, ou vue liste. Filtre par jeu, tri par valeur, plus-value, set, date d'ajout. Les cartes cotées à 20 € ou plus ont un reflet holo.
- **Fiche carte** : grande carte inclinable au doigt avec reflet holo, cote, prix payé, plus-value, courbe de la carte, +1 exemplaire en un geste, lien vers Cardmarket ou TCGplayer.
- **Ajout** : bouton + central, scan photo du numéro ou recherche, puis « Ranger dans le classeur » ou « Mettre en wishlist ».
- **Comparer un échange** : tes cartes d’un côté, celles de l’autre personne en face, espèces comprises. L’appli dit qui y gagne (équitable jusqu’à 10 % d’écart), propose de quoi équilibrer, puis met le classeur à jour quand tu valides.
- **Wishlist** : prix actuel, objectif de prix, signal quand la cote passe sous ton objectif, « Je l'ai eue » pour la ranger.
- Les cotes se mettent à jour toutes seules à l'ouverture (au plus toutes les 12 h).

## Compte (facultatif)

Connexion Google via Firebase (projet `minitcg-bb0b0`, offre gratuite Spark). Sans compte, le classeur reste sur l'appareil. Avec un compte, chaque carte est un document `users/{uid}/cards/{id}` dans Firestore, synchronisé en temps réel entre appareils (la modification la plus récente gagne). Les règles de sécurité sont dans `firestore.rules` : à coller dans la console Firebase, Firestore → Règles.

## Partage et teams

- **Lien public** (Accueil → bouton partager) : lecture seule, sans compte, désactivable. Les autres ne voient que `profiles/{uid}/cards`, une copie des cartes sans prix payé ni objectif.
- **Image récap** : valeur, nombre de cartes et 3 plus belles cartes, au format Instagram.
- **Teams** (5 max par personne, 30 membres max) : invitation par lien avec code secret, classement, classeurs des membres, « qui a quoi », échanges (wishlists croisées). L'accès est contrôlé par les règles Firestore (`firestore.rules`).

## Architecture

- **Front** : HTML/JS vanilla dans `public/`, installable sur l'écran d'accueil, fonctionne hors-ligne.
- **Collection** : stockée dans IndexedDB sur le téléphone. Sauvegarde par export/import JSON (Réglages).
- **Catalogue Pokémon FR et EN** : généré chaque nuit depuis TCGdex (toutes les cartes, recherche locale par nom FR ou EN, set ou numéro). **Prix** : API TCGdex appelée directement depuis le navigateur (gratuite, sans clé, prix Cardmarket en €).
- **Prix Pokémon JP, Gundam, Dragon Ball, One Piece** : un workflow GitHub Actions planifié télécharge chaque soir les prix TCGplayer depuis tcgcsv.com, les compacte en JSON dans `public/data/` et déploie le tout sur GitHub Pages. Les dollars sont convertis en euros avec le taux BCE du jour.
- **Cartes chinoises** : saisie manuelle avec prix manuel (pas de source de cote fiable), photo possible.
- **Ouverture** : le mode « Ouvrir un booster » garde la caméra allumée et compare chaque carte posée aux empreintes d'images de l'extension choisie, dans le téléphone. Le numéro n'est lu que si l'image ne suffit pas. Rien n'entre dans le classeur avant le bilan.
- **Scan** : la photo est lue dans le téléphone par Tesseract.js (OCR, chargé depuis jsDelivr la 1re fois puis en cache). L'appli lit le numéro imprimé (`025/165`, `GD01-001`, `FB01-139`, `BT12-136`) et propose les cartes correspondantes ; tu confirmes la bonne. Rien n'est envoyé à un serveur.

## Mise en route

1. Crée un dépôt **public** sur GitHub (Pages gratuit exige un dépôt public) et pousse ce dossier sur `main`.
2. Settings → Pages → Source : **GitHub Actions**.
3. Actions → « Prix + déploiement » → *Run workflow* (le premier passage prend quelques minutes).
4. Ouvre `https://<user>.github.io/<repo>/` sur le téléphone → Partager → « Sur l'écran d'accueil ».

Seuls le code et les prix publics sont dans le dépôt ; ta collection reste sur l'appareil.

## Tester en local

```bash
node scripts/build-prices.mjs   # génère public/data/
npx serve public                # ou python3 -m http.server -d public
```

## Bon à savoir

- GitHub désactive les workflows planifiés d'un dépôt public sans activité depuis 60 jours : un commit ou un lancement manuel les réactive.
- Sur iPhone, installe bien l'appli sur l'écran d'accueil : Safari peut purger le stockage des sites non installés.
- Les prix TCGplayer sont des prix du marché US ; pour Gundam / Dragon Ball, c'est la seule source gratuite exploitable.
- Pour ajouter un jeu (One Piece, Digimon…), ajoute une entrée dans `GAMES` (script) et dans `SOURCES` (`public/app.js`) avec la même clé.

## Pistes v2

- Prix Cardmarket pour tous les jeux via les fichiers « price guide » publics de Cardmarket (un JSON par jeu, publié chaque jour).
- Synchro multi-appareils (Supabase ou Cloudflare D1, offres gratuites).
- Reconnaissance par l'image (et pas seulement le numéro) pour les cartes chinoises ou mal cadrées.
