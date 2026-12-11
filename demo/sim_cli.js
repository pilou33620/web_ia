#!/usr/bin/env node
/* Partie sans affichage de la démo (protocole ia-match) : lit la demande JSON sur l'entrée, écrit le résultat JSON.
 *   echo '{"graine":1,"camps":[{"personnalite":"conquerant"},{"personnalite":"savant"}]}' | node demo/sim_cli.js */
const Sim = require('./sim.js');
let txt = ''; process.stdin.on('data', (d) => (txt += d)).on('end', () => {
  try { process.stdout.write(JSON.stringify(Sim.jouerMatch(JSON.parse(txt))) + '\n'); }
  catch (e) { process.stderr.write('erreur : ' + e.message + '\n'); process.exit(1); }
});
