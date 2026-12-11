# ChordXR

**print QRCodes, load a song, aim your guitar**

Prototype WebXR (réalité mixte, Meta Quest 3 / 3S, navigateur du Quest) pour apprendre la guitare : deux QR codes collés sur la guitare servent d'ancres, le manche virtuel se cale tout seul sur la vraie guitare et la tablature défile dessus.

En ligne : https://chordxr.replics.fr

## Ce que fait le prototype

- **Ancrage automatique par QR codes.** Le navigateur du Quest donne accès aux caméras passthrough par `getUserMedia` (pas par le module WebXR `camera-access`, qu'il n'implémente pas). Un Web Worker lit les QR avec zxing-cpp (WebAssembly). La pose 3D de chaque QR est calculée à partir de ses 4 coins (homographie, puis Gauss-Newton), avec le modèle d'usine de la caméra du Quest, et ramenée dans le monde WebXR avec la pose de la tête au moment de la prise de vue.
- **Deux ancres** : `CXR:N..` (manche) et `CXR:B..` (corps), la taille imprimée du code en mm étant écrite dedans (décimales permises : `CXR:N26.28`). À chaque nouvelle détection, l'ancre se recale par un *lerp* adaptatif : lent pour les petits écarts (anti-tremblement), rapide quand la guitare bouge vraiment. Quand un seul QR est visible, l'autre suit grâce au lien rigide appris entre les deux.
- **Mécanique de jeu** (inspirée des applis de guitare en MR) : un rail noir monte de chaque frette, les notes colorées par corde descendent le rail de la case à jouer et touchent le manche au moment de jouer, avec une traînée pour les notes tenues. Une barre longue indique une corde à vide, une barre grise un coup étouffé. On voit aussi les numéros de case, la légende des couleurs au sillet, des cercles et étincelles à l'impact, et les **doigtés** : pastilles numérotées sur le manche, plus une carte d'accord (diagramme) à côté de la main avec l'accord suivant en aperçu.
- **Lecteur** : vitesse 50 à 150 %, boucle, décompte de 4 temps, métronome, guide audio synthétisé (cordes pincées Karplus-Strong, saturation sur les parties « saturé »). Aucun enregistrement musical.
- **Morceau par défaut** : Nirvana, *Smells Like Teen Spirit*, riff principal simplifié en accords de puissance (F5, Bb5, Ab5, Db5), sans paroles. Format `chordxr-song/1` en JSON lisible, prêt pour un futur chargeur de tablatures.
- **Menu XR** à la manette ou en pinçant les doigts : lecture, vitesse, options, « Placer devant moi » (guitare virtuelle pour tester sans QR), étalonnage, réglages fins (retard caméra, focale, inclinaison, sillet, hauteur des cordes, diapason, lissage), vignette caméra avec les QR détectés.
- Bouton **Entrer en WebXR** sur la page d'accueil, qui redevient « Relancer l'expérience » en fin de session. Sur un ordinateur ou un téléphone, la page affiche un QR code de son adresse à ouvrir dans le casque.
- **Stickers** sur https://chordxr.replics.fr/stickers/ : étiquettes pour imprimante thermique Niimbot. Sur une 50 × 30 mm en 203 dpi, le QR fait 26,28 mm (modules de 10 points), le maximum pour un carré, avec environ 58 cm de portée mesurée.

## La découverte importante : l'angle de vue

Les mesures (page `test.html`, QR rendus en 3D avec le modèle de caméra du Quest) montrent que zxing lit les codes de façon fiable **jusqu'à ~55° d'angle de vue**, puis la détection s'effondre. Or, en position de jeu, on regarde le manche « en enfilade » : un sticker collé à plat sur la tête ou sur la table est vu à 75-98° depuis les yeux, presque par la tranche. D'où deux façons de poser les QR :

| Mode | Placement | Réglage |
|---|---|---|
| **Tranche (par défaut)** | Les deux QR sur la **tranche côté Mi grave** (manche et corps), tournés vers les yeux : vus presque tout le temps | Une seule fois : dès que les deux QR sont vus, l'étalonnage se lance, on touche avec la manette le sillet, le chevalet et le Mi grave à la case 12. C'est mémorisé, ensuite tout est automatique |
| À plat | Les deux QR à plat, centrés sur l'axe des cordes : tête près du sillet, table après le chevalet | Aucun (distance QR → sillet : 35 mm par défaut). Marche quand la guitare est inclinée vers soi |

## Mesures (simulation dans le navigateur, sans casque)

- Pose d'un QR seul : erreur moyenne de position 1,9 mm et d'orientation 1,4°, 11 ms de décodage sur PC (autotest `test.html`, 33/40 détectés, les ratés étant les petits codes lointains ou très inclinés).
- **Recadrage ×2** autour de la position prévue du QR manche (une image sur deux) : à 90 cm, le QR de 40 mm passe de 1/12 à 12/12 détections ; celui de 50 mm reste lu jusqu'à 110 cm.
- Suivi complet (`test-track.html`, tête + caméra gauche + guitare qui bouge) : guitare immobile, erreur de 2 à 3 mm à la case 12 ; guitare en mouvement, 5,5 mm en moyenne en mode drapeaux étalonné. Stickers à plat en position de jeu : 0 détection (angle 98°).
- La session WebXR a aussi été lancée dans l'émulateur IWER de Meta (`?emulate`).

**Pas encore validé sur un vrai Quest** : latence réelle de la caméra, intrinsèques exactes de chaque casque (les réglages fins sont là pour ça), performance du décodage sur le processeur du casque.

## Organisation

```
site/
  index.html          accueil, bouton Entrer en WebXR, aperçu 3D sur PC
  stickers/index.html étiquettes Niimbot (50 × 30 mm…) : PNG au format exact, QR maximal, relu par zxing
  stickers/a4.html    planche A4 de QR (à plat, drapeaux, grand format)
  test.html           autotest détection + pose, portée, angle, webcam
  test-track.html     simulation complète du suivi
  js/main.js          orchestration : session XR, boucle, menus
  js/camera.js        caméra passthrough (getUserMedia), pompe d'images, historique de pose de tête
  js/qr-worker.js     détection zxing (image entière ou recadrage agrandi)
  js/pose.js          pose d'un carré : homographie + Gauss-Newton + 2e solution d'ambiguïté
  js/tracker.js       ancres, lerp adaptatif, lien rigide, repère guitare, étalonnage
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
- Si la portée des QR ne suffit pas sur le vrai casque : marqueurs ArUco/AprilTag (moins de cases, plus grosses), ou les deux caméras en stéréo.
