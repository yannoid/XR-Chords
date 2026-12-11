# ChordXR

**print QRCodes, load a song, aim your guitar**

Prototype WebXR (réalité mixte, Meta Quest 3 / 3S, navigateur du Quest) pour apprendre la guitare : un seul sticker collé sur la guitare sert d'ancre, le manche virtuel se cale tout seul sur la vraie guitare et la tablature défile dessus.

En ligne : https://chordxr.replics.fr

## Ce que fait le prototype

- **Un seul sticker, aucun réglage.** L'étiquette « CORPS » se colle à plat sur la table, côté Mi grave, juste à côté de la fin de la touche (centre au niveau de la case 20). Dans le casque, on vise le code, c'est tout. Le manche virtuel se déduit de la pose du code et de la géométrie de la guitare (préréglage Les Paul : 628 mm, manche incliné de 4°, cordes à 14 mm au-dessus de la table ; ou Strat/Tele). Les valeurs viennent d'une photo de la guitare réelle.
- **De plus en plus précis.** Tant que la guitare ne bouge pas, chaque détection est moyennée avec un poids 1/(n+1). Quand elle bouge vraiment, l'historique est oublié et le suivi repart vite. Une mesure isolée aberrante est ignorée, sauf si les suivantes la confirment.
- **Sens de collage deviné.** Les cordes sont du côté opposé aux yeux et la tête de la guitare du côté de la main qui tient le manche. L'étiquette peut donc être collée dans n'importe lequel de ses 4 sens. Guitare de droitier : la corde rouge (Mi grave) est côté joueur.
- **Ambiguïté levée par la physique.** Un petit code plat vu de loin admet deux inclinaisons symétriques. Une table de guitare vue d'en haut ne regarde jamais le sol : on garde la solution dont la normale pointe vers le haut.
- **Micro QR.** Sur une étiquette Niimbot 50 × 30, un Micro QR M1 (11 × 11 modules de 2,25 mm, contenu `02477` = 24,77 mm) remplace le QR classique (21 × 21 modules de 1,25 mm). Mesuré : lu à tous les essais jusqu'à 55 cm même vu à 65°, alors que le QR classique ne passe plus au-delà de 45°. Les anciennes étiquettes `CXR:B…` restent reconnues.
- **Caméra.** Le navigateur du Quest donne les caméras passthrough par `getUserMedia`. zxing-cpp (WebAssembly) lit le code dans un Web Worker : image entière en alternance avec des recadrages agrandis ×2, qui balaient l'image pendant la recherche puis suivent le code une fois trouvé.
- **Mécanique de jeu** : un rail monte de chaque frette ; les notes, colorées par corde, y descendent et touchent le manche au moment de jouer, avec une traînée pour les notes tenues. Les cordes à vide d'un accord tombent sur la légende de couleur au sillet. Pastilles numérotées pour le doigté et carte d'accord à côté de la main, accord suivant en aperçu. Vitesse de 50 à 150 %, boucle, décompte, métronome, guide audio synthétisé et accordé au dixième de cent près.
- **Morceaux** : *Knockin' on Heaven's Door* (accords ouverts G D Am C, accordage standard, par défaut) et le riff de *Smells Like Teen Spirit*. Pas de paroles, pas d'enregistrement.
- **Accordeur** : micro, détection YIN (précise à 0,2 cent sur des sons connus), corde la plus proche de l'accordage standard, aiguille et consigne « serre / desserre ». Sur la page et dans le casque, où la corde s'allume sur le manche.
- **Menu XR minimal** : statut du code, morceau, lecture, vitesse, boucle, accordeur, guide audio, métronome, étincelles, guitare de test.
- Sur PC, la page affiche un QR de son adresse à ouvrir dans le casque. Déploiement automatique à chaque push sur `main` (webhook GitHub vers Coolify).

## Mesures (simulation dans le navigateur, sans casque)

`test-track.html` rend la guitare et l'étiquette vues par la caméra gauche du Quest, avec le code de l'appli (worker, recadrages, tracker). Avec le sticker à ~60 cm vu à 58° :
- guitare immobile : erreur de 1,7 à 3,9 mm sur le Mi grave à la case 12, quel que soit le sens de collage ;
- guitare en mouvement : 7,6 mm en moyenne ;
- corde rouge du côté du joueur dans 100 % des cas.

**Pas encore validé sur un vrai Quest** : latence réelle de la caméra, intrinsèques exactes du casque, décodage sur le processeur du casque, inclinaison réelle du manche de ta guitare. Si le manche virtuel tombe à côté du vrai, la rubrique « Géométrie » de la page d'accueil permet de corriger les mesures.

## Organisation

```
site/
  index.html          accueil, bouton Entrer en WebXR, aperçu 3D sur PC
  stickers/index.html étiquette Niimbot 50 × 30 (Micro QR M1) : PNG au format exact, relu par zxing
  stickers/a4.html    planche A4 (QR corps 60 et 80 mm)
  test.html           autotest détection + pose, portée, angle, Micro QR, webcam
  test-track.html     simulation complète du suivi (4 sens de collage, mouvement)
  js/main.js          orchestration : session XR, boucle, menus
  js/camera.js        caméra passthrough (getUserMedia), pompe d'images, historique de pose de tête
  js/qr-worker.js     détection zxing (image entière ou recadrage agrandi)
  js/pose.js          pose d'un carré : homographie + Gauss-Newton + 2e solution d'ambiguïté
  js/tracker.js       un seul sticker : filtre qui s'affine, sens de collage, repère guitare
  js/roi.js           où chercher dans l'image (image entière / recadrages ×2)
  js/tuner.js         accordeur (YIN)
  js/guitar-rig.js    rendu three.js : manche, rails, notes, doigtés, effets
  js/song.js          format chordxr-song/1, compilateur, horloge de lecture
  js/audio.js         guide audio synthétisé
  js/xr-ui.js         menu flottant en XR
  songs/              morceaux (JSON)
  stickers/           QR en SVG (version 1, correction H)
  vendor/zxing/       lecteur zxing-wasm 3.1.9 (MIT)
  vendor/qrcode-generator/  générateur de QR (MIT)
Dockerfile, nginx.conf   déploiement (Coolify)
```

Pile : three.js r187 (modules ES et import map), WebGLRenderer + WebXR `immersive-ar`, zxing-wasm 3.1.9. Pas d'étape de build.

## Lancer en local

N'importe quel serveur statique sur `site/`. La caméra et le WebXR demandent HTTPS ou `localhost`.

```
npx serve site
```

Pour tester la session XR sur PC : `http://localhost:3000/?emulate`.

## Pistes suivantes

- Chargeur de tablatures (Guitar Pro / AlphaTex via alphaTab, MusicXML) et playlists libres.
- Suivi des doigts par hand-tracking pour valider les notes jouées, et affiner l'ancrage.
- Affiner automatiquement l'inclinaison du manche et la position du sticker à partir des frettes vues par la caméra ou des doigts suivis par le casque.
- Si la portée ne suffit pas sur le vrai casque : marqueurs ArUco/AprilTag 4×4 (cases encore plus grosses), ou les deux caméras en stéréo.
