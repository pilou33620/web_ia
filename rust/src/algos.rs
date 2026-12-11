//! Utility AI, GOAP, Behavior Trees, MCTS, prévision économique, algorithme génétique.

use crate::{borne, Hasard};
use std::collections::{BTreeMap, BinaryHeap, HashSet};
use std::hash::Hash;

// ------------------------------------------------------------------ Utility AI
/// Une action candidate : poids (priorité stratégique) × produit compensé de ses considérations (0..1).
pub struct ActionUtilite<C> {
    pub nom: String,
    pub poids: f64,
    pub considerations: Vec<Box<dyn Fn(&C) -> f64>>,
}
/// Renvoie (indice, score) triés du meilleur au pire. Compensation de Dave Mark : beaucoup de considérations
/// ne pénalisent pas injustement une action.
pub fn evaluer_utilite<C>(actions: &[ActionUtilite<C>], ctx: &C) -> Vec<(usize, f64)> {
    let mut res: Vec<(usize, f64)> = actions
        .iter()
        .enumerate()
        .map(|(i, a)| {
            let n = a.considerations.len();
            let mut s: f64 = a.considerations.iter().map(|c| borne(c(ctx))).product();
            if n > 1 {
                let m = 1.0 - 1.0 / n as f64;
                s += (1.0 - s) * m * s;
            }
            (i, s * a.poids)
        })
        .collect();
    res.sort_by(|a, b| b.1.total_cmp(&a.1));
    res
}
pub mod courbes {
    pub fn logistique(x: f64, pente: f64, milieu: f64) -> f64 {
        1.0 / (1.0 + (-pente * (x - milieu)).exp())
    }
    pub fn inverse(x: f64) -> f64 {
        1.0 - x
    }
    pub fn carre(x: f64) -> f64 {
        x * x
    }
}

// ------------------------------------------------------------------ GOAP
pub struct ActionGoap<E> {
    pub nom: String,
    pub cout: f64,
    pub pre: Box<dyn Fn(&E) -> bool>,
    pub eff: Box<dyn Fn(&E) -> E>,
}
struct Etape<E>(f64, E, Vec<usize>);
impl<E> PartialEq for Etape<E> {
    fn eq(&self, o: &Self) -> bool {
        self.0 == o.0
    }
}
impl<E> Eq for Etape<E> {}
impl<E> PartialOrd for Etape<E> {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl<E> Ord for Etape<E> {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        o.0.total_cmp(&self.0)
    }
}
/// Plan le moins coûteux (noms des actions) menant à `but`, ou None.
pub fn planifier_goap<E: Clone + Eq + Hash>(etat: E, but: impl Fn(&E) -> bool, actions: &[ActionGoap<E>], max_profondeur: usize) -> Option<Vec<String>> {
    let mut tas = BinaryHeap::new();
    let mut vus = HashSet::new();
    tas.push(Etape(0.0, etat, vec![]));
    let mut n = 0;
    while let Some(Etape(cout, e, plan)) = tas.pop() {
        n += 1;
        if n > 5000 {
            break;
        }
        if but(&e) {
            return Some(plan.iter().map(|&i| actions[i].nom.clone()).collect());
        }
        if !vus.insert(e.clone()) || plan.len() >= max_profondeur {
            continue;
        }
        for (i, a) in actions.iter().enumerate() {
            if (a.pre)(&e) {
                let mut p = plan.clone();
                p.push(i);
                tas.push(Etape(cout + a.cout, (a.eff)(&e), p));
            }
        }
    }
    None
}

