"""Install only the independent hoodie price watcher; leave crawling untouched."""
import os
from pathlib import Path
import shutil
import subprocess
import sys


def main():
    root = Path(__file__).resolve().parent.parent
    if not (root / 'dist/src/priceWatch/worker.js').exists():
        raise SystemExit('Run npm run build before installing the price watch.')
    (root / 'output/price-watch').mkdir(parents=True, exist_ok=True)
    rendered = subprocess.check_output([
        sys.executable, str(root / 'scripts/render-launch-agent.py'),
        str(root / 'scripts/com.internshipmatic.price-watch.plist'),
    ], text=True).strip()
    agent = Path.home() / 'Library/LaunchAgents/com.internshipmatic.price-watch.plist'
    agent.parent.mkdir(parents=True, exist_ok=True)
    if agent.exists():
        shutil.copy2(agent, agent.with_suffix('.plist.before-price-watch-update'))
    shutil.copy2(rendered, agent)
    domain = f'gui/{os.getuid()}'
    service = f'{domain}/com.internshipmatic.price-watch'
    subprocess.run(['launchctl', 'bootout', service], check=False, capture_output=True)
    subprocess.run(['launchctl', 'enable', service], check=True)
    subprocess.run(['launchctl', 'bootstrap', domain, str(agent)], check=True)
    subprocess.run(['launchctl', 'print', service], check=True)


if __name__ == '__main__':
    main()
