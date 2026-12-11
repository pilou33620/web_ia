/* web_ai.js — moteur d'IA générique pour jeux de stratégie (hexagones).
 * Briques : hasard reproductible, hexagones + A*, cartes d'influence, Utility AI,
 * dirigeants (personnalités + agendas façon Civ 6), adaptation aux voisins,
 * GOAP, Behavior Trees, MCTS, formations, prévision économique, conditions de victoire,
 * algorithme génétique.
 * Aucune dépendance. Utilisable en <script> (global WebAI) ou en module Node (require). */
(function (racine) {
  'use strict';

  // ---------- Hasard reproductible (xorshift32) ----------
  function rng(graine) {
    let s = (graine >>> 0) || 0x9e3779b9;
    const f = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    f.entier = (n) => Math.floor(f() * n);
    f.choix = (t) => t[Math.floor(f() * t.length)];
    return f;
  }

  // ---------- Tas binaire (file de priorité) ----------
  class Tas {
    constructor() { this.t = []; }
    get taille() { return this.t.length; }
    pousser(p, v) {
      const t = this.t; t.push([p, v]); let i = t.length - 1;
      while (i > 0) { const j = (i - 1) >> 1; if (t[j][0] <= t[i][0]) break; [t[i], t[j]] = [t[j], t[i]]; i = j; }
    }
    extraire() {
      const t = this.t, haut = t[0], bas = t.pop();
      if (t.length) {
        t[0] = bas; let i = 0;
        for (;;) {
          const g = 2 * i + 1, d = g + 1; let m = i;
          if (g < t.length && t[g][0] < t[m][0]) m = g;
          if (d < t.length && t[d][0] < t[m][0]) m = d;
          if (m === i) break; [t[i], t[m]] = [t[m], t[i]]; i = m;
        }
      }
      return haut[1];
    }
  }

  // ---------- Hexagones (coordonnées axiales q,r) ----------
  const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  const hex = {
    DIRS,
    cle: (q, r) => q + ',' + r,
    voisins: (q, r) => DIRS.map(([dq, dr]) => [q + dq, r + dr]),
    distance: (aq, ar, bq, br) => (Math.abs(aq - bq) + Math.abs(ar - br) + Math.abs(aq + ar - bq - br)) / 2,
    anneau(q, r, rayon) { // cases à distance exacte `rayon`
      if (rayon === 0) return [[q, r]];
      const res = []; let cq = q + DIRS[4][0] * rayon, cr = r + DIRS[4][1] * rayon;
      for (let i = 0; i < 6; i++) for (let j = 0; j < rayon; j++) { res.push([cq, cr]); cq += DIRS[i][0]; cr += DIRS[i][1]; }
      return res;
    },
    zone(q, r, rayon) { const res = []; for (let k = 0; k <= rayon; k++) res.push(...hex.anneau(q, r, k)); return res; },
    /* A* : cout(de, vers) renvoie un coût > 0 ou Infinity (infranchissable). Renvoie [[q,r],...] ou null. */
    aEtoile(depart, but, cout, maxNoeuds = 5000) {
      const [bq, br] = but, kb = hex.cle(bq, br);
      const ouvert = new Tas(), g = new Map(), parent = new Map();
      const k0 = hex.cle(depart[0], depart[1]);
      g.set(k0, 0); ouvert.pousser(0, depart);
      let n = 0;
      while (ouvert.taille && n++ < maxNoeuds) {
        const c = ouvert.extraire(), kc = hex.cle(c[0], c[1]);
        if (kc === kb) { const ch = [c]; let k = kc; while (parent.has(k)) { const p = parent.get(k); ch.push(p); k = hex.cle(p[0], p[1]); } return ch.reverse(); }
        for (const v of hex.voisins(c[0], c[1])) {
          const cv = cout(c, v); if (!isFinite(cv)) continue;
          const kv = hex.cle(v[0], v[1]), ng = g.get(kc) + cv;
          if (ng < (g.has(kv) ? g.get(kv) : Infinity)) { g.set(kv, ng); parent.set(kv, c); ouvert.pousser(ng + hex.distance(v[0], v[1], bq, br), v); }
        }
      }
      return null;
    },
  };

  // ---------- Carte d'influence (danger, valeur, contrôle...) ----------
  class CarteInfluence {
    constructor() { this.v = new Map(); }
    effacer() { this.v.clear(); }
    /* Propage `valeur` autour de (q,r) : décroissance linéaire jusqu'à `rayon`. */
    ajouter(q, r, valeur, rayon) {
      for (let k = 0; k <= rayon; k++) {
        const f = valeur * (1 - k / (rayon + 1));
        for (const [a, b] of hex.anneau(q, r, k)) { const c = hex.cle(a, b); this.v.set(c, (this.v.get(c) || 0) + f); }
      }
    }
    lire(q, r) { return this.v.get(hex.cle(q, r)) || 0; }
  }

  // ---------- Utility AI ----------
  const courbes = {
    lineaire: (x) => x,
    inverse: (x) => 1 - x,
    carre: (x) => x * x,
    racine: (x) => Math.sqrt(x),
    logistique: (x, pente = 10, milieu = 0.5) => 1 / (1 + Math.exp(-pente * (x - milieu))),
  };
  const borne = (x) => Math.max(0, Math.min(1, x));
  /* actions : [{nom, poids, considerations:[(ctx)=>0..1], ...}]. Produit compensé (méthode Dave Mark)
   * pour ne pas écraser les actions qui ont beaucoup de considérations. Renvoie la liste triée. */
  function evaluerUtilite(actions, ctx) {
    const res = actions.map((a) => {
      const cs = a.considerations || [];
      let s = 1; const detail = [];
      for (const c of cs) { const v = borne(c(ctx)); detail.push(v); s *= v; }
      if (cs.length > 1) { const mod = 1 - 1 / cs.length; s = s + (1 - s) * mod * s; } // compensation
      return { action: a, score: s * (a.poids == null ? 1 : a.poids), detail };
    });
    return res.sort((x, y) => y.score - x.score);
  }

  // ---------- Dirigeants : personnalités + agendas (façon Civ 6) ----------
  // Gènes (0..1) : agressivite, expansion, economie, science, prudence, commerce
  const GENES = ['agressivite', 'expansion', 'economie', 'science', 'prudence', 'commerce'];
  /* Chaque dirigeant : gènes + agenda (ce qu'il aime / déteste chez ses voisins)
   * + préférences de placement (terrains, distance au cœur, proximité des frontières). */
  const DIRIGEANTS = {
    conquerant: {
      nom: 'Le Conquérant', genes: { agressivite: 0.9, expansion: 0.6, economie: 0.4, science: 0.2, prudence: 0.25, commerce: 0.2 },
      agenda: { nom: 'Loi du plus fort', aime: 'armee_forte', deteste: 'voisin_faible' },
      placement: { terrains: { plaine: 1, colline: 0.8 }, versFrontiere: 0.8, compacite: 0.2 },
    },
    batisseur: {
      nom: 'La Bâtisseuse', genes: { agressivite: 0.2, expansion: 0.4, economie: 0.9, science: 0.4, prudence: 0.7, commerce: 0.4 },
      agenda: { nom: 'Cité parfaite', aime: 'paix', deteste: 'armee_proche' },
      placement: { terrains: { plaine: 1, foret: 0.7, colline: 0.6 }, versFrontiere: 0, compacite: 0.9 },
    },
    marchand: {
      nom: 'Le Marchand', genes: { agressivite: 0.15, expansion: 0.6, economie: 0.7, science: 0.3, prudence: 0.5, commerce: 0.95 },
      agenda: { nom: 'Routes de l\'or', aime: 'riche', deteste: 'guerre_contre_moi' },
      placement: { terrains: { plaine: 0.8, montagne: 0.9, eau: 1 }, versFrontiere: 0.3, compacite: 0.4 },
    },
    savant: {
      nom: 'La Savante', genes: { agressivite: 0.1, expansion: 0.35, economie: 0.5, science: 0.95, prudence: 0.6, commerce: 0.4 },
      agenda: { nom: 'Lumières', aime: 'savant', deteste: 'conquerant' },
      placement: { terrains: { colline: 1, montagne: 0.9, plaine: 0.6 }, versFrontiere: 0, compacite: 0.7 },
    },
    colon: {
      nom: 'Le Pionnier', genes: { agressivite: 0.35, expansion: 0.95, economie: 0.6, science: 0.3, prudence: 0.4, commerce: 0.5 },
      agenda: { nom: 'Nouvelle frontière', aime: 'petit', deteste: 'grand_territoire' },
      placement: { terrains: { plaine: 1, foret: 0.8 }, versFrontiere: 0.6, compacite: 0.1 },
    },
    prudent: {
      nom: 'Le Gardien', genes: { agressivite: 0.3, expansion: 0.3, economie: 0.6, science: 0.5, prudence: 0.95, commerce: 0.3 },
      agenda: { nom: 'Forteresse', aime: 'paix', deteste: 'armee_proche' },
      placement: { terrains: { colline: 1, montagne: 0.7, plaine: 0.7 }, versFrontiere: 0, compacite: 1 },
    },
  };
  function creerDirigeant(base, variation = 0, alea = Math.random) {
    const d = typeof base === 'string' ? DIRIGEANTS[base] : base;
    const genes = {};
    for (const g of GENES) genes[g] = borne((d.genes[g] ?? 0.5) + (alea() * 2 - 1) * variation);
    return { ...d, genes, placement: d.placement || { terrains: {}, versFrontiere: 0.3, compacite: 0.5 } };
  }

  /* Adaptation aux voisins : chaque voisin observé {id, armee, richesse, science, territoire, distance, attaqueMoi, estConquerant}
   * (valeurs relatives à moi : ratio voisin / moi). Renvoie des bonus de priorités + l'attitude envers chacun. */
  function adapterAuxVoisins(dirigeant, voisins) {
    const g = dirigeant.genes, ajust = { militaire: 0, defense: 0, economie: 0, science: 0, expansion: 0 }, attitudes = {};
    for (const v of voisins) {
      const proche = borne(1 - v.distance / 12);
      // Réflexes communs à tous les dirigeants (pondérés par leurs gènes)
      if (v.armee > 1.2) ajust.defense += proche * (v.armee - 1) * (0.5 + g.prudence);             // voisin menaçant → se protéger
      if (v.armee < 0.6) ajust.militaire += proche * (0.6 - v.armee) * 2 * g.agressivite;          // voisin faible → opportunisme
      if (v.richesse > 1.3) ajust.economie += 0.3 * (v.richesse - 1) * (1 - g.agressivite);        // course à la richesse
      if (v.science > 1.3) ajust.science += 0.3 * (v.science - 1) * g.science;                      // course aux sciences
      if (v.territoire > 1.3) ajust.expansion += 0.4 * g.expansion;                                 // ne pas se laisser enfermer
      if (v.attaqueMoi) { ajust.defense += 0.6; ajust.militaire += 0.4 * (g.agressivite + 0.3); }
      // Agenda : sympathie / hostilité envers ce voisin
      const a = dirigeant.agenda || {}; let rel = 0;
      const test = { armee_forte: v.armee > 1.1, voisin_faible: v.armee < 0.7, paix: !v.attaqueMoi && v.armee < 1, armee_proche: v.armee > 1 && proche > 0.4,
        riche: v.richesse > 1.1, guerre_contre_moi: v.attaqueMoi, savant: v.science > 1.1, conquerant: v.estConquerant, petit: v.territoire < 0.9, grand_territoire: v.territoire > 1.2 };
      if (test[a.aime]) rel += 0.5; if (test[a.deteste]) rel -= 0.7; if (v.attaqueMoi) rel -= 0.5;
      attitudes[v.id] = Math.max(-1, Math.min(1, rel));
      if (attitudes[v.id] < -0.4) ajust.militaire += 0.3 * proche * (0.4 + g.agressivite);         // hostilité → préparation
    }
    for (const k in ajust) ajust[k] = Math.min(1.5, ajust[k]);
    return { ajust, attitudes };
  }

  /* Score d'un emplacement selon la personnalité. ctx = {terrain, voisinage:[terrains], distCoeur, distFrontiere, danger} */
  function scoreEmplacement(dirigeant, ctx) {
    const p = dirigeant.placement, t = p.terrains || {};
    const sol = ctx.voisinage.reduce((s, x) => s + (t[x] || 0.2), t[ctx.terrain] || 0.2) / (ctx.voisinage.length + 1);
    const compact = 1 - borne(ctx.distCoeur / 8);
    const frontiere = 1 - borne(ctx.distFrontiere / 8);
    const surete = 1 - borne(ctx.danger / 30) * dirigeant.genes.prudence;
    return sol * (0.5 + 0.5 * (p.compacite * compact + (1 - p.compacite))) * (0.6 + 0.4 * (p.versFrontiere * frontiere + (1 - p.versFrontiere) * (1 - frontiere))) * surete;
  }

  // ---------- GOAP (planification par objectifs) ----------
  /* actions : [{nom, cout, pre:(etat)=>bool, eff:(etat)=>nouvelEtat}], but:(etat)=>bool. Dijkstra/A* sur les états. */
  function planifierGOAP(etat, but, actions, maxProfondeur = 8, maxNoeuds = 3000) {
    const tas = new Tas(); tas.pousser(0, { etat, plan: [], cout: 0 });
    const vus = new Set(); let n = 0;
    while (tas.taille && n++ < maxNoeuds) {
      const c = tas.extraire();
      if (but(c.etat)) return c.plan;
      const k = JSON.stringify(c.etat); if (vus.has(k)) continue; vus.add(k);
      if (c.plan.length >= maxProfondeur) continue;
      for (const a of actions) if (a.pre(c.etat)) {
        const cout = c.cout + (a.cout || 1);
        tas.pousser(cout, { etat: a.eff({ ...c.etat }), plan: [...c.plan, a.nom], cout });
      }
    }
    return null;
  }

  // ---------- Behavior Trees ----------
  const SUCCES = 'succes', ECHEC = 'echec', EN_COURS = 'en_cours';
  const bt = {
    SUCCES, ECHEC, EN_COURS,
    sequence: (...enf) => (ctx) => { for (const e of enf) { const r = e(ctx); if (r !== SUCCES) return r; } return SUCCES; },
    selecteur: (...enf) => (ctx) => { for (const e of enf) { const r = e(ctx); if (r !== ECHEC) return r; } return ECHEC; },
    condition: (f, nom) => (ctx) => { const ok = !!f(ctx); if (ctx.trace && nom) ctx.trace.push((ok ? '✓ ' : '✗ ') + nom); return ok ? SUCCES : ECHEC; },
    action: (f, nom) => (ctx) => { const r = f(ctx); if (ctx.trace && nom) ctx.trace.push('→ ' + nom); return r || SUCCES; },
    inverseur: (e) => (ctx) => { const r = e(ctx); return r === SUCCES ? ECHEC : r === ECHEC ? SUCCES : r; },
  };

  // ---------- MCTS (UCT) ----------
  /* jeu : {coups(s), jouer(s,coup,alea)->s', fini(s), recompense(s, joueur)->0..1, joueur(s)} */
  function mcts(jeu, etat, iterations, alea = Math.random, c = 1.4, maxRollout = 50) {
    const racineN = { s: etat, coup: null, parent: null, enfants: [], restants: jeu.coups(etat).slice(), n: 0, w: 0 };
    for (let i = 0; i < iterations; i++) {
      let nd = racineN;
      while (!nd.restants.length && nd.enfants.length) { // sélection
        let best = null, bv = -Infinity;
        for (const e of nd.enfants) { const v = e.w / e.n + c * Math.sqrt(Math.log(nd.n) / e.n); if (v > bv) { bv = v; best = e; } }
        nd = best;
      }
      if (nd.restants.length && !jeu.fini(nd.s)) { // expansion
        const coup = nd.restants.splice(Math.floor(alea() * nd.restants.length), 1)[0];
        const s2 = jeu.jouer(nd.s, coup, alea);
        const enf = { s: s2, coup, parent: nd, enfants: [], restants: jeu.fini(s2) ? [] : jeu.coups(s2).slice(), n: 0, w: 0 };
        nd.enfants.push(enf); nd = enf;
      }
      let s = nd.s, k = 0; // simulation aléatoire
      while (!jeu.fini(s) && k++ < maxRollout) { const cs = jeu.coups(s); s = jeu.jouer(s, cs[Math.floor(alea() * cs.length)], alea); }
      for (let x = nd; x; x = x.parent) { // rétro-propagation (récompense du point de vue de celui qui a joué le coup)
        x.n++; if (x.parent) x.w += jeu.recompense(s, jeu.joueur(x.parent.s));
      }
    }
    const stats = racineN.enfants.map((e) => ({ coup: e.coup, visites: e.n, valeur: e.n ? e.w / e.n : 0 })).sort((a, b) => b.visites - a.visites);
    return { coup: stats.length ? stats[0].coup : null, stats };
  }

  // ---------- Formations ----------
  /* Positions (q,r) pour `n` unités autour d'un chef, de face vers `cap` (direction 0..5) : ligne, coin, cercle. */
  function formation(q, r, n, type = 'cercle', cap = 0) {
    const res = [[q, r]];
    if (type === 'ligne') {
      const g = DIRS[(cap + 2) % 6], d = DIRS[(cap + 5) % 6];
      for (let i = 1; res.length < n; i++) { res.push([q + g[0] * i, r + g[1] * i]); if (res.length < n) res.push([q + d[0] * i, r + d[1] * i]); }
    } else if (type === 'coin') {
      const g = DIRS[(cap + 2) % 6], d = DIRS[(cap + 4) % 6]; // pointe vers l'avant, ailes en arrière
      for (let i = 1; res.length < n; i++) { res.push([q + g[0] * i, r + g[1] * i]); if (res.length < n) res.push([q + d[0] * i, r + d[1] * i]); }
    } else {
      for (let k = 1; res.length < n; k++) for (const p of hex.anneau(q, r, k)) { if (res.length >= n) break; res.push(p); }
    }
    return res.slice(0, n);
  }

  // ---------- Prévision économique (éviter de se mettre en difficulté) ----------
  /* stocks {res:val}, revenus {res:net/tour}, changement {cout:{}, revenus:{}, delai}, tours, reserve {res:min}.
   * Projection linéaire tour par tour. Renvoie {ok, pire:{res, tour, valeur}}. */
  function projeterEconomie(stocks, revenus, changement = {}, tours = 10, reserve = {}) {
    const s = { ...stocks }; const cout = changement.cout || {}, plus = changement.revenus || {}, delai = changement.delai || 0;
    for (const k in cout) s[k] = (s[k] || 0) - cout[k];
    let pire = null;
    const verif = (t) => { for (const k in s) { const marge = s[k] - (reserve[k] || 0); if (marge < 0 && (!pire || marge < pire.marge)) pire = { res: k, tour: t, valeur: Math.round(s[k]), marge }; } };
    verif(0);
    for (let t = 1; t <= tours; t++) {
      const cles = new Set([...Object.keys(revenus), ...Object.keys(plus)]);
      for (const k of cles) s[k] = (s[k] || 0) + (revenus[k] || 0) + (t > delai ? (plus[k] || 0) : 0);
      verif(t);
    }
    return { ok: !pire, pire, final: s };
  }

  // ---------- Conditions de victoire ----------
  /* progres : {domination:0..1, economique:0..1, science:0..1, score:0..1}, actives : [noms].
   * Renvoie la priorité de chaque voie : on mise sur la plus avancée, pondérée par la personnalité. */
  const AFFINITE_VICTOIRE = { domination: 'agressivite', economique: 'commerce', science: 'science', score: 'economie' };
  function prioritesVictoire(dirigeant, progres, actives) {
    const res = {}; let somme = 0;
    for (const v of actives) { const x = (0.3 + (progres[v] || 0)) * (0.3 + dirigeant.genes[AFFINITE_VICTOIRE[v]]); res[v] = x; somme += x; }
    for (const v in res) res[v] /= somme || 1;
    return res;
  }

  // ---------- Algorithme génétique ----------
  /* Évolue des génomes {gene:0..1}. fitness(genes, alea) -> nombre (peut être lourde : jouer une partie).
   * Version pas-à-pas : creerEvolution(...).etape() une génération à la fois (pour ne pas figer l'interface). */
  function creerEvolution({ taille = 10, mutation = 0.15, elite = 2, graine = 1, fitness, initiaux = [] }) {
    const alea = rng(graine);
    const aleaGenes = () => { const g = {}; for (const k of GENES) g[k] = alea(); return g; };
    let pop = initiaux.map((g) => ({ ...g })); while (pop.length < taille) pop.push(aleaGenes());
    let generation = 0; const historique = [];
    const tournoi = (notes) => { const a = alea.choix(notes), b = alea.choix(notes); return a.f > b.f ? a : b; };
    return {
      etape() {
        const notes = pop.map((g) => ({ g, f: fitness(g, rng(alea.entier(1e9))) })).sort((a, b) => b.f - a.f);
        historique.push({ generation, meilleur: notes[0].f, moyenne: notes.reduce((s, x) => s + x.f, 0) / notes.length, genes: notes[0].g });
        const suivants = notes.slice(0, elite).map((x) => x.g);
        while (suivants.length < taille) {
          const p1 = tournoi(notes).g, p2 = tournoi(notes).g, e = {};
          for (const k of GENES) {
            e[k] = alea() < 0.5 ? p1[k] : p2[k];                             // croisement uniforme
            if (alea() < mutation) e[k] = borne(e[k] + (alea() * 2 - 1) * 0.3); // mutation
          }
          suivants.push(e);
        }
        pop = suivants; generation++;
        return historique[historique.length - 1];
      },
      get historique() { return historique; },
      get meilleur() { return historique.length ? historique.reduce((a, b) => (b.meilleur > a.meilleur ? b : a)).genes : pop[0]; },
    };
  }


  // ---------- Cerveau universel : le même pour tous les jeux ----------
  /* Le jeu (son « adaptateur ») décrit la situation et les actions possibles dans un vocabulaire commun ;
   * le cerveau décide selon la personnalité, les voisins, la voie de victoire et la prévision économique.
   *
   * obs = { stocks:{res}, revenus:{res net/tour}, besoins:{res|clé: 0..1}, voisins:[Voisin], progres:{voie:0..1},
   *         menace:0..2, espace:0..1, reserve:{res:min}, budget:nb d'actions, seuil:score minimal, bonus:{tag:+x} }
   * actions = [{ nom, tags:['economie'|'science'|'militaire'|'defense'|'expansion'|'commerce'|'bonheur'|'infrastructure'|…],
   *              cout:{res}, delta:{res/tour}, valeur:0..1 (qualité locale : emplacement, goût du profil…),
   *              urgence:0..1 (besoin vital), executer:()=> un texte non vide si le jeu refuse, sinon réussi }]
   * Renvoie { objectifs, attitudes, decisions:[{nom, score, statut}], faites, manque:{res: force du vœu bloqué} }. */
  function objectifsDe(d, obs) {
    const g = d.genes, { ajust, attitudes } = adapterAuxVoisins(d, obs.voisins || []);
    const voies = Object.keys(obs.progres || {});
    const vp = voies.length ? prioritesVictoire(d, obs.progres, voies) : {};
    const o = {
      economie: 0.4 + g.economie + ajust.economie + (vp.economique || 0) + 0.5 * (vp.score || 0),
      science: 0.2 + g.science + ajust.science + 1.5 * (vp.science || 0),
      militaire: 0.1 + g.agressivite + ajust.militaire + 1.5 * (vp.domination || 0),
      defense: 0.15 + g.prudence * Math.min(2, obs.menace || 0) + ajust.defense,
      expansion: g.expansion * (obs.espace ?? 1) + ajust.expansion,
      commerce: 0.2 + g.commerce + (vp.economique || 0),
      bonheur: 0.3 + 0.4 * g.prudence + 0.3 * g.economie,
      infrastructure: 0.6 + 0.4 * g.prudence,
    };
    for (const k in obs.bonus || {}) o[k] = (o[k] ?? 0.5) + obs.bonus[k];
    return { o, attitudes };
  }
  function deciderTour(dirigeant, obs, actions, opts = {}) {
    const g = dirigeant.genes, { o, attitudes } = objectifsDe(dirigeant, obs);
    const stocks = { ...(obs.stocks || {}) }, revenus = { ...(obs.revenus || {}) }, besoins = obs.besoins || {};
    const reserve = {}; for (const k in obs.reserve || {}) reserve[k] = obs.reserve[k] * (0.5 + g.prudence);
    const max = Math.max(...Object.values(o), 1e-9); // priorités relatives : la personnalité départage, l'urgence vitale passe devant
    const poidsDe = (a) => { const t = a.tags && a.tags.length ? a.tags : ['economie']; return 0.4 + Math.max(...t.map((x) => (o[x] ?? 0.5) / max)) + 2.5 * (a.urgence || 0); };
    const besoinProduit = (a) => { const p = Object.keys(a.delta || {}).filter((r) => a.delta[r] > 0); return p.length ? Math.max(...p.map((r) => besoins[r] ?? 0.3)) : 0.3; };
    const cands = actions.map((a) => ({ ...a, poids: poidsDe(a),
      considerations: [() => 0.3 + 0.7 * borne(a.valeur ?? 0.5), () => 0.4 + 0.6 * Math.max(besoinProduit(a), a.urgence || 0)] }));
    const tries = evaluerUtilite(cands, {});
    const decisions = [], budget = obs.budget ?? 1, horizon = opts.horizon ?? 10, manque = {}, garde = new Set();
    let faites = 0;
    for (const t of tries) {
      if (faites >= budget) break;
      if (t.score < (obs.seuil || 0)) break; // le reste ne vaut pas la dépense ce tour-ci
      const a = t.action, ligne = { nom: a.nom, score: t.score, statut: '' }; decisions.push(ligne);
      const cout = a.cout || {}, manquants = Object.keys(cout).filter((r) => cout[r] > 0 && (stocks[r] ?? 0) < cout[r]);
      if (manquants.length) { // on garde ces ressources pour ce vœu plus fort (au plus 2 vœux en attente)
        for (const r of manquants) manque[r] = Math.max(manque[r] || 0, t.score);
        if (garde.size < 2 * Object.keys(stocks).length) manquants.forEach((r) => garde.add(r));
        ligne.statut = 'épargne pour (' + manquants.join(', ') + ')'; continue;
      }
      const gardees = Object.keys(cout).filter((r) => cout[r] > 0 && garde.has(r));
      if (gardees.length) { ligne.statut = 'attend (' + gardees.join(', ') + ' gardé)'; continue; }
      const p = projeterEconomie(stocks, revenus, { cout, revenus: a.delta }, horizon, reserve);
      if (!p.ok && p.pire.tour === 0) { // payable, mais on passerait sous la réserve dès maintenant : on épargne pour lui plutôt que de dépenser ailleurs
        manque[p.pire.res] = Math.max(manque[p.pire.res] || 0, t.score); garde.add(p.pire.res);
        ligne.statut = `épargne pour (${p.pire.res} sous la réserve)`; continue;
      }
      if (!p.ok) { ligne.statut = `refusé : ${p.pire.res} à ${p.pire.valeur} au tour +${p.pire.tour}`; continue; }
      const r = a.executer ? a.executer() : '';
      if (typeof r === 'string' && r) { ligne.statut = 'impossible : ' + r; continue; } // un texte = l'erreur du jeu
      for (const k in cout) stocks[k] = (stocks[k] ?? 0) - cout[k];
      for (const k in a.delta || {}) revenus[k] = (revenus[k] ?? 0) + a.delta[k];
      ligne.statut = 'choisi'; faites++;
    }
    return { objectifs: o, attitudes, decisions, faites, manque };
  }

  // ---------- IA militaire : état-major à campagnes multiples ----------
  /* L'état-major choisit des CAMPAGNES (stratégies), leur affecte des armées et donne un ordre à chaque armée.
   * mode 'plusieurs' : plusieurs campagnes en même temps (fronts multiples) ; mode 'une' : une seule campagne offensive
   * à la fois (la défense d'une ville menacée reste toujours permise, sinon l'IA perdrait ses villes).
   *
   * situation = { moi, armees:[{id,q,r,force}], ennemis:[{id,camp,q,r,force}], villes:[{id,camp,q,r,defense,valeur,capitale}],
   *               ciblesEco:[{q,r,camp,valeur}] (bâtiments à piller), escortes:[{id,q,r,vers:[q,r]}] (colons…),
   *               danger:(q,r)=>force ennemie proche, attitudes:{camp:-1..1}, enGuerre:[camps] (vide = tous), bonus:{type:+x} }
   * planifier() renvoie { campagnes, ordres:{idArmee:{ordre, cible:[q,r], slot:[q,r], campagne, ville?}}, recruter, journal }.
   * ordre : 'rassembler' | 'marcher' | 'attaquer' | 'assieger' | 'piller' | 'tenir' | 'escorter' | 'reserve'. */
  const STRATEGIES = {
    defense: { nom: 'Défense', gene: (g) => 0.5 + g.prudence, offensive: false },
    contre: { nom: 'Contre-attaque', gene: (g) => (g.agressivite + g.prudence) / 2 + 0.2, offensive: false },
    escorte: { nom: 'Escorte', gene: (g) => 0.3 + g.expansion * 0.7, offensive: false },
    assaut: { nom: 'Assaut', gene: (g) => g.agressivite, offensive: true },
    siege: { nom: 'Siège', gene: (g) => (g.agressivite + g.prudence) / 2, offensive: true },
    raid: { nom: 'Raid', gene: (g) => g.agressivite * (1 - g.economie / 2) + 0.1, offensive: true },
    diversion: { nom: 'Diversion', gene: (g) => g.agressivite * 0.6, offensive: true },
  };
  function creerEtatMajor(opts = {}) {
    const em = { mode: opts.mode || 'plusieurs', maxCampagnes: opts.maxCampagnes || 4, campagnes: [], suivant: 1 };
    em.planifier = (d, sit) => planifierMilitaire(em, d, sit);
    return em;
  }
  function planifierMilitaire(em, d, sit) {
    const g = d.genes, dist = (a, b) => hex.distance(a.q, a.r, b.q, b.r), journal = [];
    const enGuerre = (c) => c !== sit.moi && (!sit.enGuerre || !sit.enGuerre.length || sit.enGuerre.includes(c));
    const hostil = (c) => 1 - 0.5 * (sit.attitudes?.[c] ?? 0); // un voisin détesté est une cible plus probable
    const danger = sit.danger || (() => 0);
    const mesVilles = sit.villes.filter((v) => v.camp === sit.moi), forceTot = sit.armees.reduce((t, a) => t + a.force, 0) || 1;
    const proche = (p, liste) => liste.reduce((b, x) => (!b || dist(x, p) < dist(b, p) ? x : b), null);
    const forceEnnemieAutour = (p, r = 2) => sit.ennemis.filter((e) => enGuerre(e.camp) && dist(e, p) <= r).reduce((t, e) => t + e.force, 0);
    // 1. les campagnes possibles
    const cands = [];
    for (const v of mesVilles) { const dg = danger(v.q, v.r); if (dg > 2) cands.push({ type: 'defense', cle: 'def' + v.id, objectif: { q: v.q, r: v.r, ville: v.id }, besoin: dg * 1.1, valeur: borne(dg / (forceTot + 5)) * (v.capitale ? 1.5 : 1) }); }
    for (const e of sit.ennemis) if (enGuerre(e.camp)) {
      const v = proche(e, mesVilles); if (!v || dist(e, v) > 4) continue;
      cands.push({ type: 'contre', cle: 'contre' + e.id, objectif: { q: e.q, r: e.r, armee: e.id }, besoin: e.force * 1.3, valeur: borne(e.force / 20) * (1 - dist(e, v) / 6) });
    }
    for (const x of sit.escortes || []) if (danger(x.vers[0], x.vers[1]) + danger(x.q, x.r) > 3) cands.push({ type: 'escorte', cle: 'esc' + x.id, objectif: { q: x.q, r: x.r, escorte: x.id }, besoin: 10, valeur: 0.6 });
    for (const v of sit.villes) if (enGuerre(v.camp)) {
      const depart = proche(v, mesVilles); if (!depart) continue;
      const def = v.defense + forceEnnemieAutour(v, 1), loin = dist(depart, v);
      const val = borne((v.valeur || 1) / 10) * (v.capitale ? 1.4 : 1) * hostil(v.camp) * Math.max(0.2, 1 - loin / 14);
      cands.push({ type: 'assaut', cle: 'as' + v.id, objectif: { q: v.q, r: v.r, ville: v.id }, besoin: def * 1.4, valeur: val * borne(forceTot / (def * 1.4)) });
      cands.push({ type: 'siege', cle: 'si' + v.id, objectif: { q: v.q, r: v.r, ville: v.id }, besoin: Math.min(def, 30), valeur: val * 0.8 * (def > forceTot ? 1 : 0.5) });
    }
    for (const c of sit.ciblesEco || []) if (enGuerre(c.camp)) {
      const dg = forceEnnemieAutour(c, 2); const depart = proche(c, mesVilles); if (!depart || dist(depart, c) > 9) continue;
      cands.push({ type: 'raid', cle: 'raid' + c.q + ',' + c.r, objectif: { q: c.q, r: c.r }, besoin: 8 + dg, valeur: borne((c.valeur || 3) / 4) * (1 - borne(dg / 15)) * (1 - dist(depart, c) / 12) });
    }
    // 2. le score de chaque stratégie (personnalité × situation × bonus de victoire), avec inertie pour les campagnes en cours
    const enCours = new Map(em.campagnes.map((c) => [c.cle, c]));
    for (const c of cands) {
      c.score = c.valeur * STRATEGIES[c.type].gene(g) * (1 + (sit.bonus?.[c.type] || 0)) * (enCours.has(c.cle) ? 1.3 : 1);
      if (c.type === 'defense') c.score *= 2; // une ville menacée passe en premier
    }
    // diversion : seulement à plusieurs campagnes, pour soutenir le meilleur assaut (une autre ville du même ennemi)
    const tri = cands.filter((c) => c.score > 0.03).sort((a, b) => b.score - a.score);
    const meilleurAssaut = tri.find((c) => c.type === 'assaut' || c.type === 'siege');
    if (em.mode === 'plusieurs' && meilleurAssaut) {
      const camp = sit.villes.find((v) => v.id === meilleurAssaut.objectif.ville)?.camp;
      const autre = tri.find((c) => c.type === 'assaut' && c !== meilleurAssaut && sit.villes.find((v) => v.id === c.objectif.ville)?.camp === camp);
      if (autre) tri.splice(tri.indexOf(meilleurAssaut) + 1, 0, { ...autre, type: 'diversion', cle: 'div' + autre.objectif.ville, besoin: 10, score: meilleurAssaut.score * STRATEGIES.diversion.gene(g) });
    }
    // 3. choisir les campagnes : 'une' = une seule offensive (+ la défense) ; 'plusieurs' = jusqu'à maxCampagnes
    const choisies = []; let offensives = 0;
    for (const c of tri) {
      if (choisies.length >= em.maxCampagnes) break;
      if (STRATEGIES[c.type].offensive) { if (em.mode === 'une' && offensives >= 1) continue; if (choisies.some((x) => x.objectif.ville != null && x.objectif.ville === c.objectif.ville)) continue; offensives++; }
      choisies.push(c);
    }
    // 4. affecter les armées : les plus proches d'abord ; une campagne sans assez de force rassemble ou attend
    const libres = new Map(sit.armees.map((a) => [a.id, a])), ordres = {}, campagnes = []; let recruter = 0;
    for (const c of choisies) {
      const ancienne = enCours.get(c.cle);
      const prises = [...libres.values()].sort((a, b) => dist(a, c.objectif) - dist(b, c.objectif));
      const groupe = []; let force = 0;
      for (const a of prises) { if (force >= c.besoin) break; groupe.push(a); force += a.force; }
      if (force < c.besoin * 0.6 && STRATEGIES[c.type].offensive) {
        recruter += Math.ceil((c.besoin - force) / 10);
        if (campagnes.some((x) => STRATEGIES[x.type].offensive)) { journal.push(`${STRATEGIES[c.type].nom} : pas assez de troupes, attend`); continue; } // seule la 1re offensive se prépare
      }
      groupe.forEach((a) => libres.delete(a.id));
      const camp = { ...c, id: ancienne?.id ?? em.suivant++, armees: groupe.map((a) => a.id), force, phase: ancienne?.phase || 'rassembler', tours: (ancienne?.tours || 0) + 1, depart: ancienne?.depart ?? force };
      // GOAP : le plan de préparation (lisible dans l'inspecteur)
      camp.plan = planifierGOAP({ force: Math.round(force), pret: false, fini: false }, (e) => e.fini, [
        { nom: 'recruter', cout: 2, pre: (e) => e.force < c.besoin, eff: (e) => (e.force += 10, e) },
        { nom: 'rassembler', cout: 1, pre: (e) => e.force >= c.besoin * 0.6 && !e.pret, eff: (e) => (e.pret = true, e) },
        { nom: STRATEGIES[c.type].nom.toLowerCase(), cout: 1, pre: (e) => e.pret, eff: (e) => (e.fini = true, e) },
      ], 10) || [];
      donnerOrdres(camp, groupe, sit, mesVilles, ordres, dist);
      // abandon : trop de pertes depuis le début
      if (camp.tours > 3 && force < camp.depart * 0.4 && STRATEGIES[c.type].offensive) { journal.push(`${STRATEGIES[c.type].nom} abandonné (pertes)`); camp.phase = 'abandon'; for (const a of groupe) ordres[a.id] = { ordre: 'reserve', cible: [proche(a, mesVilles)?.q ?? a.q, proche(a, mesVilles)?.r ?? a.r], campagne: camp.id }; }
      campagnes.push(camp);
    }
    // 5. les armées sans campagne : réserve dans la ville la plus menacée
    for (const a of libres.values()) {
      const v = mesVilles.reduce((b, x) => (!b || danger(x.q, x.r) > danger(b.q, b.r) ? x : b), null);
      ordres[a.id] = { ordre: 'reserve', cible: v ? [v.q, v.r] : [a.q, a.r], campagne: null };
    }
    em.campagnes = campagnes.filter((c) => c.phase !== 'abandon');
    return { campagnes, ordres, recruter, journal };
  }
  function donnerOrdres(c, groupe, sit, mesVilles, ordres, dist) {
    const obj = c.objectif;
    const rally = mesVilles.reduce((b, v) => (!b || dist(v, obj) < dist(b, obj) ? v : b), null) || obj;
    const pret = groupe.filter((a) => dist(a, rally) <= 3 || dist(a, obj) <= 3).reduce((t, a) => t + a.force, 0);
    const rassembles = groupe.length && pret >= 0.7 * groupe.reduce((t, a) => t + a.force, 0); // 70 % de la force réunie suffit pour partir
    if (c.phase === 'rassembler' && (rassembles || !STRATEGIES[c.type].offensive || c.type === 'raid' || c.type === 'diversion')) c.phase = 'marcher';
    if (c.phase === 'marcher' && groupe.some((a) => dist(a, obj) <= 2)) c.phase = 'executer';
    const ici = c.phase === 'rassembler' ? rally : obj;
    const cap = Math.floor(Math.random() * 6);
    const pos = c.type === 'siege' ? hex.anneau(obj.q, obj.r, 1) : formation(ici.q, ici.r, groupe.length, groupe.length > 2 ? 'coin' : 'cercle', cap);
    const ordreDe = { defense: 'tenir', contre: 'attaquer', escorte: 'escorter', assaut: 'attaquer', siege: 'assieger', raid: 'piller', diversion: 'attaquer' };
    groupe.forEach((a, i) => {
      const slot = pos[i % pos.length];
      ordres[a.id] = { ordre: c.phase === 'rassembler' ? 'rassembler' : c.phase === 'marcher' ? 'marcher' : ordreDe[c.type], cible: [obj.q, obj.r], slot, campagne: c.id, ville: obj.ville, type: c.type };
    });
  }

  const WebAI = {
    rng, Tas, hex, CarteInfluence, courbes, borne, evaluerUtilite,
    GENES, DIRIGEANTS, creerDirigeant, adapterAuxVoisins, scoreEmplacement,
    planifierGOAP, bt, mcts, formation, projeterEconomie, prioritesVictoire, creerEvolution, objectifsDe, deciderTour,
    STRATEGIES, creerEtatMajor,
  };
  racine.WebAI = WebAI; // (global : utilisable en <script>, en module ES et en CommonJS)
  if (typeof module !== 'undefined' && module.exports) module.exports = WebAI;
})(typeof globalThis !== 'undefined' ? globalThis : this);
