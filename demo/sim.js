/* sim.js — mini city-builder / stratégie sur hexagones, banc de démonstration de web_ai.
 * Plusieurs dirigeants (personnalités façon Civ 6) construisent, colonisent, commercent et se battent.
 * Toute la logique est ici (aucun affichage) : la page demo/index.html la dessine, sim_cli.js la joue sans affichage. */
(function (racine) {
  'use strict';
  const A = (typeof require !== 'undefined') ? require('../js/web_ai.js') : racine.WebAI;
  const { hex } = A;

  const TERRAINS = { plaine: { cout: 1 }, foret: { cout: 2 }, colline: { cout: 2 }, montagne: { cout: 3 }, eau: { cout: Infinity } };
  const RES = ['nourriture', 'bois', 'pierre', 'or', 'science'];
  // bâtiments posés sur une case du territoire
  const BAT_CASE = {
    ferme: { terrain: ['plaine'], cout: { bois: 10 }, prod: { nourriture: 3 }, tag: 'economie', icone: '🌾' },
    scierie: { terrain: ['foret'], cout: { or: 6 }, prod: { bois: 3 }, tag: 'economie', icone: '🪵' },
    carriere: { terrain: ['colline', 'montagne'], cout: { bois: 12 }, prod: { pierre: 2 }, tag: 'economie', icone: '🪨' },
    mine: { terrain: ['montagne'], cout: { bois: 10, pierre: 6 }, prod: { or: 3 }, tag: 'economie', icone: '⛏️' },
    observatoire: { terrain: ['colline', 'montagne'], cout: { pierre: 15, or: 10 }, prod: { science: 2 }, tag: 'science', icone: '🔭' },
  };
  // bâtiments de ville (un de chaque par ville)
  const BAT_VILLE = {
    maison: { cout: { bois: 15 }, prod: {}, tag: 'economie', popMax: 3 },
    marche: { cout: { bois: 20, pierre: 10 }, prod: { or: 3 }, tag: 'commerce' },
    banque: { cout: { pierre: 25, or: 30 }, prod: { or: 5 }, tag: 'commerce', requiert: 'marche' },
    bibliotheque: { cout: { pierre: 20, or: 20 }, prod: { science: 3 }, tag: 'science' },
    universite: { cout: { pierre: 30, or: 40 }, prod: { science: 5 }, tag: 'science', requiert: 'bibliotheque' },
    caserne: { cout: { bois: 20, pierre: 20 }, prod: { or: -1 }, tag: 'militaire' },
    muraille: { cout: { pierre: 35 }, prod: {}, tag: 'defense', defense: 25 },
  };
  const ARMEE = { cout: { or: 15, nourriture: 10 }, entretien: { or: -1, nourriture: -1 }, force: 10 };
  const COLON = { cout: { nourriture: 25 } };
  const OBJ = { or: 4000, science: 5500 };
  const COULEURS = ['#d9534f', '#3b7dd8', '#e0a526', '#8e44ad', '#16a085', '#e67e22'];
  const NOMS_VILLES = ['Aurel', 'Bérac', 'Cassan', 'Doré', 'Estuaire', 'Faloise', 'Garonde', 'Hautval', 'Isle', 'Jarnac', 'Lirac', 'Marmande', 'Nérac', 'Ornon', 'Pessac', 'Quinsac', 'Rions', 'Sauve', 'Talence', 'Uzeste', 'Vayres', 'Yvrac'];

  const ajouter = (a, b, k = 1) => { for (const r in b) a[r] = (a[r] || 0) + b[r] * k; return a; };
  const abordable = (stocks, cout) => Object.keys(cout).every((r) => (stocks[r] || 0) >= cout[r]);

  // ---------------------------------------------------------------- création
  function creerPartie(opts = {}) {
    const graine = opts.graine ?? 1, alea = A.rng(graine);
    const nb = Math.max(2, Math.min(6, (opts.camps || []).length || opts.nbCamps || 4));
    const R = 8 + nb;
    const cases = new Map();
    // relief : quelques bosses + bruit ; humidité pareil
    const bosses = (n) => Array.from({ length: n }, () => [alea.entier(2 * R) - R, alea.entier(2 * R) - R, 2 + alea() * 4, alea() * 2 - 0.6]);
    const B1 = bosses(10), B2 = bosses(8);
    const champ = (B, q, r) => B.reduce((s, [bq, br, ray, h]) => s + h * Math.max(0, 1 - hex.distance(q, r, bq, br) / ray), 0);
    for (const [q, r] of hex.zone(0, 0, R)) {
      const bord = hex.distance(0, 0, q, r) / R;
      const el = 0.45 + champ(B1, q, r) * 0.35 + (alea() - 0.5) * 0.2 - Math.max(0, bord - 0.85) * 2;
      const hu = 0.5 + champ(B2, q, r) * 0.3 + (alea() - 0.5) * 0.25;
      const t = el < 0.25 ? 'eau' : el > 0.88 ? 'montagne' : el > 0.68 ? 'colline' : hu > 0.62 ? 'foret' : 'plaine';
      cases.set(hex.cle(q, r), { q, r, t, prop: -1, bat: null, ville: null });
    }
    const s = { graine, alea, R, cases, tour: 0, villes: [], unites: [], camps: [], journal: [], fini: null, idSuivant: 1,
      toursMax: opts.toursMax || 200, victoires: opts.victoires || ['domination', 'economique', 'science', 'score'], mctsIter: opts.mctsIter ?? 120 };
    // dirigeants : imposés (camps[i].personnalite/genes) ou tirés au hasard, tous différents si possible
    const cles = Object.keys(A.DIRIGEANTS);
    const melange = cles.slice().sort(() => alea() - 0.5);
    for (let i = 0; i < nb; i++) {
      const c = (opts.camps || [])[i] || {};
      const base = c.personnalite || melange[i % melange.length];
      const d = A.creerDirigeant(base, c.genes ? 0 : 0.1, alea);
      if (c.genes) Object.assign(d.genes, c.genes);
      s.camps.push({ id: i, couleur: COULEURS[i], cle: base, dirigeant: d, nom: d.nom, vivant: true,
        stocks: { nourriture: 30, bois: 30, pierre: 10, or: 20, science: 0 }, agresseurs: {}, famines: 0, faillites: 0,
        objectifs: {}, manque: {}, decisions: [], plan: null, cible: null, mctsDernier: null, traceBT: [], attitudes: {}, capitale: null });
    }
    // capitales éloignées, sur une plaine entourée de terre
    const terre = [...cases.values()].filter((c) => c.t === 'plaine' && hex.voisins(c.q, c.r).every(([a, b]) => { const v = cases.get(hex.cle(a, b)); return v && v.t !== 'eau'; }));
    const choisis = [];
    for (let i = 0; i < nb; i++) {
      let best = null, bv = -1;
      for (const c of terre) {
        const d = choisis.length ? Math.min(...choisis.map((x) => hex.distance(c.q, c.r, x.q, x.r))) : R - hex.distance(0, 0, c.q, c.r) + alea();
        const v = d + alea() * 0.5; if (v > bv) { bv = v; best = c; }
      }
      choisis.push(best); fonderVille(s, s.camps[i], best.q, best.r, true);
    }
    return s;
  }

  function fonderVille(s, camp, q, r, capitale = false) {
    const nom = NOMS_VILLES[(s.villes.length + s.graine) % NOMS_VILLES.length];
    const v = { id: s.idSuivant++, q, r, prop: camp.id, pop: capitale ? 3 : 2, croissance: 0, bats: {}, capitale, fondateur: camp.id, nom, pv: 0 };
    v.pv = pvMax(v); s.villes.push(v);
    const c = s.cases.get(hex.cle(q, r)); c.ville = v.id; c.prop = camp.id;
    for (const [a, b] of hex.zone(q, r, 2)) { const x = s.cases.get(hex.cle(a, b)); if (x && x.prop === -1) x.prop = camp.id; }
    if (capitale) camp.capitale = v.id;
    s.journal.push(`T${s.tour} · ${camp.nom} fonde ${nom}`);
    return v;
  }
  const pvMax = (v) => 10 + v.pop * 3 + (v.bats.muraille ? BAT_VILLE.muraille.defense : 0);
  const caseDe = (s, q, r) => s.cases.get(hex.cle(q, r));
  const villesDe = (s, id) => s.villes.filter((v) => v.prop === id);
  const armeesDe = (s, id) => s.unites.filter((u) => u.prop === id && u.type === 'armee');
  const forceDe = (s, id) => armeesDe(s, id).reduce((x, u) => x + u.force, 0);

  // ---------------------------------------------------------------- économie
  function revenus(s, camp) {
    const r = { nourriture: 0, bois: 0, pierre: 0, or: 0, science: 0 };
    for (const v of villesDe(s, camp.id)) {
      ajouter(r, { nourriture: 2 - v.pop, bois: 1, pierre: 1, or: 1 + Math.floor(v.pop / 2), science: 1 + Math.floor(v.pop / 3) });
      for (const b in v.bats) ajouter(r, BAT_VILLE[b].prod);
    }
    for (const c of s.cases.values()) if (c.prop === camp.id && c.bat) ajouter(r, BAT_CASE[c.bat].prod);
    for (const u of s.unites) if (u.prop === camp.id && u.type === 'armee') ajouter(r, ARMEE.entretien);
    r.or += Math.round(camp.dirigeant.genes.commerce * villesDe(s, camp.id).length); // le goût du commerce rapporte un peu
    return r;
  }

  function score(s, camp) {
    const vs = villesDe(s, camp.id); let bats = 0;
    for (const v of vs) bats += Object.keys(v.bats).length;
    for (const c of s.cases.values()) if (c.prop === camp.id && c.bat) bats++;
    return Math.round(vs.reduce((x, v) => x + v.pop * 5, 0) + vs.length * 25 + camp.stocks.science * 0.3 + camp.stocks.or * 0.1 + bats * 3 + forceDe(s, camp.id) * 0.5);
  }

  // ---------------------------------------------------------------- perception / dirigeant
  function observerVoisins(s, camp) {
    const moi = { armee: forceDe(s, camp.id), or: camp.stocks.or, sci: camp.stocks.science, terr: 0 };
    const terr = {}; for (const c of s.cases.values()) if (c.prop >= 0) terr[c.prop] = (terr[c.prop] || 0) + 1;
    moi.terr = terr[camp.id] || 1;
    const mesVilles = villesDe(s, camp.id);
    return s.camps.filter((c) => c.vivant && c.id !== camp.id).map((c) => {
      const vs = villesDe(s, c.id);
      let dist = 99; for (const a of mesVilles) for (const b of vs) dist = Math.min(dist, hex.distance(a.q, a.r, b.q, b.r));
      return { id: c.id, armee: (forceDe(s, c.id) + 10) / (moi.armee + 10), richesse: (c.stocks.or + 20) / (moi.or + 20),
        science: (c.stocks.science + 20) / (moi.sci + 20), territoire: (terr[c.id] || 1) / moi.terr, distance: dist,
        attaqueMoi: camp.agresseurs[c.id] != null && s.tour - camp.agresseurs[c.id] < 12, estConquerant: c.cle === 'conquerant' };
    });
  }

  function cartesDanger(s) { // une carte de danger par camp : armées ennemies + un peu les villes
    const cartes = s.camps.map(() => new A.CarteInfluence());
    for (const u of s.unites) if (u.type === 'armee') for (const c of s.camps) if (c.id !== u.prop) cartes[c.id].ajouter(u.q, u.r, u.force, 4);
    return cartes;
  }

  function progresVictoire(s, camp) {
    const capitales = s.villes.filter((v) => v.capitale);
    const scores = s.camps.filter((c) => c.vivant).map((c) => score(s, c));
    return {
      domination: capitales.filter((v) => v.prop === camp.id).length / capitales.length,
      economique: camp.stocks.or / OBJ.or, science: camp.stocks.science / OBJ.science,
      score: (score(s, camp) / Math.max(1, ...scores)) * (s.tour / s.toursMax),
    };
  }

  // ---------------------------------------------------------------- IA d'un camp
  function jouerIA(s, camp, danger) {
    const d = camp.dirigeant, g = d.genes, alea = s.alea;
    const voisins = observerVoisins(s, camp);
    const { ajust, attitudes } = A.adapterAuxVoisins(d, voisins);
    camp.attitudes = attitudes;
    const vp = A.prioritesVictoire(d, progresVictoire(s, camp), s.victoires);
    const mesVilles = villesDe(s, camp.id), mesArmees = armeesDe(s, camp.id), maForce = forceDe(s, camp.id);
    const menace = mesVilles.reduce((m, v) => Math.max(m, danger.lire(v.q, v.r)), 0) / (maForce + 15);
    const libres = sitesColonie(s, camp, danger).length;
    // objectifs stratégiques (utility de haut niveau)
    const o = {
      expansion: g.expansion * Math.min(1, libres / 6) * (mesVilles.length < 6 ? 1 : 0.3) + ajust.expansion,
      economie: 0.4 + g.economie + ajust.economie + (vp.economique || 0) + 0.5 * (vp.score || 0),
      science: 0.2 + g.science + ajust.science + 1.5 * (vp.science || 0),
      militaire: 0.1 + g.agressivite + ajust.militaire + 1.5 * (vp.domination || 0),
      defense: g.prudence * Math.min(2, menace) + ajust.defense,
      commerce: 0.2 + g.commerce + (vp.economique || 0),
    };
    camp.objectifs = o;

    // ---- GOAP : campagne militaire si la guerre est une priorité
    camp.plan = null; camp.cible = null;
    const tri = Object.entries(o).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    // garder la même cible tant qu'elle reste ennemie (sinon l'IA change d'avis chaque tour)
    let cible = s.villes.find((v) => v.id === camp.cibleFixe && v.prop !== camp.id);
    if (!cible || s.alea() < 0.03) { cible = choisirCible(s, camp, attitudes); camp.cibleFixe = cible ? cible.id : null; camp.enMarche = null; }
    const casernes = mesVilles.some((v) => v.bats.caserne);
    let boost = {};
    if (cible && (tri.indexOf('militaire') <= 1) && o.militaire > 0.7) {
      const besoin = Math.min(5, Math.ceil((cible.pv + forceEn(s, cible.q, cible.r, cible.prop)) / 10) + 1);
      const rally = mesVilles.reduce((b, v) => (!b || hex.distance(v.q, v.r, cible.q, cible.r) < hex.distance(b.q, b.r, cible.q, cible.r) ? v : b), null);
      const pres = (p) => mesArmees.filter((u) => hex.distance(u.q, u.r, p.q, p.r) <= 2).length;
      const proche = pres(cible) >= Math.min(besoin, mesArmees.length) && mesArmees.length > 0;
      const etat = { caserne: casernes, armees: mesArmees.length, groupe: proche || camp.enMarche === cible.id || pres(rally) >= besoin, proche, prise: false };
      const plan = A.planifierGOAP(etat, (e) => e.prise, [
        { nom: 'construire une caserne', cout: 2, pre: (e) => !e.caserne, eff: (e) => (e.caserne = true, e) },
        { nom: 'recruter', cout: 1, pre: (e) => e.caserne && e.armees < besoin, eff: (e) => (e.armees++, e) },
        { nom: 'rassembler l\'armée', cout: 1, pre: (e) => e.armees >= besoin && !e.groupe, eff: (e) => (e.groupe = true, e) },
        { nom: 'marcher sur ' + cible.nom, cout: 2, pre: (e) => e.groupe && !e.proche, eff: (e) => (e.proche = true, e) },
        { nom: 'assiéger ' + cible.nom, cout: 1, pre: (e) => e.proche, eff: (e) => (e.prise = true, e) },
      ]);
      if (plan && plan.length) {
        camp.plan = plan; camp.cible = cible.id;
        const p = plan[0];
        if (p.startsWith('construire')) boost.caserne = 3;
        else if (p === 'recruter') boost.armee = 3;
        camp.enMarche = p.startsWith('marcher') || p.startsWith('assiéger') ? cible.id : null; // une fois partie, l'armée ne revient pas se rassembler
        const dest = p.startsWith('rassembler') ? rally : (p.startsWith('marcher') || p.startsWith('assiéger')) ? cible : null;
        if (dest) for (const u of mesArmees) u.cible = { q: dest.q, r: dest.r, ville: dest === cible ? cible.id : null };
      }
    }
    if (!camp.plan) { // pas de campagne : garnison dans la ville la plus menacée
      const v = mesVilles.reduce((b, v) => (!b || danger.lire(v.q, v.r) > danger.lire(b.q, b.r) ? v : b), null);
      for (const u of mesArmees) u.cible = v && danger.lire(v.q, v.r) > 5 ? { q: v.q, r: v.r, ville: null } : null;
    }

    // ---- constructions : Utility AI + vérification de l'économie sur 10 tours
    const decisions = []; let nbActions = 0;
    for (let passe = 0; passe < 2; passe++) {
      const rev = revenus(s, camp);
      const cands = candidats(s, camp, o, rev, danger, boost);
      const tries = A.evaluerUtilite(cands, { s, camp });
      const reserve = { nourriture: 4 + 16 * g.prudence, or: 3 + 12 * g.prudence };
      let fait = false;
      for (const t of tries) {
        const a = t.action;
        if (decisions.some((x) => x.nom === a.nom)) continue;
        const ligne = { nom: a.nom, score: t.score, statut: '' };
        if (a.attendre) { ligne.statut = 'épargne'; decisions.push(ligne); break; }
        if (!abordable(camp.stocks, a.cout)) {
          const manque = Object.keys(a.cout).filter((r) => (camp.stocks[r] || 0) < a.cout[r]);
          for (const r of manque) camp.manque[r] = Math.max(camp.manque[r] || 0, t.score); // le tour suivant : produire ce qui manque
          ligne.statut = 'trop cher (' + manque.join(', ') + ')'; if (decisions.length < 12) decisions.push(ligne); continue;
        }
        const p = A.projeterEconomie(camp.stocks, rev, { cout: a.cout, revenus: a.delta }, 10, reserve);
        if (!p.ok) { ligne.statut = `refusé : ${p.pire.res} à ${p.pire.valeur} au tour +${p.pire.tour}`; decisions.push(ligne); continue; }
        a.appliquer(); ajouter(camp.stocks, a.cout, -1);
        ligne.statut = 'choisi'; decisions.push(ligne); fait = true; nbActions++; break;
      }
      if (!fait) break;
    }
    camp.decisions = decisions;
    for (const r in camp.manque) camp.manque[r] *= 0.7; // le besoin s'efface s'il n'est plus ressenti

    // ---- unités : Behavior Tree (+ MCTS pour décider d'attaquer, + formations)
    camp.traceBT = [];
    const groupes = {};
    for (const u of s.unites.filter((u) => u.prop === camp.id)) if (u.cible) { const k = u.cible.q + ',' + u.cible.r; (groupes[k] = groupes[k] || []).push(u); }
    for (const k in groupes) {
      const gr = groupes[k], c = gr[0].cible;
      const cap = Math.floor(alea() * 6);
      const pos = A.formation(c.q, c.r, gr.length, gr.length > 2 ? 'coin' : 'cercle', cap);
      gr.forEach((u, i) => { u.slot = pos[i]; });
    }
    for (const u of s.unites.filter((u) => u.prop === camp.id)) {
      const ctx = { s, camp, u, danger, trace: u === s.unites.find((x) => x.prop === camp.id && x.type === 'armee') ? camp.traceBT : null };
      ARBRE_UNITE(ctx);
    }
  }

  function forceEn(s, q, r, prop) { return s.unites.filter((u) => u.type === 'armee' && u.prop === prop && hex.distance(u.q, u.r, q, r) <= 1).reduce((x, u) => x + u.force, 0); }

  function choisirCible(s, camp, attitudes) {
    const mesVilles = villesDe(s, camp.id); let best = null, bv = -Infinity;
    for (const v of s.villes) if (v.prop !== camp.id) {
      const dist = Math.min(...mesVilles.map((m) => hex.distance(m.q, m.r, v.q, v.r)));
      const val = (v.pop * 2 + (v.capitale ? 10 : 0)) / (v.pv + forceEn(s, v.q, v.r, v.prop) + 5) - dist * 0.08 - (attitudes[v.prop] || 0) * 0.8;
      if (val > bv) { bv = val; best = v; }
    }
    return best;
  }

  function sitesColonie(s, camp, danger) {
    const mes = villesDe(s, camp.id), res = [];
    for (const c of s.cases.values()) {
      if (c.t === 'eau' || c.t === 'montagne' || c.prop !== -1 && c.prop !== camp.id || c.ville || c.bat) continue;
      if (s.villes.some((v) => hex.distance(v.q, v.r, c.q, c.r) < 4)) continue;
      const dMoi = Math.min(...mes.map((v) => hex.distance(v.q, v.r, c.q, c.r)));
      if (dMoi > 7) continue;
      res.push(c);
    }
    return res;
  }

  /* Score d'un emplacement pour la personnalité du camp (terrains aimés, compacité, frontière, sûreté). */
  function noteEmplacement(s, camp, c, danger) {
    const mes = villesDe(s, camp.id), cap = s.villes.find((v) => v.id === camp.capitale) || mes[0];
    const autres = s.villes.filter((v) => v.prop !== camp.id);
    return A.scoreEmplacement(camp.dirigeant, {
      terrain: c.t,
      voisinage: hex.voisins(c.q, c.r).map(([a, b]) => (caseDe(s, a, b) || { t: 'eau' }).t),
      distCoeur: cap ? hex.distance(cap.q, cap.r, c.q, c.r) : 0,
      distFrontiere: autres.length ? Math.min(...autres.map((v) => hex.distance(v.q, v.r, c.q, c.r))) : 10,
      danger: danger.lire(c.q, c.r),
    });
  }

  function candidats(s, camp, o, rev, danger, boost) {
    const g = camp.dirigeant.genes, st = camp.stocks, res = [];
    const besoin = (r) => { const net = rev[r] || 0; return A.borne(net < 0 ? 1 : 1 - (st[r] + net * 8) / (st[r] + net * 8 + 60)); };
    const mesCases = [...s.cases.values()].filter((c) => c.prop === camp.id && !c.ville && !c.bat);
    for (const [nom, b] of Object.entries(BAT_CASE)) {
      const libres = mesCases.filter((c) => b.terrain.includes(c.t)); if (!libres.length) continue;
      let best = null, bv = -1; for (const c of libres) { const v = noteEmplacement(s, camp, c, danger); if (v > bv) { bv = v; best = c; } }
      const r0 = Object.keys(b.prod)[0];
      res.push({ nom: `${nom} (${best.q},${best.r})`, poids: o[b.tag] * (boost[nom] || 1) * (1 + 2 * (camp.manque[r0] || 0)), cout: b.cout, delta: b.prod,
        considerations: [() => besoin(r0), () => 0.4 + 0.6 * bv], appliquer: () => { best.bat = nom; } });
    }
    for (const v of villesDe(s, camp.id)) for (const [nom, b] of Object.entries(BAT_VILLE)) {
      if (v.bats[nom] || (b.requiert && !v.bats[b.requiert])) continue;
      const r0 = Object.keys(b.prod).find((k) => b.prod[k] > 0);
      const plein = v.pop >= popMax(v) ? 1 : 0.2;
      const cons = nom === 'maison' ? [() => plein, () => besoin('bois') < 0.9 ? 0.8 : 0.4]
        : nom === 'caserne' ? [() => 0.5 + 0.5 * (boost.caserne ? 1 : g.agressivite), () => villesDe(s, camp.id).some((x) => x.bats.caserne) ? 0.15 : 0.8]
        : nom === 'muraille' ? [() => A.borne(danger.lire(v.q, v.r) / 20 + g.prudence * 0.3), () => v.capitale ? 0.9 : 0.6]
        : [() => (r0 ? besoin(r0) : 0.5) * 0.5 + 0.5, () => A.borne(v.pop / 6)];
      res.push({ nom: `${nom} à ${v.nom}`, poids: o[b.tag] * (boost[nom] || 1), cout: b.cout, delta: b.prod, considerations: cons, appliquer: () => { v.bats[nom] = true; if (nom === 'muraille') v.pv = pvMax(v); } });
    }
    const caserne = villesDe(s, camp.id).find((v) => v.bats.caserne);
    if (caserne) res.push({ nom: 'recruter une armée', poids: Math.max(o.militaire, o.defense) * (boost.armee || 1), cout: ARMEE.cout, delta: ARMEE.entretien,
      considerations: [() => 1 - A.borne(armeesDe(s, camp.id).length / 8), () => 0.5 + 0.5 * A.borne(Math.max(o.militaire, o.defense) - 0.5)],
      appliquer: () => s.unites.push({ id: s.idSuivant++, type: 'armee', prop: camp.id, q: caserne.q, r: caserne.r, force: ARMEE.force, cible: null }) });
    const vc = villesDe(s, camp.id).filter((v) => v.pop >= 3).sort((a, b) => b.pop - a.pop)[0];
    const enRoute = s.unites.some((u) => u.prop === camp.id && u.type === 'colon');
    if (vc && !enRoute) {
      const sites = sitesColonie(s, camp, danger);
      if (sites.length) {
        let best = null, bv = -1; for (const c of sites) { const v = noteEmplacement(s, camp, c, danger); if (v > bv) { bv = v; best = c; } }
        res.push({ nom: `colon vers (${best.q},${best.r})`, poids: o.expansion, cout: COLON.cout, delta: {},
          considerations: [() => 0.3 + 0.7 * bv, () => A.borne((vc.pop - 2) / 4)],
          appliquer: () => { vc.pop--; s.unites.push({ id: s.idSuivant++, type: 'colon', prop: camp.id, q: vc.q, r: vc.r, cible: { q: best.q, r: best.r } }); } });
      }
    }
    if (villesDe(s, camp.id).some((v) => v.bats.marche)) for (const r of ['bois', 'pierre', 'nourriture']) {
      res.push({ nom: `acheter du ${r}`, poids: o.commerce * (0.3 + 2 * (camp.manque[r] || 0)), cout: { or: 12, [r]: -6 }, delta: {},
        considerations: [() => besoin(r), () => A.borne(st.or / 200)], appliquer: () => {} });
    }
    res.push({ nom: 'épargner', poids: 0.12 + 0.2 * g.prudence, attendre: true, considerations: [() => 1] });
    return res;
  }
  const popMax = (v) => 4 + (v.bats.maison ? BAT_VILLE.maison.popMax : 0) + (v.capitale ? 2 : 0);

  // ---------------------------------------------------------------- unités : arbre de comportement
  const { bt } = A;
  const ennemiAdjacent = (ctx) => {
    const { s, u } = ctx;
    for (const [a, b] of hex.voisins(u.q, u.r)) {
      const e = s.unites.find((x) => x.q === a && x.r === b && x.prop !== u.prop && x.type === 'armee');
      if (e) return (ctx.cibleCombat = { armee: e, q: a, r: b, d: e.force });
      const v = s.villes.find((x) => x.q === a && x.r === b && x.prop !== u.prop);
      if (v && (u.cible && u.cible.ville === v.id || ctx.camp.attitudes[v.prop] < -0.3 || (ctx.camp.agresseurs[v.prop] != null))) return (ctx.cibleCombat = { ville: v, q: a, r: b, d: v.pv });
    }
    return null;
  };
  const JEU_COMBAT = { // MCTS : attaquer encore ou se replier ?
    coups: () => ['attaquer', 'repli'], joueur: () => 0, fini: (e) => e.a <= 0 || e.d <= 0 || e.fuite || e.t >= 5,
    jouer: (e, c, alea) => c === 'repli' ? { ...e, fuite: true } : { ...e, t: e.t + 1, a: e.a - e.d * 0.25 * (0.6 + 0.8 * alea()), d: e.d - e.a * 0.35 * (0.6 + 0.8 * alea()) },
    recompense: (e) => e.d <= 0 ? 1 : e.a <= 0 ? 0 : e.fuite ? 0.4 : e.a / (e.a + e.d),
  };
  const ARBRE_UNITE = bt.selecteur(
    bt.sequence(bt.condition((c) => c.u.type === 'colon', 'colon'), bt.action(actionColon, 'avancer / fonder')),
    bt.sequence(bt.condition((c) => c.u.force < 6 && c.danger.lire(c.u.q, c.u.r) > c.u.force * 2, 'en danger'), bt.action(actionRepli, 'repli vers une ville')),
    bt.sequence(bt.condition(ennemiAdjacent, 'ennemi au contact'), bt.condition(mctsAttaquer, 'MCTS : attaquer ?'), bt.action(actionAttaque, 'attaquer')),
    bt.sequence(bt.condition((c) => !!c.u.cible, 'a une cible'), bt.action((c) => avancer(c.s, c.u, c.u.slot || [c.u.cible.q, c.u.cible.r]), 'avancer en formation')),
    bt.action(() => {}, 'garnison / repos'),
  );
  function mctsAttaquer(ctx) {
    const { s, u, camp, cibleCombat: cc } = ctx;
    // force du groupe : toutes nos armées au contact de la même cible attaquent ensemble
    const a = s.unites.filter((x) => x.type === 'armee' && x.prop === u.prop && hex.distance(x.q, x.r, cc.q, cc.r) <= 1).reduce((t, x) => t + x.force, 0);
    const r = A.mcts(JEU_COMBAT, { a, d: cc.d + (cc.ville ? forceEn(s, cc.q, cc.r, cc.ville.prop) : 0), t: 0 }, s.mctsIter, s.alea);
    camp.mctsDernier = { contre: cc.ville ? cc.ville.nom : 'armée ' + cc.armee.id, stats: r.stats.map((x) => ({ coup: x.coup, valeur: +x.valeur.toFixed(2), visites: x.visites })) };
    return r.coup === 'attaquer';
  }
  function actionAttaque(ctx) {
    const { s, u, cibleCombat: cc } = ctx, alea = s.alea;
    const victime = s.camps[cc.ville ? cc.ville.prop : cc.armee.prop];
    victime.agresseurs[u.prop] = s.tour;
    if (cc.armee) {
      const e = cc.armee; const da = e.force * 0.3 * (0.6 + 0.8 * alea()), de = u.force * 0.35 * (0.6 + 0.8 * alea());
      u.force -= da; e.force -= de;
    } else {
      const v = cc.ville; const da = v.pv * 0.2 * (0.6 + 0.8 * alea()), dv = u.force * 0.45 * (0.6 + 0.8 * alea());
      u.force -= da; v.pv -= dv;
      if (v.pv <= 0 && u.force > 0) capturer(s, v, s.camps[u.prop]);
    }
    s.unites = s.unites.filter((x) => x.type !== 'armee' || x.force > 0.5);
  }
  function capturer(s, v, camp) {
    const ancien = s.camps[v.prop];
    s.journal.push(`T${s.tour} · ${camp.nom} prend ${v.nom} à ${ancien.nom}`);
    for (const [a, b] of hex.zone(v.q, v.r, 2)) { const c = caseDe(s, a, b); if (c && c.prop === ancien.id) c.prop = camp.id; }
    v.prop = camp.id; v.pop = Math.max(1, v.pop - 1); v.pv = pvMax(v) / 2;
    if (!villesDe(s, ancien.id).length) { ancien.vivant = false; s.unites = s.unites.filter((u) => u.prop !== ancien.id); s.journal.push(`T${s.tour} · ${ancien.nom} est éliminé`); }
  }
  function actionRepli(ctx) {
    const { s, u } = ctx; const vs = villesDe(s, u.prop); if (!vs.length) return;
    const v = vs.reduce((b, v) => hex.distance(u.q, u.r, v.q, v.r) < hex.distance(u.q, u.r, b.q, b.r) ? v : b);
    avancer(s, u, [v.q, v.r]);
  }
  function actionColon(ctx) {
    const { s, u, camp } = ctx; const c = caseDe(s, u.cible.q, u.cible.r);
    const valide = c && !c.ville && (c.prop === -1 || c.prop === camp.id) && !s.villes.some((v) => hex.distance(v.q, v.r, c.q, c.r) < 4);
    if (!valide) { const sites = sitesColonie(s, camp, ctx.danger); if (!sites.length) { s.unites = s.unites.filter((x) => x !== u); return; } const n = sites[0]; u.cible = { q: n.q, r: n.r }; }
    if (u.q === u.cible.q && u.r === u.cible.r) { fonderVille(s, camp, u.q, u.r); s.unites = s.unites.filter((x) => x !== u); return; }
    avancer(s, u, [u.cible.q, u.cible.r]);
  }
  function avancer(s, u, but) {
    if (u.q === but[0] && u.r === but[1]) return;
    const bloque = (q, r) => s.unites.some((x) => x !== u && x.q === q && x.r === r && x.prop !== u.prop) || s.villes.some((v) => v.q === q && v.r === r && v.prop !== u.prop);
    const ch = hex.aEtoile([u.q, u.r], but, (a, b) => { const c = caseDe(s, b[0], b[1]); if (!c) return Infinity; if (bloque(b[0], b[1]) && !(b[0] === but[0] && b[1] === but[1])) return Infinity; return TERRAINS[c.t].cout; }, 1500);
    if (!ch) return;
    let pts = 2;
    for (let i = 1; i < ch.length; i++) {
      const [q, r] = ch[i]; if (bloque(q, r)) break;
      const k = TERRAINS[caseDe(s, q, r).t].cout; if (k > pts && i > 1) break; pts -= k; u.q = q; u.r = r; if (pts <= 0) break;
    }
  }

  // ---------------------------------------------------------------- tour
  function jouerTour(s) {
    if (s.fini) return s;
    s.tour++;
    const danger = cartesDanger(s);
    const ordre = s.camps.filter((c) => c.vivant).sort(() => s.alea() - 0.5);
    for (const c of ordre) if (c.vivant) jouerIA(s, c, danger[c.id]);
    for (const c of s.camps) if (c.vivant) {
      const rev = revenus(s, c); ajouter(c.stocks, rev);
      if (c.stocks.nourriture < 0) { c.stocks.nourriture = 0; c.famines++; const v = villesDe(s, c.id).sort((a, b) => b.pop - a.pop)[0]; if (v && v.pop > 1) v.pop--; }
      if (c.stocks.or < 0) { c.stocks.or = 0; c.faillites++; const a = armeesDe(s, c.id)[0]; if (a) s.unites = s.unites.filter((x) => x !== a); }
      for (const v of villesDe(s, c.id)) {
        if (rev.nourriture > 0 && v.pop < popMax(v) && ++v.croissance >= 5) { v.croissance = 0; v.pop++; }
        v.pv = Math.min(pvMax(v), v.pv + 3);
      }
      for (const u of armeesDe(s, c.id)) { const k = caseDe(s, u.q, u.r); if (k.prop === c.id) u.force = Math.min(ARMEE.force, u.force + (k.ville ? 2 : 1)); }
    }
    verifierVictoire(s);
    return s;
  }

  function verifierVictoire(s) {
    const vivants = s.camps.filter((c) => c.vivant);
    const fin = (c, type) => { s.fini = { vainqueur: c ? c.id : -1, type, tour: s.tour }; s.journal.push(`T${s.tour} · VICTOIRE ${type} : ${c ? c.nom : 'personne'}`); };
    const capitales = s.villes.filter((v) => v.capitale);
    if (s.victoires.includes('domination')) for (const c of vivants) if (capitales.every((v) => v.prop === c.id)) return fin(c, 'domination');
    if (vivants.length === 1) return fin(vivants[0], 'domination');
    if (s.victoires.includes('economique')) for (const c of vivants) if (c.stocks.or >= OBJ.or) return fin(c, 'économique');
    if (s.victoires.includes('science')) for (const c of vivants) if (c.stocks.science >= OBJ.science) return fin(c, 'scientifique');
    if (s.tour >= s.toursMax) { const best = vivants.reduce((a, b) => (score(s, b) > score(s, a) ? b : a)); return fin(best, 'score'); }
  }

  /* Partie complète sans affichage — le protocole « ia-match » commun à tous les jeux (voir PROTOCOLE.md). */
  function jouerMatch(demande) {
    const s = creerPartie({ graine: demande.graine, camps: demande.camps, toursMax: demande.tours_max || 150, victoires: demande.victoires, mctsIter: demande.mcts ?? 40 });
    while (!s.fini) jouerTour(s);
    return {
      tours: s.tour, vainqueur: s.fini.vainqueur, victoire: s.fini.type,
      camps: s.camps.map((c) => ({ personnalite: c.cle, score: score(s, c), vivant: c.vivant, villes: villesDe(s, c.id).length, famines: c.famines, faillites: c.faillites })),
    };
  }

  const Sim = { TERRAINS, BAT_CASE, BAT_VILLE, OBJ, creerPartie, jouerTour, jouerMatch, revenus, score, villesDe, forceDe, popMax, pvMax };
  if (typeof module !== 'undefined' && module.exports) module.exports = Sim; else racine.Sim = Sim;
})(typeof globalThis !== 'undefined' ? globalThis : this);
