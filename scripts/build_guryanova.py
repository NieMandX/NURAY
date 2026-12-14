"""Generate the standalone Guryanova page from the current shared viewer."""
import hashlib
import html
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'moscow-fidelity/web-preview'


def build(web=WEB):
    project = web / 'guryanova'
    config = json.loads((project / 'config.json').read_text(encoding='utf-8'))
    title = html.escape(config['title'])
    viewer = web / 'prototype/tiles'
    template = (viewer / 'index.html').read_text(encoding='utf-8')
    version = hashlib.sha256((viewer / 'app.js').read_bytes()).hexdigest()[:12]
    for before, after in (
        ('<head>', '<head><base href="../prototype/tiles/" data-project="guryanova">'),
        ('<title>Inn.vision</title>', f'<title>Inn.vision · {title}</title>'),
        ('id="region-title">Городская сцена', f'id="region-title">{title}'),
        ('class="viewer-header"', 'class="viewer-header viewer-header-centered viewer-header-petersburg"'),
        ('127.0.0.1:8776/prototype/tiles/', '127.0.0.1:8776/guryanova/'),
    ):
        if template.count(before) != 1:
            raise ValueError(f'Unexpected viewer template at {before}')
        template = template.replace(before, after)
    template, count = re.subn(r"import\('\./app\.js[^']*'\)", f"import('./app.js?v={version}')", template)
    if count != 1:
        raise ValueError('Missing shared application entry')
    (project / 'index.html').write_text(template, encoding='utf-8')


if __name__ == '__main__':
    build()
