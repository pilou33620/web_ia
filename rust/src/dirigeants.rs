//! Dirigeants façon Civilization VI : personnalité (gènes) + agenda + préférences de placement,
//! adaptation aux voisins et choix de la voie de victoire. Mêmes valeurs que js/web_ai.js.

use crate::algos::Genome;
use crate::borne;
use std::collections::BTreeMap;

pub const GENES: [&str; 6] = ["agressivite", "expansion", "economie", "science", "prudence", "commerce"];

#[derive(Clone, Debug)]
pub struct Dirigeant {
    pub cle: String,
    pub nom: String,
    pub genes: Genome,
    pub agenda_nom: String,
    pub aime: String,
    pub deteste: String,
    /// terrains aimés (0..1), attrait de la frontière (0..1), compacité autour du cœur (0..1)
    pub terrains: BTreeMap<String, f64>,
    pub vers_frontiere: f64,
    pub compacite: f64,
}

/// (clé, nom, gènes, agenda, aime, déteste, terrains, vers_frontiere, compacite)
type Fiche = (&'static str, &'static str, [f64; 6], &'static str, &'static str, &'static str, &'static [(&'static str, f64)], f64, f64);
pub const FICHES: [Fiche; 6] = [
    ("conquerant", "Le Conquérant", [0.9, 0.6, 0.4, 0.2, 0.25, 0.2], "Loi du plus fort", "armee_forte", "voisin_faible", &[("plaine", 1.0), ("colline", 0.8)], 0.8, 0.2),
    ("batisseur", "La Bâtisseuse", [0.2, 0.4, 0.9, 0.4, 0.7, 0.4], "Cité parfaite", "paix", "armee_proche", &[("plaine", 1.0), ("foret", 0.7), ("colline", 0.6)], 0.0, 0.9),
    ("marchand", "Le Marchand", [0.15, 0.6, 0.7, 0.3, 0.5, 0.95], "Routes de l'or", "riche", "guerre_contre_moi", &[("plaine", 0.8), ("montagne", 0.9), ("eau", 1.0)], 0.3, 0.4),
    ("savant", "La Savante", [0.1, 0.35, 0.5, 0.95, 0.6, 0.4], "Lumières", "savant", "conquerant", &[("colline", 1.0), ("montagne", 0.9), ("plaine", 0.6)], 0.0, 0.7),
    ("colon", "Le Pionnier", [0.35, 0.95, 0.6, 0.3, 0.4, 0.5], "Nouvelle frontière", "petit", "grand_territoire", &[("plaine", 1.0), ("foret", 0.8)], 0.6, 0.1),
    ("prudent", "Le Gardien", [0.3, 0.3, 0.6, 0.5, 0.95, 0.3], "Forteresse", "paix", "armee_proche", &[("colline", 1.0), ("montagne", 0.7), ("plaine", 0.7)], 0.0, 1.0),
];

impl Dirigeant {
    pub fn prereglage(cle: &str) -> Option<Dirigeant> {
        let f = FICHES.iter().find(|f| f.0 == cle)?;
        Some(Dirigeant {
            cle: f.0.into(),
            nom: f.1.into(),
            genes: GENES.iter().zip(f.2).map(|(k, v)| (k.to_string(), v)).collect(),
            agenda_nom: f.3.into(),
            aime: f.4.into(),
            deteste: f.5.into(),
            terrains: f.6.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
            vers_frontiere: f.7,
            compacite: f.8,
        })
    }
    pub fn g(&self, k: &str) -> f64 {
        *self.genes.get(k).unwrap_or(&0.5)
    }
    /// Remplace les gènes par un profil entraîné (fichier profils/<jeu>.json), en ignorant les clés inconnues.
    pub fn appliquer_profil(&mut self, profil: &Genome) {
        for (k, v) in profil {
            if let Some(x) = self.genes.get_mut(k) {
                *x = borne(*v);
            }
        }
    }
}

/// Ce qu'un camp voit d'un voisin, en rapport à lui-même (voisin / moi).
#[derive(Clone, Debug, Default)]
pub struct Voisin {
    pub id: usize,
    pub armee: f64,
    pub richesse: f64,
    pub science: f64,
    pub territoire: f64,
    pub distance: f64,
    pub attaque_moi: bool,
    pub est_conquerant: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Adaptation {
    pub militaire: f64,
    pub defense: f64,
    pub economie: f64,
    pub science: f64,
    pub expansion: f64,
    /// -1 (hostile) .. +1 (amical), par voisin
    pub attitudes: BTreeMap<usize, f64>,
}

/// Le dirigeant suit sa personnalité mais s'adapte à ses voisins (menace, faiblesse, course à la richesse…).
pub fn adapter_aux_voisins(d: &Dirigeant, voisins: &[Voisin]) -> Adaptation {
    let mut a = Adaptation::default();
    for v in voisins {
        let proche = borne(1.0 - v.distance / 12.0);
        if v.armee > 1.2 { a.defense += proche * (v.armee - 1.0) * (0.5 + d.g("prudence")); }
        if v.armee < 0.6 { a.militaire += proche * (0.6 - v.armee) * 2.0 * d.g("agressivite"); }
        if v.richesse > 1.3 { a.economie += 0.3 * (v.richesse - 1.0) * (1.0 - d.g("agressivite")); }
        if v.science > 1.3 { a.science += 0.3 * (v.science - 1.0) * d.g("science"); }
        if v.territoire > 1.3 { a.expansion += 0.4 * d.g("expansion"); }
        if v.attaque_moi { a.defense += 0.6; a.militaire += 0.4 * (d.g("agressivite") + 0.3); }
        let test = |k: &str| match k {
            "armee_forte" => v.armee > 1.1,
            "voisin_faible" => v.armee < 0.7,
            "paix" => !v.attaque_moi && v.armee < 1.0,
            "armee_proche" => v.armee > 1.0 && proche > 0.4,
            "riche" => v.richesse > 1.1,
            "guerre_contre_moi" => v.attaque_moi,
            "savant" => v.science > 1.1,
            "conquerant" => v.est_conquerant,
            "petit" => v.territoire < 0.9,
            "grand_territoire" => v.territoire > 1.2,
            _ => false,
        };
        let mut rel = 0.0;
        if test(&d.aime) { rel += 0.5; }
        if test(&d.deteste) { rel -= 0.7; }
        if v.attaque_moi { rel -= 0.5; }
        let rel = f64::clamp(rel, -1.0, 1.0);
        if rel < -0.4 { a.militaire += 0.3 * proche * (0.4 + d.g("agressivite")); }
        a.attitudes.insert(v.id, rel);
    }
    for x in [&mut a.militaire, &mut a.defense, &mut a.economie, &mut a.science, &mut a.expansion] {
        *x = x.min(1.5);
    }
    a
}

/// Note 0..1 d'un emplacement (ville, bâtiment) pour ce dirigeant.
pub fn score_emplacement(d: &Dirigeant, terrain: &str, voisinage: &[&str], dist_coeur: f64, dist_frontiere: f64, danger: f64) -> f64 {
    let t = |x: &str| *d.terrains.get(x).unwrap_or(&0.2);
    let sol = (t(terrain) + voisinage.iter().map(|x| t(x)).sum::<f64>()) / (voisinage.len() + 1) as f64;
    let compact = 1.0 - borne(dist_coeur / 8.0);
    let frontiere = 1.0 - borne(dist_frontiere / 8.0);
    let surete = 1.0 - borne(danger / 30.0) * d.g("prudence");
    sol * (0.5 + 0.5 * (d.compacite * compact + (1.0 - d.compacite)))
        * (0.6 + 0.4 * (d.vers_frontiere * frontiere + (1.0 - d.vers_frontiere) * (1.0 - frontiere)))
        * surete
}

/// Part de priorité de chaque voie de victoire active : on mise sur la plus avancée, selon les goûts du dirigeant.
/// `progres` : (voie, 0..1) — voies connues : domination, economique, science, score (gène associé), autres → 0.5.
pub fn priorites_victoire(d: &Dirigeant, progres: &[(&str, f64)]) -> BTreeMap<String, f64> {
    let gene = |v: &str| match v {
        "domination" => d.g("agressivite"),
        "economique" => d.g("commerce"),
        "science" => d.g("science"),
        "score" => d.g("economie"),
        _ => 0.5,
    };
    let mut res: BTreeMap<String, f64> = progres.iter().map(|(v, p)| (v.to_string(), (0.3 + p) * (0.3 + gene(v)))).collect();
    let somme: f64 = res.values().sum();
    for x in res.values_mut() {
        *x /= somme.max(1e-9);
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn voisin_menacant() {
        let d = Dirigeant::prereglage("batisseur").unwrap();
        let a = adapter_aux_voisins(&d, &[Voisin { id: 1, armee: 2.5, richesse: 1.0, science: 1.0, territoire: 1.0, distance: 3.0, ..Default::default() }]);
        assert!(a.defense > 0.5 && a.attitudes[&1] < 0.0);
        let p = priorites_victoire(&Dirigeant::prereglage("savant").unwrap(), &[("science", 0.5), ("domination", 0.1)]);
        assert!(p["science"] > p["domination"]);
    }
}
