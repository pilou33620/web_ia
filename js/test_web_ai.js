// Auto-test du moteur : node js/test_web_ai.js
const A = require('./web_ai.js'), assert = require('assert');
// A* contourne un mur
const mur = new Set(['1,0','1,-1','1,1','1,-2','1,2']);
const ch = A.hex.aEtoile([0,0],[3,0],(a,b)=> mur.has(A.hex.cle(b[0],b[1])) || A.hex.distance(0,0,b[0],b[1])>6 ? Infinity : 1);
assert(ch && ch[ch.length-1][0]===3 && !ch.some(([q,r])=>mur.has(q+','+r)));
assert.equal(A.hex.anneau(0,0,2).length, 12);
// Utility : la meilleure action gagne
const u = A.evaluerUtilite([{nom:'a',considerations:[()=>0.2]},{nom:'b',considerations:[()=>0.9,()=>0.8]}],{});
assert.equal(u[0].action.nom,'b');
// GOAP : caserne -> recruter x2 -> attaquer
const plan = A.planifierGOAP({caserne:false,armees:0,prise:false}, s=>s.prise, [
  {nom:'caserne',pre:s=>!s.caserne,eff:s=>(s.caserne=true,s)},
  {nom:'recruter',pre:s=>s.caserne&&s.armees<3,eff:s=>(s.armees++,s)},
  {nom:'attaquer',pre:s=>s.armees>=2,eff:s=>(s.prise=true,s)}]);
assert.deepEqual(plan,['caserne','recruter','recruter','attaquer']);
// MCTS : Nim (prendre 1-3 bâtons, celui qui prend le dernier gagne) — depuis 5, il faut en prendre 1
const nim = {coups:s=>[1,2,3].filter(k=>k<=s.n), jouer:(s,k)=>({n:s.n-k,j:1-s.j,dernier:s.j}), fini:s=>s.n===0, joueur:s=>s.j, recompense:(s,p)=>s.dernier===p?1:0};
assert.equal(A.mcts(nim,{n:5,j:0},3000,A.rng(3)).coup,1);
// Économie : une dépense qui ruine est refusée
assert(!A.projeterEconomie({or:20},{or:1},{cout:{or:15},revenus:{or:-2}},10).ok);
assert(A.projeterEconomie({or:20},{or:1},{cout:{or:15},revenus:{or:2}},10).ok);
// BT
const t=[]; const arbre=A.bt.selecteur(A.bt.sequence(A.bt.condition(()=>false,'faible'),A.bt.action(()=>{},'fuir')),A.bt.action(()=>{},'attaquer'));
assert.equal(arbre({trace:t}),'succes'); assert.deepEqual(t,['✗ faible','→ attaquer']);
// Adaptation : un voisin très armé et proche pousse la défense
const d=A.creerDirigeant('batisseur'); const ad=A.adapterAuxVoisins(d,[{id:1,armee:2.5,richesse:1,science:1,territoire:1,distance:3}]);
assert(ad.ajust.defense>0.5 && ad.attitudes[1]<0);
// Génétique : maximise la somme des gènes
const ev=A.creerEvolution({taille:12,graine:7,fitness:g=>A.GENES.reduce((s,k)=>s+g[k],0)});
for(let i=0;i<25;i++) ev.etape(); assert(ev.historique.at(-1).meilleur>ev.historique[0].meilleur && ev.historique.at(-1).meilleur>4.5);
assert.equal(A.formation(0,0,7).length,7);
console.log('web_ai.js : tous les tests OK');
