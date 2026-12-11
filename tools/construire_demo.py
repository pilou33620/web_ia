#!/usr/bin/env python3
"""Fabrique dist/web_ai_demo.html : la démo en un seul fichier (scripts intégrés), à ouvrir sans serveur."""
import pathlib, re
racine = pathlib.Path(__file__).resolve().parent.parent
page = (racine / 'demo/index.html').read_text(encoding='utf-8')
scripts = ''.join(f'<script>\n{(racine / p).read_text(encoding="utf-8")}\n</script>\n' for p in ['js/web_ai.js', 'demo/sim.js'])
page = re.sub(r'<!--SCRIPTS-->.*?<!--/SCRIPTS-->', lambda m: scripts, page, flags=re.S)
(racine / 'dist').mkdir(exist_ok=True)
(racine / 'dist/web_ai_demo.html').write_text(page, encoding='utf-8')
print('dist/web_ai_demo.html')
