"""Render a portable launch-agent template into ignored local storage."""
import argparse
from pathlib import Path
import plistlib
import shutil


def render(value, root, home, node):
    if isinstance(value, str):
        if value in ('/usr/local/bin/node', '/opt/homebrew/bin/node'):
            return node
        return value.replace('__PROJECT_ROOT__', str(root)).replace('__HOME__', str(home))
    if isinstance(value, list):
        return [render(item, root, home, node) for item in value]
    if isinstance(value, dict):
        return {key: render(item, root, home, node) for key, item in value.items()}
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('template', type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    node = shutil.which('node')
    if not node:
        raise SystemExit('Node.js 24 or later is required.')
    with args.template.open('rb') as handle:
        config = render(plistlib.load(handle), root, Path.home(), node)
    destination = root / 'output/launch-agents' / args.template.name
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open('wb') as handle:
        plistlib.dump(config, handle, sort_keys=False)
    print(destination)


if __name__ == '__main__':
    main()
