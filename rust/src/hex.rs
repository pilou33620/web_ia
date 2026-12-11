//! Hexagones en coordonnées axiales (q, r), A*, cartes d'influence et formations.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

pub type Hex = (i32, i32);
pub const DIRS: [Hex; 6] = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)];

pub fn voisins((q, r): Hex) -> [Hex; 6] {
    DIRS.map(|(dq, dr)| (q + dq, r + dr))
}
pub fn distance(a: Hex, b: Hex) -> i32 {
    ((a.0 - b.0).abs() + (a.1 - b.1).abs() + (a.0 + a.1 - b.0 - b.1).abs()) / 2
}
/// Les cases à distance exacte `rayon`.
pub fn anneau(c: Hex, rayon: i32) -> Vec<Hex> {
    if rayon == 0 {
        return vec![c];
    }
    let mut res = Vec::new();
    let (mut q, mut r) = (c.0 + DIRS[4].0 * rayon, c.1 + DIRS[4].1 * rayon);
    for d in DIRS {
        for _ in 0..rayon {
            res.push((q, r));
            q += d.0;
            r += d.1;
        }
    }
    res
}
pub fn zone(c: Hex, rayon: i32) -> Vec<Hex> {
    (0..=rayon).flat_map(|k| anneau(c, k)).collect()
}

#[derive(PartialEq)]
struct Noeud(f64, Hex);
impl Eq for Noeud {}
impl PartialOrd for Noeud {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Noeud {
    fn cmp(&self, o: &Self) -> Ordering {
        o.0.partial_cmp(&self.0).unwrap_or(Ordering::Equal) // tas minimum
    }
}

/// A* : `cout(de, vers)` > 0, ou `f64::INFINITY` si infranchissable. Renvoie le chemin départ → but compris.
pub fn a_etoile(depart: Hex, but: Hex, mut cout: impl FnMut(Hex, Hex) -> f64, max_noeuds: usize) -> Option<Vec<Hex>> {
    let mut ouvert = BinaryHeap::new();
    let mut g: HashMap<Hex, f64> = HashMap::new();
    let mut parent: HashMap<Hex, Hex> = HashMap::new();
    g.insert(depart, 0.0);
    ouvert.push(Noeud(0.0, depart));
    let mut n = 0;
    while let Some(Noeud(_, c)) = ouvert.pop() {
        n += 1;
        if n > max_noeuds {
            break;
        }
        if c == but {
            let mut ch = vec![c];
            let mut k = c;
            while let Some(&p) = parent.get(&k) {
                ch.push(p);
                k = p;
            }
            ch.reverse();
            return Some(ch);
        }
        let gc = g[&c];
        for v in voisins(c) {
            let cv = cout(c, v);
            if !cv.is_finite() {
                continue;
            }
            let ng = gc + cv;
            if ng < *g.get(&v).unwrap_or(&f64::INFINITY) {
                g.insert(v, ng);
                parent.insert(v, c);
                ouvert.push(Noeud(ng + distance(v, but) as f64, v));
            }
        }
    }
    None
}

/// Carte d'influence (danger, valeur, contrôle…) : décroissance linéaire jusqu'au rayon.
#[derive(Default, Clone)]
pub struct CarteInfluence(pub HashMap<Hex, f64>);
impl CarteInfluence {
    pub fn ajouter(&mut self, c: Hex, valeur: f64, rayon: i32) {
        for k in 0..=rayon {
            let f = valeur * (1.0 - k as f64 / (rayon + 1) as f64);
            for h in anneau(c, k) {
                *self.0.entry(h).or_default() += f;
            }
        }
    }
    pub fn lire(&self, c: Hex) -> f64 {
        *self.0.get(&c).unwrap_or(&0.0)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Formation {
    Cercle,
    Ligne,
    Coin,
}
/// Positions de `n` unités autour d'un chef ; `cap` = direction de marche (0..5).
pub fn formation(c: Hex, n: usize, type_: Formation, cap: usize) -> Vec<Hex> {
    let mut res = vec![c];
    let (g, d) = match type_ {
        Formation::Ligne => (DIRS[(cap + 2) % 6], DIRS[(cap + 5) % 6]),
        Formation::Coin => (DIRS[(cap + 2) % 6], DIRS[(cap + 4) % 6]),
        Formation::Cercle => {
            let mut k = 1;
            while res.len() < n {
                for h in anneau(c, k) {
                    if res.len() < n {
                        res.push(h);
                    }
                }
                k += 1;
            }
            return res;
        }
    };
    let mut i = 1;
    while res.len() < n {
        res.push((c.0 + g.0 * i, c.1 + g.1 * i));
        if res.len() < n {
            res.push((c.0 + d.0 * i, c.1 + d.1 * i));
        }
        i += 1;
    }
    res.truncate(n.max(1));
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_etoile_contourne_un_mur() {
        let mur = [(1, 0), (1, -1), (1, 1), (1, -2), (1, 2)];
        let ch = a_etoile((0, 0), (3, 0), |_, b| if mur.contains(&b) || distance((0, 0), b) > 6 { f64::INFINITY } else { 1.0 }, 5000).unwrap();
        assert_eq!(*ch.last().unwrap(), (3, 0));
        assert!(ch.iter().all(|h| !mur.contains(h)));
        assert_eq!(anneau((0, 0), 2).len(), 12);
        assert_eq!(formation((0, 0), 7, Formation::Coin, 0).len(), 7);
    }
}
