# Ma collection TCG

PWA perso pour suivre une collection Pokémon (FR / JP / CN), Gundam et Dragon Ball avec leur cote. Coût d'infra : 0 €.

## Architecture

- **Front** : HTML/JS vanilla dans `public/`, installable sur l'écran d'accueil, fonctionne hors-ligne.
- **Collection** : stockée dans IndexedDB sur le téléphone. Sauvegarde par export/import JSON (Réglages).
- **Prix Pokémon FR** : API TCGdex appelée directement depuis le navigateur (gratuite, sans clé, prix Cardmarket en €).
- **Prix Pokémon JP, Gundam, Dragon Ball** : un workflow GitHub Actions planifié télécharge chaque soir les prix TCGplayer depuis tcgcsv.com, les compacte en JSON dans `public/data/` et déploie le tout sur GitHub Pages. Les dollars sont convertis en euros avec le taux BCE du jour.
- **Cartes chinoises** : saisie manuelle avec prix manuel (pas de source de cote fiable), photo possible.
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
