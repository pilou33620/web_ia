# Protocole « ia-match » — brancher un jeu sur l'entraîneur

L'entraîneur (`rust/` → `entrainer`) ne connaît aucun jeu : il lance une **partie sans affichage** par processus,
lui écrit une demande JSON sur l'entrée standard et lit le résultat JSON sur la sortie standard (dernière ligne qui commence par `{`).
N'importe quel langage convient (Rust, Node, Python…).

## Demande (entrée)
```json
{ "graine": 123456, "tours_max": 150,
  "victoires": ["domination", "economique", "science", "score"],
  "camps": [ { "personnalite": "conquerant", "genes": { "agressivite": 0.9, "expansion": 0.6, "economie": 0.4,
                                                       "science": 0.2, "prudence": 0.25, "commerce": 0.2 } },
             { "personnalite": "savant", "genes": { "...": 0.5 } } ] }
```
- Le camp 0 est celui qu'on évalue ; les autres jouent avec les meilleurs profils connus.
- Le jeu traduit les gènes (0..1) en réglages de son IA (ex. web_conquete : `agressivite` → envie de guerre du caractère).

## Résultat (sortie)
```json
{ "tours": 97, "vainqueur": 2, "victoire": "économique",
  "camps": [ { "personnalite": "conquerant", "score": 431, "vivant": true, "famines": 0, "faillites": 0 }, "..." ] }
```
`score` : un chiffre comparable entre camps (population, villes, richesse…). `famines`/`faillites` facultatifs.

## Note d'équilibre (ce que l'entraîneur optimise)
Parties serrées (faible écart des scores), camp ni écrasé ni écrasant, durée dans `duree_cible`, pas de difficultés
auto-infligées. Les gènes restent à ±`ecart_caractere` (0,25) de la personnalité de base : chacun garde son caractère.

## Sortie
`profils/<jeu>.json` → `{ "profils": { "conquerant": { gènes… }, … } }`, réécrit à chaque génération.
Le jeu le lit au lancement (`Dirigeant::appliquer_profil` en Rust, `Object.assign(dirigeant.genes, profil)` en JS).
