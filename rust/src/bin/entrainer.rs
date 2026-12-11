//! Entraîneur des IA (à lancer sur le Mac mini) : fait jouer des parties sans affichage entre IA, pour chaque jeu
//! et chaque personnalité, et affine leurs gènes par algorithme génétique vers des parties équilibrées.
//! Suivi en direct dans le navigateur : http://localhost:8790 (ou l'adresse du Mac mini sur le réseau).
//!
//!   entrainer                          les réglages de entrainement.json
//!   entrainer --jeu demo --rapide      un essai court sur un seul jeu
//!   entrainer --continu                recommence sans fin (affinage permanent, à laisser tourner la nuit)
//!   entrainer --universel              un profil commun à tous les jeux (chaque IA joue sur chacun), puis par jeu avec --continu
//!   entrainer --coeurs 6 --port 8790 --config autre.json

use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::process::Command;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use web_ai::algos::{Evolution, Genome};
use web_ai::entrainement::{demande, jouer_partie, note_equilibre};
use web_ai::{Dirigeant, Hasard, GENES};

const PAGE: &str = include_str!("tableau.html");

struct Options {
    config: PathBuf,
    jeu: Option<String>,
    rapide: bool,
    continu: bool,
    universel: bool,
    coeurs: usize,
    port: u16,
}

fn options() -> Options {
    let mut o = Options { config: "entrainement.json".into(), jeu: None, rapide: false, continu: false, universel: false, coeurs: 0, port: 8790 };
    let a: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < a.len() {
        let val = || a.get(i + 1).cloned().unwrap_or_default();
        match a[i].as_str() {
            "--config" => { o.config = val().into(); i += 1; }
            "--jeu" => { o.jeu = Some(val()); i += 1; }
            "--coeurs" => { o.coeurs = val().parse().unwrap_or(0); i += 1; }
            "--port" => { o.port = val().parse().unwrap_or(8790); i += 1; }
            "--rapide" => o.rapide = true,
            "--continu" => o.continu = true,
            "--universel" => o.universel = true,
            "-h" | "--aide" => { println!("{}", include_str!("entrainer.rs").lines().take(10).map(|l| l.trim_start_matches("//!")).collect::<Vec<_>>().join("\n")); std::process::exit(0); }
            x => { eprintln!("option inconnue : {x}"); std::process::exit(2); }
        }
        i += 1;
    }
    if o.coeurs == 0 {
        o.coeurs = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    }
    o
}

fn genes_json(g: &Genome) -> Value {
    json!(g.iter().map(|(k, v)| (k.clone(), (v * 1000.0).round() / 1000.0)).collect::<BTreeMap<_, _>>())
}

/// Gènes de base d'une personnalité : ceux du jeu (config « bases »), sinon les préréglages de web_ai.
fn base(jeu: &Value, p: &str) -> Genome {
    if let Some(b) = jeu["bases"][p].as_object() {
        return b.iter().map(|(k, v)| (k.clone(), v.as_f64().unwrap_or(0.5))).collect();
    }
    Dirigeant::prereglage(p).map(|d| d.genes).unwrap_or_else(|| GENES.iter().map(|k| (k.to_string(), 0.5)).collect())
}

