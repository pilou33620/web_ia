//! web_ai — moteur d'IA générique pour jeux de stratégie sur hexagones (même conception que js/web_ai.js).
//!
//! À brancher dans les jeux Rust (web_conquete, web_royaumes…) comme dépendance :
//! `web_ai = { git = "https://github.com/pilou33620/web_ai", subdirectory = "rust" }` (ou un chemin local).
//!
//! Briques : hasard reproductible, hexagones + A*, cartes d'influence, Utility AI, dirigeants (personnalités +
//! agendas façon Civ 6) et adaptation aux voisins, GOAP, Behavior Trees, MCTS, formations, prévision économique,
//! conditions de victoire, algorithme génétique, et l'entraînement (protocole « ia-match », voir PROTOCOLE.md).

pub mod algos;
pub mod dirigeants;
pub mod entrainement;
pub mod hex;

pub use algos::*;
pub use dirigeants::*;

/// Hasard reproductible (xorshift32, identique à la version JS à graine égale).
#[derive(Clone, Debug)]
pub struct Hasard(u32);
impl Hasard {
    pub fn new(graine: u64) -> Self {
        let s = (graine as u32) ^ ((graine >> 32) as u32);
        Hasard(if s == 0 { 0x9e37_79b9 } else { s })
    }
    pub fn suivant(&mut self) -> f64 {
        let mut s = self.0;
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        self.0 = s;
        s as f64 / 4_294_967_296.0
    }
    pub fn entier(&mut self, n: usize) -> usize {
        ((self.suivant() * n as f64) as usize).min(n.saturating_sub(1))
    }
}

pub fn borne(x: f64) -> f64 {
    x.clamp(0.0, 1.0)
}