// ------------------------------------------------------------------ Behavior Trees
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Statut {
    Succes,
    Echec,
    EnCours,
}
pub enum Arbre<C> {
    Sequence(Vec<Arbre<C>>),
    Selecteur(Vec<Arbre<C>>),
    Condition(&'static str, fn(&mut C) -> bool),
    Action(&'static str, fn(&mut C) -> Statut),
    Inverseur(Box<Arbre<C>>),
}
impl<C> Arbre<C> {
    /// Évalue l'arbre ; `trace` reçoit les étapes (« ✓ cond », « → action ») pour l'inspecteur.
    pub fn tick(&self, ctx: &mut C, trace: &mut Vec<String>) -> Statut {
        match self {
            Arbre::Sequence(e) => {
                for x in e {
                    let r = x.tick(ctx, trace);
                    if r != Statut::Succes {
                        return r;
                    }
                }
                Statut::Succes
            }
            Arbre::Selecteur(e) => {
                for x in e {
                    let r = x.tick(ctx, trace);
                    if r != Statut::Echec {
                        return r;
                    }
                }
                Statut::Echec
            }
            Arbre::Condition(nom, f) => {
                let ok = f(ctx);
                trace.push(format!("{} {nom}", if ok { "✓" } else { "✗" }));
                if ok { Statut::Succes } else { Statut::Echec }
            }
            Arbre::Action(nom, f) => {
                trace.push(format!("→ {nom}"));
                f(ctx)
            }
            Arbre::Inverseur(x) => match x.tick(ctx, trace) {
                Statut::Succes => Statut::Echec,
                Statut::Echec => Statut::Succes,
                s => s,
            },
        }
    }
}

// ------------------------------------------------------------------ MCTS (UCT)
pub trait JeuMcts {
    type Etat: Clone;
    type Coup: Clone + PartialEq;
    fn coups(&self, e: &Self::Etat) -> Vec<Self::Coup>;
    fn jouer(&self, e: &Self::Etat, c: &Self::Coup, h: &mut Hasard) -> Self::Etat;
    fn fini(&self, e: &Self::Etat) -> bool;
    fn joueur(&self, e: &Self::Etat) -> usize;
    /// Récompense 0..1 pour `joueur` dans l'état final.
    fn recompense(&self, e: &Self::Etat, joueur: usize) -> f64;
}
struct NoeudM<E, C> {
    s: E,
    coup: Option<C>,
    parent: Option<usize>,
    enfants: Vec<usize>,
    restants: Vec<C>,
    n: f64,
    w: f64,
}
/// Renvoie (meilleur coup, [(coup, visites, valeur moyenne)]).
pub fn mcts<J: JeuMcts>(jeu: &J, etat: J::Etat, iterations: usize, h: &mut Hasard) -> (Option<J::Coup>, Vec<(J::Coup, f64, f64)>) {
    let r0 = jeu.coups(&etat);
    let mut t = vec![NoeudM { s: etat, coup: None, parent: None, enfants: vec![], restants: r0, n: 0.0, w: 0.0 }];
    for _ in 0..iterations {
        let mut nd = 0;
        while t[nd].restants.is_empty() && !t[nd].enfants.is_empty() {
            let ln = t[nd].n.ln();
            nd = *t[nd].enfants.iter().max_by(|&&a, &&b| {
                let v = |i: usize| t[i].w / t[i].n + 1.4 * (ln / t[i].n).sqrt();
                v(a).total_cmp(&v(b))
            }).unwrap();
        }
        if !t[nd].restants.is_empty() && !jeu.fini(&t[nd].s) {
            let k = h.entier(t[nd].restants.len());
            let coup = t[nd].restants.swap_remove(k);
            let s2 = jeu.jouer(&t[nd].s, &coup, h);
            let restants = if jeu.fini(&s2) { vec![] } else { jeu.coups(&s2) };
            t.push(NoeudM { s: s2, coup: Some(coup), parent: Some(nd), enfants: vec![], restants, n: 0.0, w: 0.0 });
            let id = t.len() - 1;
            t[nd].enfants.push(id);
            nd = id;
        }
        let mut s = t[nd].s.clone();
        let mut k = 0;
        while !jeu.fini(&s) && k < 60 {
            let cs = jeu.coups(&s);
            let c = cs[h.entier(cs.len())].clone();
            s = jeu.jouer(&s, &c, h);
            k += 1;
        }
        let mut x = Some(nd);
        while let Some(i) = x {
            t[i].n += 1.0;
            if let Some(p) = t[i].parent {
                let j = jeu.joueur(&t[p].s);
                t[i].w += jeu.recompense(&s, j);
            }
            x = t[i].parent;
        }
    }
    let mut stats: Vec<_> = t[0].enfants.iter().map(|&i| (t[i].coup.clone().unwrap(), t[i].n, t[i].w / t[i].n.max(1.0))).collect();
    stats.sort_by(|a, b| b.1.total_cmp(&a.1));
    (stats.first().map(|x| x.0.clone()), stats)
}

// ------------------------------------------------------------------ prévision économique
pub type Ressources = BTreeMap<String, f64>;
#[derive(Debug, Clone)]
pub struct Projection {
    pub ok: bool,
    /// (ressource, tour, valeur) du pire passage sous la réserve
    pub pire: Option<(String, usize, f64)>,
}
/// Projette les stocks tour par tour après une dépense `cout` et un changement de revenu `delta` :
/// refuse si une ressource passe sous sa réserve — l'IA ne se met pas elle-même en difficulté.
pub fn projeter_economie(stocks: &Ressources, revenus: &Ressources, cout: &Ressources, delta: &Ressources, tours: usize, reserve: &Ressources) -> Projection {
    let mut s = stocks.clone();
    for (k, v) in cout {
        *s.entry(k.clone()).or_default() -= v;
    }
    let mut pire: Option<(String, usize, f64, f64)> = None;
    let mut verif = |s: &Ressources, t: usize| {
        for (k, v) in s {
            let marge = v - reserve.get(k).unwrap_or(&0.0);
            if marge < 0.0 && pire.as_ref().map_or(true, |p| marge < p.3) {
                pire = Some((k.clone(), t, *v, marge));
            }
        }
    };
    verif(&s, 0);
    for t in 1..=tours {
        for (k, v) in revenus.iter().chain(delta.iter()) {
            *s.entry(k.clone()).or_default() += v;
        }
        verif(&s, t);
    }
    Projection { ok: pire.is_none(), pire: pire.map(|p| (p.0, p.1, p.2)) }
}

// ------------------------------------------------------------------ algorithme génétique
pub type Genome = BTreeMap<String, f64>;
/// Population de génomes 0..1 ; `etape(fitness)` joue une génération (élite + tournoi + croisement + mutation).
/// `bornes` : pour chaque gène (min, max) — sert à garder le caractère d'une personnalité.
pub struct Evolution {
    pub pop: Vec<Genome>,
    pub bornes: BTreeMap<String, (f64, f64)>,
    pub mutation: f64,
    pub elite: usize,
    pub h: Hasard,
    pub historique: Vec<(f64, f64, Genome)>, // (meilleure note, moyenne, meilleur génome)
}
impl Evolution {
    pub fn new(base: &Genome, ecart: f64, taille: usize, graine: u64) -> Self {
        let mut h = Hasard::new(graine);
        let bornes: BTreeMap<_, _> = base.iter().map(|(k, v)| (k.clone(), ((v - ecart).max(0.0), (v + ecart).min(1.0)))).collect();
        let mut pop = vec![base.clone()];
        while pop.len() < taille {
            pop.push(bornes.iter().map(|(k, (a, b))| (k.clone(), a + (b - a) * h.suivant())).collect());
        }
        Evolution { pop, bornes, mutation: 0.2, elite: 2, h, historique: vec![] }
    }
    /// Une génération. `notes` : la note de chaque génome de `self.pop` (calculée dehors, en parallèle).
    pub fn reproduire(&mut self, notes: &[f64]) {
        let mut idx: Vec<usize> = (0..self.pop.len()).collect();
        idx.sort_by(|&a, &b| notes[b].total_cmp(&notes[a]));
        let moy = notes.iter().sum::<f64>() / notes.len().max(1) as f64;
        self.historique.push((notes[idx[0]], moy, self.pop[idx[0]].clone()));
        let mut suivants: Vec<Genome> = idx.iter().take(self.elite).map(|&i| self.pop[i].clone()).collect();
        while suivants.len() < self.pop.len() {
            let mut tournoi = || {
                let (a, b) = (self.h.entier(idx.len()), self.h.entier(idx.len()));
                if notes[a] > notes[b] { a } else { b }
            };
            let (p1, p2) = (tournoi(), tournoi());
            let mut e = Genome::new();
            for (k, (lo, hi)) in &self.bornes {
                let mut v = if self.h.suivant() < 0.5 { self.pop[p1][k] } else { self.pop[p2][k] };
                if self.h.suivant() < self.mutation {
                    v += (self.h.suivant() * 2.0 - 1.0) * 0.3 * (hi - lo).max(0.05);
                }
                e.insert(k.clone(), v.clamp(*lo, *hi));
            }
            suivants.push(e);
        }
        self.pop = suivants;
    }
    pub fn meilleur(&self) -> Option<&Genome> {
        self.historique.iter().max_by(|a, b| a.0.total_cmp(&b.0)).map(|x| &x.2)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn utilite_goap_economie() {
        let acts: Vec<ActionUtilite<()>> = vec![
            ActionUtilite { nom: "a".into(), poids: 1.0, considerations: vec![Box::new(|_| 0.2)] },
            ActionUtilite { nom: "b".into(), poids: 1.0, considerations: vec![Box::new(|_| 0.9), Box::new(|_| 0.8)] },
        ];
        assert_eq!(evaluer_utilite(&acts, &())[0].0, 1);

        #[derive(Clone, PartialEq, Eq, Hash)]
        struct E { caserne: bool, armees: u8, prise: bool }
        let a = vec![
            ActionGoap { nom: "caserne".into(), cout: 1.0, pre: Box::new(|e: &E| !e.caserne), eff: Box::new(|e: &E| E { caserne: true, ..e.clone() }) },
            ActionGoap { nom: "recruter".into(), cout: 1.0, pre: Box::new(|e: &E| e.caserne && e.armees < 3), eff: Box::new(|e: &E| E { armees: e.armees + 1, ..e.clone() }) },
            ActionGoap { nom: "attaquer".into(), cout: 1.0, pre: Box::new(|e: &E| e.armees >= 2), eff: Box::new(|e: &E| E { prise: true, ..e.clone() }) },
        ];
        let p = planifier_goap(E { caserne: false, armees: 0, prise: false }, |e| e.prise, &a, 8).unwrap();
        assert_eq!(p, ["caserne", "recruter", "recruter", "attaquer"]);

        let r = |v: &[(&str, f64)]| v.iter().map(|(k, x)| (k.to_string(), *x)).collect::<Ressources>();
        assert!(!projeter_economie(&r(&[("or", 20.0)]), &r(&[("or", 1.0)]), &r(&[("or", 15.0)]), &r(&[("or", -2.0)]), 10, &Ressources::new()).ok);
        assert!(projeter_economie(&r(&[("or", 20.0)]), &r(&[("or", 1.0)]), &r(&[("or", 15.0)]), &r(&[("or", 2.0)]), 10, &Ressources::new()).ok);
    }

    struct Nim;
    impl JeuMcts for Nim {
        type Etat = (u8, usize, usize); // bâtons, joueur, dernier
        type Coup = u8;
        fn coups(&self, e: &Self::Etat) -> Vec<u8> { (1..=3).filter(|k| *k <= e.0).collect() }
        fn jouer(&self, e: &Self::Etat, c: &u8, _: &mut Hasard) -> Self::Etat { (e.0 - c, 1 - e.1, e.1) }
        fn fini(&self, e: &Self::Etat) -> bool { e.0 == 0 }
        fn joueur(&self, e: &Self::Etat) -> usize { e.1 }
        fn recompense(&self, e: &Self::Etat, j: usize) -> f64 { if e.2 == j { 1.0 } else { 0.0 } }
    }
    #[test]
    fn mcts_nim_et_genetique() {
        assert_eq!(mcts(&Nim, (5, 0, 1), 3000, &mut Hasard::new(3)).0, Some(1));
        let base: Genome = ["a", "b", "c"].iter().map(|k| (k.to_string(), 0.5)).collect();
        let mut ev = Evolution::new(&base, 0.5, 12, 7);
        for _ in 0..25 {
            let notes: Vec<f64> = ev.pop.iter().map(|g| g.values().sum()).collect();
            ev.reproduire(&notes);
        }
        assert!(ev.historique.last().unwrap().0 > 2.6);
    }

    #[test]
    fn arbre() {
        let a: Arbre<u8> = Arbre::Selecteur(vec![
            Arbre::Sequence(vec![Arbre::Condition("faible", |x| *x < 3), Arbre::Action("fuir", |_| Statut::Succes)]),
            Arbre::Action("attaquer", |x| { *x += 1; Statut::Succes }),
        ]);
        let (mut c, mut t) = (5u8, vec![]);
        assert_eq!(a.tick(&mut c, &mut t), Statut::Succes);
        assert_eq!(t, ["✗ faible", "→ attaquer"]);
        assert_eq!(c, 6);
    }
}
