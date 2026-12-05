import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("continuous macOS scheduler installation", () => {
  it("holds idle-sleep protection for the whole scheduler lifetime across reinstalls", () => {
    const result = execFileSync("python3", ["-c", `
import json, plistlib, runpy
from pathlib import Path
configure = runpy.run_path('scripts/install-local-scheduler.py')['scheduler_config']
root = Path('/tmp/scout installation')
existing = {
    'Label': 'com.internshipmatic.scout',
    'ProgramArguments': ['/old/node', '/old/scheduler.js'],
    'StandardOutPath': '/logs/scout.out',
    'StandardErrorPath': '/logs/scout.err',
    'EnvironmentVariables': {'SCOUT_EDITION': 'personal'},
    'ProcessType': 'Interactive',
    'StartInterval': 5400,
    'StartCalendarInterval': {'Hour': 7},
}
config = configure(existing, root, '/opt/homebrew/bin/node')
assert configure(config, root, '/opt/homebrew/bin/node') == config
assert existing['ProgramArguments'] == ['/old/node', '/old/scheduler.js']
assert plistlib.loads(plistlib.dumps(config)) == config
print(json.dumps(config))
`], { encoding: "utf8" });
    const config = JSON.parse(result) as Record<string, unknown>;
    expect(config).toMatchObject({
      ProgramArguments: ["/usr/bin/caffeinate", "-i", "-s", "/opt/homebrew/bin/node",
        "/tmp/scout installation/dist/src/scheduler.js",
        "--database", "/tmp/scout installation/output/live/internships.db",
        "--output-dir", "/tmp/scout installation/output/live"],
      KeepAlive: true,
      RunAtLoad: true,
      ThrottleInterval: 60,
      StandardOutPath: "/logs/scout.out",
      StandardErrorPath: "/logs/scout.err",
      EnvironmentVariables: { SCOUT_EDITION: "personal" },
      ProcessType: "Interactive",
    });
    expect(config).not.toHaveProperty("StartInterval");
    expect(config).not.toHaveProperty("StartCalendarInterval");
  });

  it("ships the same display-friendly sleep protection in the launch agent template", () => {
    const result = execFileSync("python3", ["-c", `
import json, plistlib
from pathlib import Path
with Path('scripts/com.internshipmatic.scout.plist').open('rb') as handle:
    print(json.dumps(plistlib.load(handle)['ProgramArguments']))
`], { encoding: "utf8" });
    const args = JSON.parse(result) as string[];
    expect(args.slice(0, 4)).toEqual(["/usr/bin/caffeinate", "-i", "-s", "/opt/homebrew/bin/node"]);
    expect(args).not.toContain("-d");
    expect(args).not.toContain("-u");
  });

  it("resolves portable template log paths without retaining installation details", () => {
    execFileSync("python3", ["-c", `
import plistlib, runpy
from pathlib import Path
configure = runpy.run_path('scripts/install-local-scheduler.py')['scheduler_config']
with Path('scripts/com.internshipmatic.scout.plist').open('rb') as handle:
    template = plistlib.load(handle)
root = Path('/tmp/portable scout')
config = configure(template, root, '/test/node')
assert config['StandardOutPath'] == str(root / 'output/live/launchd.stdout.log')
assert config['StandardErrorPath'] == str(root / 'output/live/launchd.stderr.log')
assert '__PROJECT_ROOT__' not in str(config)
assert '__PROJECT_ROOT__' in str(template)
render = runpy.run_path('scripts/render-launch-agent.py')['render']
for path in Path('scripts').glob('com.internshipmatic.*.plist'):
    with path.open('rb') as handle:
        value = render(plistlib.load(handle), root, Path('/tmp/example'), '/test/node')
    assert '__PROJECT_ROOT__' not in str(value)
    assert '__HOME__' not in str(value)
    assert value['WorkingDirectory'] == str(root)
`]);
  });
});