fn main() {
    let o = options();
    let config: Value = match std::fs::read_to_string(&o.config) {
        Ok(t) => serde_json::from_str(&t).unwrap_or_else(|e| { eprintln!("[X] {} illisible : {e}", o.config.display()); std::process::exit(1) }),
        Err(e) => { eprintln!("[X] {} introuvable : {e}", o.config.display()); std::process::exit(1) }
    };
    let racine = o.config.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new(".")).canonicalize().unwrap_or_else(|_| PathBuf::from("."));
    let sortie = racine.join(config["sortie"].as_str().unwrap_or("profils"));
    std::fs::create_dir_all(&sortie).ok();
    let nombre = |k: &str, d: f64| if o.rapide { config["rapide"][k].as_f64().or(config[k].as_f64()).unwrap_or(d) } else { config[k].as_f64().unwrap_or(d) };
    let (generations, population, parties) = (nombre("generations", 10.0) as usize, nombre("population", 8.0) as usize, nombre("parties_par_genome", 4.0) as usize);
    let ecart = nombre("ecart_caractere", 0.25);

    let jeux: Vec<Value> = config["jeux"].as_array().cloned().unwrap_or_default().into_iter()
        .filter(|j| j["actif"].as_bool().unwrap_or(true) && o.jeu.as_ref().map_or(true, |n| j["nom"].as_str() == Some(n)))
        .collect();
    if jeux.is_empty() {
        eprintln!("[X] aucun jeu actif dans {} (ou --jeu inconnu)", o.config.display());
        std::process::exit(1);
    }

    // ---- état partagé avec le tableau de bord
    let etat = Arc::new(Mutex::new(json!({"debut": now(), "coeurs": o.coeurs, "parties": 0, "erreurs": 0, "jeux": {}, "journal": []})));
    {
        let etat = etat.clone();
        let port = o.port;
        std::thread::spawn(move || servir(port, etat));
    }
    println!("Entraînement : {} jeu(x), {} cœurs. Suivi : http://localhost:{}", jeux.len(), o.coeurs, o.port);

    let debut = Instant::now();
    let mut tour_complet = 0;
    loop {
        tour_complet += 1;
        // chaque cycle : télécharger / mettre à jour les jeux (un jeu qui échoue est sauté, les autres continuent)
        let mut prets: Vec<(Value, Jeu)> = vec![];
        for j in &jeux {
            match preparer(j, &racine, &etat) {
                Ok(base) => prets.push((j.clone(), Jeu::depuis(j, &base))),
                Err(e) => journal(&etat, format!("[X] {} : {e} — jeu sauté", j["nom"].as_str().unwrap_or("?"))),
            }
        }
        if prets.is_empty() { eprintln!("[X] aucun jeu prêt"); std::process::exit(1); }
        let (configs, js): (Vec<Value>, Vec<Jeu>) = prets.into_iter().unzip();
        if o.universel {
            entrainer("universel", &configs, &js, &sortie, generations, population, parties, ecart, o.coeurs, &etat, tour_complet);
        }
        if !o.universel || o.continu {
            for (c, j) in configs.iter().zip(js) {
                let nom = j.nom.clone();
                entrainer(&nom, std::slice::from_ref(c), &[j], &sortie, generations, population, parties, ecart, o.coeurs, &etat, tour_complet);
            }
        }
        if !o.continu {
            break;
        }
    }
    journal(&etat, format!("Fini en {:.0} min.", debut.elapsed().as_secs_f64() / 60.0));
    println!("Fini. Profils dans {}", sortie.display());
    std::thread::sleep(std::time::Duration::from_secs(2)); // le temps que la page voie la fin
}

