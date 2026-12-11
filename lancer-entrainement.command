#!/bin/sh
# Entraînement des IA sur ce Mac (ou tout PC avec Rust) : compile si besoin, lance l'entraîneur, ouvre le suivi.
#   ./lancer-entrainement.sh              selon entrainement.json
#   ./lancer-entrainement.sh --rapide     un essai de quelques minutes
#   ./lancer-entrainement.sh --continu    affinage sans fin (à laisser tourner la nuit)
cd "$(dirname "$0")" || exit 1
command -v cargo >/dev/null || { echo "[X] Rust manque : installer depuis https://rustup.rs puis relancer."; exit 1; }
command -v node >/dev/null || echo "(Node.js manque : les jeux en JS — demo, web_cites — ne pourront pas jouer)"
(cd rust && cargo build --release -q) || exit 1
if [ "$(uname -s)" = Darwin ]; then (sleep 2; open http://localhost:8790) & fi
exec rust/target/release/entrainer "$@"
