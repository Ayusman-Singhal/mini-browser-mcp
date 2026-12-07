"""Build browser packages from extension/: python build.py [--sign]

dist/firefox/   + dist/mini-browser-mcp-<version>-firefox.xpi   (Firefox, Zen, other Gecko browsers)
dist/chrome/    + dist/mini-browser-mcp-<version>-chrome.zip    (Chrome, Edge, Brave, Arc, ...; also the
                                                                 Chrome Web Store upload)

Each package gets its own manifest so neither browser warns about keys it does not know:
Firefox has no `debugger` permission or service worker; Chrome has no `background.scripts`
or `browser_specific_settings`.

--sign: also has Mozilla sign the Firefox package (unlisted, for self-distribution), so release Firefox
and Zen install it without changing any setting. Needs your AMO API credentials in the environment:
WEB_EXT_API_KEY and WEB_EXT_API_SECRET (https://addons.mozilla.org/developers/addon/api/key/).
The signed file lands in dist/signed/. Runs Mozilla's web-ext tool through npx.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
SRC = ROOT / 'extension'
DIST = ROOT / 'dist'

base = json.loads((SRC / 'manifest.json').read_text(encoding='utf8'))
version = base['version']

# The npm package and the extension move together; a silent drift caused
# mismatched releases before (0.5.0 vs 0.5.3).
pkg_version = json.loads((ROOT / 'package.json').read_text(encoding='utf8')).get('version')
if pkg_version != version:
    raise SystemExit(
        f'version mismatch: extension/manifest.json is {version} '
        f'but package.json is {pkg_version}. Bump both together.'
    )


# The background code is split into bg/*.js. Chrome loads them through background.js (importScripts);
# Firefox lists them in the manifest. Both lists must name the same files in the same order.
scripts = base['background']['scripts']
loader = (SRC / 'background.js').read_text(encoding='utf8')
imported = re.findall(r"'(bg/[^']+\.js)'", loader)
if imported != scripts:
    raise SystemExit(f'background.js loads {imported} but manifest.json lists {scripts}. Keep them the same.')
for s in scripts:
    if not (SRC / s).is_file():
        raise SystemExit(f'manifest.json lists {s}, which does not exist')


def firefox(m):
    m = json.loads(json.dumps(m))
    m['permissions'] = [p for p in m['permissions'] if p != 'debugger']
    m['background'] = {'scripts': scripts}
    return m


def chrome(m):
    m = json.loads(json.dumps(m))
    m['background'] = {'service_worker': 'background.js'}
    m.pop('browser_specific_settings', None)
    return m


if DIST.exists():
    shutil.rmtree(DIST)
for name, make, ext in [('firefox', firefox, 'xpi'), ('chrome', chrome, 'zip')]:
    out = DIST / name
    out.mkdir(parents=True)
    for f in SRC.iterdir():
        if f.is_dir():
            shutil.copytree(f, out / f.name)
        elif f.name != 'manifest.json' and not (name == 'firefox' and f.name == 'background.js'):
            shutil.copy2(f, out / f.name)  # background.js is Chrome's loader; Firefox lists bg/ itself
    (out / 'manifest.json').write_text(json.dumps(make(base), indent=2) + '\n', encoding='utf8')
    # Forward slashes and manifest.json at the root: Firefox rejects zips built otherwise.
    pkg = DIST / f'mini-browser-mcp-{version}-{name}.{ext}'
    with zipfile.ZipFile(pkg, 'w', zipfile.ZIP_DEFLATED) as z:
        for f in sorted(out.rglob('*')):
            if f.is_file():
                z.write(f, f.relative_to(out).as_posix())
    print(pkg)

if '--sign' in sys.argv:
    # web-ext reads the credentials from these variables itself; they never appear on a command line.
    if not os.environ.get('WEB_EXT_API_KEY') or not os.environ.get('WEB_EXT_API_SECRET'):
        raise SystemExit('--sign needs WEB_EXT_API_KEY and WEB_EXT_API_SECRET: your AMO API credentials from '
                         'https://addons.mozilla.org/developers/addon/api/key/')
    signed = DIST / 'signed'
    cmd = ['npx', '--yes', 'web-ext@8', 'sign', '--channel=unlisted',
           '--source-dir', str(DIST / 'firefox'), '--artifacts-dir', str(signed)]
    subprocess.run(cmd, check=True, shell=os.name == 'nt')
    for f in sorted(signed.glob('*.xpi')):
        print(f)