/// Ce qu'il faut pour jouer une partie d'un jeu.
struct Jeu {
    nom: String,
    commande: Vec<String>,
    dossier: String,
    nb_camps: usize,
    tours_max: u64,
    victoires: Value,
    duree: (f64, f64),
    limite: u64,
    profils_vers: Option<String>,
}
impl Jeu {
    fn depuis(j: &Value, racine: &Path) -> Jeu {
        Jeu {
            nom: j["nom"].as_str().unwrap_or("jeu").to_string(),
            commande: j["commande"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
            dossier: racine.join(j["dossier"].as_str().unwrap_or(".")).to_string_lossy().to_string(),
            nb_camps: j["camps"].as_u64().unwrap_or(4) as usize,
            tours_max: j["tours_max"].as_u64().unwrap_or(150),
            victoires: j["victoires"].clone(),
            duree: j["duree_cible"].as_array().map(|a| (a[0].as_f64().unwrap_or(50.0), a[1].as_f64().unwrap_or(150.0))).unwrap_or((50.0, 150.0)),
            limite: j["limite_secondes"].as_u64().unwrap_or(600),
            profils_vers: j["profils_vers"].as_str().map(String::from),
        }
    }
}

/// Télécharge le jeu (ou le met à jour) depuis son dépôt git, dans jeux/<dépôt>, puis lance sa préparation éventuelle
/// (ex. `cargo build --release`). Renvoie la racine où lire « dossier ». Sans « depot » : la racine de la configuration.
fn preparer(j: &Value, racine: &Path, etat: &Arc<Mutex<Value>>) -> Result<PathBuf, String> {
    let Some(url) = j["depot"].as_str() else { return Ok(racine.to_path_buf()) };
    let branche = j["branche"].as_str().unwrap_or("main");
    let nom = url.trim_end_matches('/').trim_end_matches(".git").rsplit('/').next().unwrap_or("jeu").to_string();
    let cible = racine.join("jeux").join(&nom);
    let git = |args: &[&str], ou: &Path| -> Result<(), String> {
        let s = Command::new("git").args(args).current_dir(ou).output().map_err(|e| format!("git impossible à lancer : {e}"))?;
        if s.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&s.stderr).trim().to_string()) }
    };
    if cible.join(".git").exists() {
        journal(etat, format!("{nom} : mise à jour ({branche})"));
        git(&["fetch", "--depth", "1", "origin", branche], &cible)?;
        git(&["reset", "--hard", "FETCH_HEAD"], &cible)?; // (les fichiers non suivis, comme les profils copiés, restent)
    } else {
        journal(etat, format!("{nom} : téléchargement de {url} ({branche})"));
        std::fs::create_dir_all(racine.join("jeux")).map_err(|e| e.to_string())?;
        git(&["clone", "--depth", "1", "-b", branche, url, &cible.to_string_lossy()], racine)?;
    }
    if let Some(cmd) = j["preparer"].as_array() {
        let cmd: Vec<&str> = cmd.iter().filter_map(|x| x.as_str()).collect();
        if let Some((exe, args)) = cmd.split_first() {
            journal(etat, format!("{nom} : préparation ({})", cmd.join(" ")));
            let s = Command::new(exe).args(args).current_dir(&cible).status().map_err(|e| format!("préparation impossible : {e}"))?;
            if !s.success() { return Err(format!("la préparation « {} » a échoué", cmd.join(" "))); }
        }
    }
    Ok(cible)
}

