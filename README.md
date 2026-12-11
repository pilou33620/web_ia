# web_ia — moteur d'IA universel pour jeux de stratégie

IA générique pour les jeux web de Pilou (web_conquete, web_royaumes, web_cites…) : des **dirigeants à personnalité**
(façon Civilization VI) qui suivent leur caractère mais **s'adaptent à leurs voisins**, plus un **entraîneur** qui
les affine en faisant jouer des milliers de parties entre IA, sur tous les cœurs du Mac mini.

| Brique | À quoi ça sert | Exemple |
|---|---|---|
| Utility AI | noter et choisir les actions | quoi construire ce tour-ci |
| Dirigeants + agendas | personnalité, ce qu'il aime / déteste chez ses voisins, où il aime bâtir | Le Conquérant, La Savante… |
| Adaptation aux voisins | voisin menaçant → défense ; voisin faible → opportunisme | course à la richesse, à la science |
| IA militaire (état-major) | 7 stratégies : défense, contre-attaque, escorte, assaut, siège, raid, diversion ; une à la fois ou plusieurs fronts | `creerEtatMajor({mode:'plusieurs'})` |
| GOAP | planifier une campagne | caserne → recruter → rassembler → marcher → assiéger |
| Behavior Trees | comportement des unités | repli si en danger, attaque au contact… |
| MCTS | décider en simulant l'avenir | attaquer ou se replier |
| A* hexagonal, cartes d'influence, formations | déplacements, zones de danger, marche en groupe | |
| Prévision économique | refuser ce qui ruinerait le camp dans 10 tours | pas de famine ni de faillite |
| Conditions de victoire | miser sur la voie la plus avancée | domination, économique, science, score |
| Algorithme génétique | affiner les gènes de chaque personnalité, par jeu | `profils/<jeu>.json` |

Deux versions, mêmes algorithmes : **`js/web_ai.js`** (jeux web, aucune dépendance) et **`rust/`** (jeux Rust + entraîneur).

## Une IA universelle : le cerveau + un adaptateur par jeu
Le **cerveau** (`WebAI.deciderTour`) est le même pour tous les jeux. Chaque jeu fournit un petit **adaptateur** qui décrit,
dans un vocabulaire commun, sa situation (stocks, revenus, besoins 0..1, voisins, progrès vers la victoire) et ses actions
possibles (étiquettes `economie`, `science`, `militaire`, `defense`, `expansion`, `commerce`, `bonheur`, `infrastructure`,
coût, effet par tour, valeur, urgence). Le cerveau choisit selon le dirigeant, s'adapte aux voisins, épargne pour les vœux
forts et refuse ce qui ruinerait le camp. Exemples : `demo/sim.js` (stratégie), `web_game/web_cites/js/ia_universelle.js` (city builder).

## Démo
`demo/index.html` (ou `python3 tools/construire_demo.py` → `dist/web_ai_demo.html`, un seul fichier) : un mini city-builder
hexagonal où 2 à 6 dirigeants construisent, colonisent et se battent. Le panneau de droite montre ce que pense chaque IA
(priorités, décisions refusées par la prévision économique, plan GOAP, choix MCTS, arbre de comportement).

## Entraîner sur le Mac mini
```sh
./lancer-entrainement.sh --rapide              # essai (ou double-clic sur lancer-entrainement.command)
./lancer-entrainement.sh --universel           # un profil commun : chaque IA joue sur tous les jeux
./lancer-entrainement.sh --universel --continu # pour la nuit : universel, puis chaque jeu, en boucle
```
web_ia **télécharge et met à jour lui-même les jeux** (champs `depot` et `branche` de `entrainement.json`, copie dans `jeux/`,
avec `preparer` pour une compilation éventuelle). Il faut seulement git, Rust et Node sur le Mac.
Résultats : `profils/universel.json` (le point de départ de tout nouveau jeu) et `profils/<jeu>.json` (affinés pour chaque
jeu), copiés aussi là où le jeu les lit (`profils_vers`). Suivi en direct : http://localhost:8790.

## Tests
`node js/test_web_ai.js` · `cd rust && cargo test`
