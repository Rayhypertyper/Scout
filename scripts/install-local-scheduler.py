"""Install the supervised local scheduler with continuous idle-sleep protection."""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import time

def scheduler_config(existing, root, node):
    config = dict(existing)
    # Hold the assertion between crawls as well as during them. Neither -d nor
    # -u is used, so the display and lock screen keep their normal behavior.
    config['ProgramArguments'] = [
        '/usr/bin/caffeinate', '-i', '-s', node,
        str(root / 'dist/src/scheduler.js'),
        '--database', str(root / 'output/live/internships.db'),
        '--output-dir', str(root / 'output/live'),
    ]
    config['WorkingDirectory'] = str(root)
    for key, filename in [('StandardOutPath', 'launchd.stdout.log'),
                          ('StandardErrorPath', 'launchd.stderr.log')]:
        value = config.get(key, str(root / 'output/live' / filename))
        config[key] = value.replace('__PROJECT_ROOT__', str(root)).replace('__HOME__', str(Path.home()))
    config.pop('StartCalendarInterval', None)
    config.pop('StartInterval', None)
    config.update(RunAtLoad=True, KeepAlive=True, ThrottleInterval=60)
    return config


def main():
    root = Path(__file__).resolve().parent.parent
    agent = Path.home() / 'Library/LaunchAgents/com.internshipmatic.scout.plist'
    source = agent if agent.exists() else root / 'scripts/com.internshipmatic.scout.plist'
    with source.open('rb') as handle:
        existing = plistlib.load(handle)
    node = shutil.which('node')
    if not node:
        raise SystemExit('Node.js 24 or later is required.')
    if not (root / 'dist/src/scheduler.js').exists():
        raise SystemExit('Build dist/src/scheduler.js before installing.')
    if not Path('/usr/bin/caffeinate').exists():
        raise SystemExit('macOS caffeinate is required for continuous scheduling.')
    config = scheduler_config(existing, root, node)
    for key in ['StandardOutPath', 'StandardErrorPath']:
        Path(config[key]).parent.mkdir(parents=True, exist_ok=True)
    agent.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ['.plist.before-supervised-scheduler', '.plist.before-continuous-awake']:
        backup = agent.with_suffix(suffix)
        if agent.exists() and not backup.exists():
            shutil.copy2(agent, backup)
    with agent.open('wb') as handle:
        plistlib.dump(config, handle, sort_keys=False)
    domain = f'gui/{os.getuid()}'
    service = f'{domain}/com.internshipmatic.scout'
    subprocess.run(['launchctl', 'bootout', service], check=False)
    subprocess.run(['launchctl', 'enable', service], check=True)
    # bootout can return before the old service has fully left its bootstrap domain.
    for attempt in range(5):
        result = subprocess.run(['launchctl', 'bootstrap', domain, str(agent)], check=False)
        if result.returncode == 0:
            break
        if attempt == 4:
            result.check_returncode()
        time.sleep(2)
    subprocess.run(['launchctl', 'print', service], check=True)


if __name__ == '__main__':
    main()