/// Entraîne les personnalités communes à `jeux`. Un seul jeu : des profils propres à ce jeu (profils/<jeu>.json).
/// Plusieurs jeux (--universel) : chaque génome joue tour à tour sur chaque jeu, sa note est la moyenne → profils/universel.json,
/// le point de départ des jeux qui n'ont pas encore leurs propres profils.
#[allow(clippy::too_many_arguments)]
fn entrainer(nom: &str, configs: &[Value], jeux: &[Jeu], sortie: &Path, generations: usize, population: usize, parties: usize, ecart: f64, coeurs: usize, etat: &Arc<Mutex<Value>>, cycle: usize) {
    let liste = |j: &Value| -> Vec<String> { j["personnalites"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default() };
    let personnalites: Vec<String> = liste(&configs[0]).into_iter().filter(|p| configs.iter().all(|c| liste(c).contains(p))).collect();
    if personnalites.is_empty() {
        journal(etat, format!("{nom} : aucune personnalité commune, rien à entraîner"));
        return;
    }
    let fichier = sortie.join(format!("{nom}.json"));
    // profils de départ : ce jeu déjà entraîné, sinon le profil universel, sinon les bases
    let mut profils: BTreeMap<String, Genome> = personnalites.iter().map(|p| (p.clone(), base(&configs[0], p))).collect();
    let lire = |f: &Path, profils: &mut BTreeMap<String, Genome>| -> bool {
        let Ok(v) = std::fs::read_to_string(f).map_err(|_| ()).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|_| ())) else { return false };
        for (p, g) in profils.iter_mut() {
            if let Some(o) = v["profils"][p].as_object() {
                for (k, x) in o { if let (Some(d), Some(x)) = (g.get_mut(k), x.as_f64()) { *d = x; } }
            }
        }
        true
    };
    if !lire(&fichier, &mut profils) && nom != "universel" && lire(&sortie.join("universel.json"), &mut profils) {
        journal(etat, format!("{nom} : départ depuis le profil universel"));
    }
    journal(etat, format!("{nom} : départ (cycle {cycle}), {} personnalités, {} jeu(x)", personnalites.len(), jeux.len()));
    let mut evolutions: BTreeMap<String, Evolution> = personnalites.iter().enumerate()
        .map(|(i, p)| {
            let mut ev = Evolution::new(&base(&configs[0], p), ecart, population, (cycle * 1000 + i) as u64);
            ev.pop[0] = profils[p].clone(); // on repart du meilleur connu
            (p.clone(), ev)
        }).collect();
    let mut victoires_par: BTreeMap<String, usize> = BTreeMap::new();
    let mut h = Hasard::new(cycle as u64 * 7919 + nom.len() as u64);
    let parties = parties.max(jeux.len()); // au moins une partie par jeu

    for gen in 0..generations {
        for p in &personnalites {
            // les parties : chaque génome joue `parties` fois (sur chaque jeu à tour de rôle) contre les meilleurs profils des autres
            let ev = &evolutions[p];
            let mut taches = vec![];
            for (gi, g) in ev.pop.iter().enumerate() {
                for k in 0..parties {
                    let ji = k % jeux.len();
                    let mut adverses: Vec<&String> = personnalites.iter().filter(|x| *x != p).collect();
                    for k in (1..adverses.len()).rev() { adverses.swap(k, h.entier(k + 1)); }
                    let mut camps = vec![(p.clone(), genes_json(g))];
                    for k in 0..jeux[ji].nb_camps.saturating_sub(1) {
                        let a = adverses[k % adverses.len().max(1)];
                        camps.push((a.clone(), genes_json(&profils[a])));
                    }
                    taches.push((gi, ji, demande(h.entier(1 << 30) as u64, jeux[ji].tours_max, &jeux[ji].victoires, camps)));
                }
            }
            let resultats = executer(jeux, taches, coeurs, etat);
            let mut notes = vec![0.0; ev.pop.len()];
            let mut nb = vec![0usize; ev.pop.len()];
            for (gi, ji, r) in &resultats {
                match r {
                    Ok(v) => {
                        notes[*gi] += note_equilibre(v, 0, jeux[*ji].duree);
                        nb[*gi] += 1;
                        if let Some(w) = v["vainqueur"].as_u64() {
                            if let Some(pw) = v["camps"][w as usize]["personnalite"].as_str() { *victoires_par.entry(pw.to_string()).or_default() += 1; }
                        }
                    }
                    Err(e) => journal(etat, format!("{}/{p} : partie en erreur : {e}", jeux[*ji].nom)),
                }
            }
            for i in 0..notes.len() { notes[i] = if nb[i] > 0 { notes[i] / nb[i] as f64 } else { -9.0 }; }
            let ev = evolutions.get_mut(p).unwrap();
            ev.reproduire(&notes);
            let (meilleur, moyenne, g) = ev.historique.last().cloned().unwrap();
            profils.insert(p.clone(), ev.meilleur().cloned().unwrap_or(g));
            // suivi + sauvegarde à chaque génération (un arrêt brutal ne perd rien)
            {
                let mut e = etat.lock().unwrap();
                let fiche = &mut e["jeux"][nom];
                fiche["generation"] = json!(gen + 1);
                fiche["generations"] = json!(generations);
                fiche["cycle"] = json!(cycle);
                fiche["personnalite_courante"] = json!(p);
                let hist = &mut fiche["personnalites"][p]["historique"];
                if !hist.is_array() { *hist = json!([]); }
                let n = hist.as_array().map_or(0, |a| a.len()) + 1;
                hist.as_array_mut().unwrap().push(json!({"g": n, "meilleur": meilleur, "moyenne": moyenne}));
                fiche["personnalites"][p]["genes"] = genes_json(&profils[p]);
                fiche["personnalites"][p]["base"] = genes_json(&base(&configs[0], p));
                fiche["victoires"] = json!(victoires_par);
            }
            let contenu = json!({"jeu": nom, "jeux": jeux.iter().map(|j| j.nom.clone()).collect::<Vec<_>>(), "date": now(), "note": "Profils d'IA entraînés par web_ia (équilibre / plaisir de jeu). Gènes 0..1.", "profils": profils.iter().map(|(k, g)| (k.clone(), genes_json(g))).collect::<BTreeMap<_, _>>(), "victoires": victoires_par});
            let texte = serde_json::to_string_pretty(&contenu).unwrap();
            let _ = std::fs::write(&fichier, &texte);
            for j in jeux { if let Some(vers) = &j.profils_vers { let _ = std::fs::write(Path::new(&j.dossier).join(vers), &texte); } } // une copie là où chaque jeu la lit
            println!("{nom} gén. {}/{generations} {p:<12} meilleure note {meilleur:.3}  moyenne {moyenne:.3}", gen + 1);
        }
    }
    journal(etat, format!("{nom} : profils écrits dans {}", fichier.display()));
}

