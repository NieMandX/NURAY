"""Install the consent prompt in final Pages viewers, after district generation."""
from pathlib import Path
import shutil

SOURCE = Path(__file__).resolve().parent / 'analytics'
WEB = SOURCE.parents[1] / 'moscow-fidelity/web-preview'
# Root, Moscow, Kursk and St Petersburg redirect to prototype/tiles.
VIEWERS = (
    'prototype/tiles', 'moscow-city-editor', 'ramenki', 'guryanova', 'ekaterinburg', 'Avia',
    'severny-namyv', 'tree', 'tree/autumn-100k', 'tree/maple', 'vegetation-study',
)
# Some viewers set <base> to the shared template, so use a root-relative URL.
TAG = '<script type="module" src="/NURAY/privacy/consent.mjs?id=115114205"></script>'


def build(web=WEB):
    dest = web / 'privacy'
    dest.mkdir(exist_ok=True)
    for name in ('project.mjs', 'consent.mjs', 'index.html'):
        shutil.copyfile(SOURCE / name, dest / name)
    for route in VIEWERS:
        file = web / route / 'index.html'
        html = file.read_text(encoding='utf-8')
        if html.count('</head>') != 1 or 'location.replace(' in html:
            raise ValueError(f'Check analytics placement for {route}')
        if TAG not in html:
            html = html.replace('</head>', TAG + '\n</head>')
            file.write_text(html, encoding='utf-8')
        if html.count('/NURAY/privacy/consent.mjs') != 1:
            raise ValueError(f'Duplicate analytics loader for {route}')


if __name__ == '__main__':
    build()
