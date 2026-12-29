"""Generate the Moscow City editor from the shared Pages viewer and pinned road axes."""
import hashlib
import gzip
import json
from pathlib import Path
import re

WEB = Path(__file__).resolve().parents[1] / 'moscow-fidelity/web-preview'
TITLE = 'Moscow City · Редактор'


def build(web=WEB):
    viewer = web / 'prototype/tiles'
    config = json.loads((viewer / 'config.json').read_bytes())
    if config['catalog'] != 'assets-moscow-10km-20261108-r1/tileset.json' or config['catalog'] not in config['manualCatalogs']:
        raise ValueError('Rebuild and verify road axes for the new district release')
    with gzip.open(viewer / 'road-editor/city-v1.json.gz') as stream:
        city = json.load(stream)
    if city['bounds'] != [-1237, -3056, 1763, -56] or city['origin'] != [2125, 8070, 145] or not city['roads']:
        raise ValueError('Road index does not match the Moscow City 3 km sector')
    html = (viewer / 'index.html').read_text(encoding='utf-8')
    version = hashlib.sha256((viewer / 'app.js').read_bytes()).hexdigest()[:12]
    # Keep one coherent set of modules (including the worker) when Pages
    # serves a client that has cached a previous project format.
    files = sorted(p for p in (viewer / 'road-editor').iterdir()
                   if p.suffix in ('.js', '.css') or p.name == 'city-v1.json.gz')
    digest = hashlib.sha256()
    for path in files:
        digest.update(path.name.encode())
        digest.update(path.read_bytes())
    bundle = viewer / ('road-editor-' + digest.hexdigest()[:12])
    bundle.mkdir(exist_ok=True)
    for path in files:
        (bundle / path.name).write_bytes(path.read_bytes())
    imports = json.dumps({'imports': {'./road-editor/editor.js': f'./{bundle.name}/editor.js'}})
    for before, after in (
        ('<head>', '<head><base href="../prototype/tiles/" data-editor="moscow-city">' +
         f'<script type="importmap">{imports}</script>'),
        ('<title>Inn.vision</title>', f'<title>Inn.vision · {TITLE}</title>'),
        ('id="region-title">Городская сцена', f'id="region-title">{TITLE}'),
        ('class="viewer-header"', 'class="viewer-header viewer-header-centered viewer-header-petersburg"'),
        ('127.0.0.1:8776/prototype/tiles/', 'niemandx.github.io/NURAY/moscow-city-editor/'),
        ('http://niemandx.github.io/', 'https://niemandx.github.io/'),
        ('Открыть локальный вьюер', 'Открыть редактор на GitHub Pages'),
        ('; локальный сервер должен быть запущен.', '.'),
    ):
        if html.count(before) != 1:
            raise ValueError(f'Unexpected viewer template at {before}')
        html = html.replace(before, after)
    html, count = re.subn(r"import\('\./app\.js[^']*'\)", f"import('./app.js?v={version}')", html)
    if count != 1:
        raise ValueError('Missing shared application entry')
    page = web / 'moscow-city-editor'
    page.mkdir(exist_ok=True)
    (page / 'index.html').write_text(html, encoding='utf-8')


if __name__ == '__main__':
    build()
