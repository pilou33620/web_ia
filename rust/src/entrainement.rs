//! Entraînement : protocole « ia-match » (voir PROTOCOLE.md) et note d'équilibre / plaisir de jeu.

use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

/// Joue une partie sans affichage : lance `commande` (dans `dossier`), écrit la demande JSON sur son entrée,
/// lit le résultat JSON sur sa sortie (la dernière ligne qui commence par « { »).
pub fn jouer_partie(commande: &[String], dossier: &str, demande: &Value, limite_s: u64) -> Result<Value, String> {
    let (exe, args) = commande.split_first().ok_or("commande vide")?;
    let mut enfant = Command::new(exe)
        .args(args)
        .current_dir(dossier)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("lancement de « {exe} » impossible : {e}"))?;
    enfant.stdin.take().unwrap().write_all(demande.to_string().as_bytes()).map_err(|e| e.to_string())?;
    // garde-fou : une partie qui ne finit pas est tuée
    let id = enfant.id();
    let fini = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let f2 = fini.clone();
    std::thread::spawn(move || {
        for _ in 0..limite_s * 10 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if f2.load(std::sync::atomic::Ordering::Relaxed) {
                return;
            }
        }
        #[cfg(unix)]
        let _ = Command::new("kill").arg("-9").arg(id.to_string()).status();
        #[cfg(windows)]
        let _ = Command::new("taskkill").args(["/F", "/PID", &id.to_string()]).status();
    });
    let sortie = enfant.wait_with_output().map_err(|e| e.to_string())?;
    fini.store(true, std::sync::atomic::Ordering::Relaxed);
    let texte = String::from_utf8_lossy(&sortie.stdout);
    let ligne = texte.lines().rev().find(|l| l.trim_start().starts_with('{'));
    match ligne {
        Some(l) => serde_json::from_str(l).map_err(|e| format!("résultat illisible : {e}")),
        None => Err(format!("pas de résultat (code {:?}) : {}", sortie.status.code(), String::from_utf8_lossy(&sortie.stderr).chars().take(300).collect::<String>())),
    }
}

/// Note « équilibre / plaisir » du camp `i` dans une partie finie (plus c'est haut, mieux c'est) :
/// - partie serrée : faible écart des scores entre camps ;
/// - ni écrasé ni écrasant : le score du camp proche de la moyenne ;
/// - durée dans la fourchette voulue (pas de victoire éclair, pas d'enlisement) ;
/// - pas de famine ni de faillite (une IA qui se met en difficulté n'est pas crédible).
pub fn note_equilibre(res: &Value, i: usize, duree: (f64, f64)) -> f64 {
    let camps = res["camps"].as_array().cloned().unwrap_or_default();
    if camps.is_empty() || i >= camps.len() {
        return -1.0;
    }
    let sc: Vec<f64> = camps.iter().map(|c| c["score"].as_f64().unwrap_or(0.0)).collect();
    let moy = sc.iter().sum::<f64>() / sc.len() as f64;
    let ecart = (sc.iter().map(|s| (s - moy).powi(2)).sum::<f64>() / sc.len() as f64).sqrt() / (moy.abs() + 1.0);
    let part = sc[i] / (moy.abs() + 1.0);
    let tours = res["tours"].as_f64().unwrap_or(0.0);
    let hors_duree = if tours < duree.0 { (duree.0 - tours) / duree.0 } else if tours > duree.1 { (tours - duree.1) / duree.1 } else { 0.0 };
    let difficultes = camps[i]["famines"].as_f64().unwrap_or(0.0) + camps[i]["faillites"].as_f64().unwrap_or(0.0);
    1.0 - ecart - (1.0 - part).abs() - 0.5 * hors_duree - 0.05 * difficultes.min(10.0)
}

/// La demande envoyée à un jeu.
pub fn demande(graine: u64, tours_max: u64, victoires: &Value, camps: Vec<(String, Value)>) -> Value {
    json!({
        "graine": graine,
        "tours_max": tours_max,
        "victoires": victoires,
        "camps": camps.into_iter().map(|(p, g)| json!({"personnalite": p, "genes": g})).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partie_serree_mieux_notee() {
        let serre = json!({"tours": 100, "camps": [{"score": 100}, {"score": 110}, {"score": 95}]});
        let ecrase = json!({"tours": 100, "camps": [{"score": 400}, {"score": 20}, {"score": 30}]});
        assert!(note_equilibre(&serre, 0, (60.0, 150.0)) > note_equilibre(&ecrase, 0, (60.0, 150.0)));
        let eclair = json!({"tours": 10, "camps": [{"score": 100}, {"score": 110}]});
        assert!(note_equilibre(&serre, 0, (60.0, 150.0)) > note_equilibre(&eclair, 0, (60.0, 150.0)));
    }
}