/// Joue les tâches (génome, jeu, demande) sur `coeurs` fils d'exécution (un processus de jeu par partie).
fn executer(jeux: &[Jeu], taches: Vec<(usize, usize, Value)>, coeurs: usize, etat: &Arc<Mutex<Value>>) -> Vec<(usize, usize, Result<Value, String>)> {
    let file = Arc::new(Mutex::new(taches));
    let res = Arc::new(Mutex::new(vec![]));
    std::thread::scope(|sc| {
        for _ in 0..coeurs {
            let (file, res) = (file.clone(), res.clone());
            sc.spawn(move || loop {
                let t = file.lock().unwrap().pop();
                let Some((gi, ji, d)) = t else { break };
                let j = &jeux[ji];
                let r = jouer_partie(&j.commande, &j.dossier, &d, j.limite);
                {
                    let mut e = etat.lock().unwrap();
                    let k = if r.is_ok() { "parties" } else { "erreurs" };
                    e[k] = json!(e[k].as_u64().unwrap_or(0) + 1);
                }
                res.lock().unwrap().push((gi, ji, r));
            });
        }
    });
    Arc::try_unwrap(res).unwrap().into_inner().unwrap()
}

fn journal(etat: &Arc<Mutex<Value>>, texte: String) {
    eprintln!("{texte}");
    let mut e = etat.lock().unwrap();
    let j = e["journal"].as_array_mut().unwrap();
    j.push(json!(format!("{} {texte}", now())));
    if j.len() > 200 { j.remove(0); }
}

fn now() -> String {
    let s = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("{:02}:{:02}:{:02} UTC", (s / 3600) % 24, (s / 60) % 60, s % 60)
}

/// Mini serveur HTTP : « / » la page de suivi, « /etat » l'état en JSON.
fn servir(port: u16, etat: Arc<Mutex<Value>>) {
    let ecoute = match TcpListener::bind(("0.0.0.0", port)) {
        Ok(l) => l,
        Err(e) => { eprintln!("(tableau de bord indisponible sur le port {port} : {e})"); return; }
    };
    for flux in ecoute.incoming().flatten() {
        let etat = etat.clone();
        std::thread::spawn(move || {
            let mut flux = flux;
            let mut ligne = String::new();
            if BufReader::new(&flux).read_line(&mut ligne).is_err() { return; }
            let chemin = ligne.split_whitespace().nth(1).unwrap_or("/");
            let (type_, corps) = if chemin.starts_with("/etat") {
                ("application/json", etat.lock().unwrap().to_string())
            } else {
                ("text/html; charset=utf-8", PAGE.to_string())
            };
            let _ = write!(flux, "HTTP/1.1 200 OK\r\nContent-Type: {type_}\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corps}", corps.len());
        });
    }
}
