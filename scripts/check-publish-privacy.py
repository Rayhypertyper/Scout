"""Check publishable files and Git history without printing sensitive values."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys


POLICY_PATH = 'private/publish-privacy.json'
PRIVATE_ROOTS = {
    'output', 'data', 'private', 'exports', 'backups', 'uploads', 'resumes',
    'profiles', 'analytics', 'crawler-analytics', 'reports', 'logs',
    'browser-profiles', 'screenshots', 'recordings', 'traces', '.runtime', '.aws',
}
PRIVATE_SUFFIX = re.compile(
    r'\.(?:db(?:[.-].*)?|sqlite3?(?:[.-].*)?|log(?:\..*)?|har|pem|key|'
    r'csv|tsv|jsonl|xlsx?|pdf|docx?|rtf|tex|zip|dump(?:\..*)?)$', re.I)
EMAIL = re.compile(r'[\w.+%-]+@([\w.-]+\.[A-Za-z]{2,})')
HOME_PATH = re.compile(r'(?:/(?:Users|home)/|[A-Z]:\\Users\\)([^/\\\s<>"\']+)', re.I)
SECRETS = re.compile(
    r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|'
    r'\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|'
    r'sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|'
    r'sb_secret_[A-Za-z0-9_-]{12,})')
VENDOR_CONTACT_FILES = {'public/vendor/gsap.min.js', 'public/vendor/ScrollTrigger.min.js'}
# The pinned upstream PDF.js worker contains generated codec strings resembling
# an email and Emscripten's synthetic home-directory constant. Only these exact bytes
# skip contact/path heuristics; literal and credential checks always run.
REVIEWED_GENERATED_VENDOR = {
    'extension/vendor/pdfjs/pdf.worker.min.mjs':
        '9536359f1b8367850d485731ca1d5e45c159a7b7a0912325e539937aa21ceb18',
}
SYNTHETIC_DOCUMENT = 'tests/fixtures/browserHelperWorkday/scout-upload-test.pdf'


def git(*args):
    return subprocess.check_output(['git', *args], stderr=subprocess.PIPE)


def private_path(name):
    path = PurePosixPath(name)
    base = path.name
    return (
        path.parts[0] in PRIVATE_ROOTS
        or (base == '.env' or base.startswith('.env.')) and base != '.env.example'
        or bool(PRIVATE_SUFFIX.search(base)) and name != SYNTHETIC_DOCUMENT
        or base == '.DS_Store'
        or bool(re.search(r'\.local\.(?:json|js)$', base))
        or base in {'profile.json', 'answers.json', 'applications.json', 'analytics.json'}
        or bool(re.search(r'-(?:profile|answers|applications|analytics)\.json$', base))
        or base.startswith(('storage-state', 'storageState', 'credentials', 'service-account',
                            'scoutApplicationHelper', 'scoutWorkdaySessions'))
        or '.auth' in path.parts
        or name.startswith(('supabase/.temp/', 'supabase/.branches/', '.impeccable/review/'))
    )


class Scanner:
    def __init__(self, literals):
        self.patterns = []
        for literal in literals:
            escaped = re.escape(literal)
            # Short names must not match ordinary words in source code.
            if len(literal) <= 3:
                escaped = r'(?<![A-Za-z])' + escaped + r'(?![A-Za-z])'
            self.patterns.append((re.compile(escaped, re.I), len(literal)))
        self.findings = set()
        self.files = 0

    def report(self, context, reason, text='', match=None):
        line = text.count('\n', 0, match.start()) + 1 if match else 0
        self.findings.add((context, line, reason))

    def text(self, data, context, filename=''):
        text = data.decode('utf-8', errors='replace')
        binary = b'\0' in data
        for pattern, length in self.patterns:
            if binary and length <= 3:
                continue  # Short arbitrary byte sequences are not names.
            match = pattern.search(text)
            if match:
                self.report(context, 'blocked personal identifier', text, match)
        match = SECRETS.search(text)
        if match:
            self.report(context, 'credential pattern', text, match)
        if filename in {'extension/mercer-answer-drafts.js', 'extension/workday-answer-drafts.js',
                        'extension/voluntary-disclosures.js'}:
            match = re.search(r'booleanValue:\s*(?:true|false)|selectedChoices:\s*\[\s*[^\]\s]|answer:\s*["\x27][^"\x27]+', text)
            if match:
                self.report(context, 'seeded personal application/disclosure answer', text, match)
        if filename == 'extension/personal-profile-preset.js':
            match = re.search(r'const defaults\s*=\s*Object\.freeze\(\{(.*?)\}\)', text, re.S)
            if not match or match.group(1).strip():
                self.report(context, 'seeded or unrecognized personal profile defaults')
        # Binary assets still receive literal and credential checks. Their
        # arbitrary byte sequences are not interpreted as emails or home paths.
        if binary or hashlib.sha256(data).hexdigest() == REVIEWED_GENERATED_VENDOR.get(filename):
            return
        for match in EMAIL.finditer(text):
            domain = match.group(1).lower()
            if (domain in {'example.com', 'example.org', 'example.net'}
                    or domain.endswith(('.test', '.example', '.invalid'))):
                continue
            if filename in VENDOR_CONTACT_FILES and match.group(0) == 'jack@' + 'greensock.com':
                continue  # Preserve upstream license notices.
            if (filename.startswith('tests/') and match.group(0).startswith('pass@')
                    and text[:match.start()].endswith(('https://user:', 'http://user:'))):
                continue  # Synthetic user:pass URL rejection fixtures.
            self.report(context, 'non-example email address', text, match)
        for match in HOME_PATH.finditer(text):
            if filename.startswith('tests/') and match.group(1) == 'example':
                continue
            self.report(context, 'personal home directory', text, match)

    def path(self, name, context):
        if private_path(name):
            self.report(context, 'private runtime/document path')
        self.text(name.encode(), context)


@contextmanager
def object_reader():
    process = subprocess.Popen(['git', 'cat-file', '--batch'], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def read(oid):
        process.stdin.write(oid.encode() + b'\n')
        process.stdin.flush()
        header = process.stdout.readline().split()
        if len(header) != 3 or header[1] == b'missing':
            raise ValueError('A Git object could not be read; privacy check stopped.')
        size = int(header[2])
        data = process.stdout.read(size)
        if len(data) != size or process.stdout.read(1) != b'\n':
            raise ValueError('Incomplete Git object; privacy check stopped.')
        return header[1], data

    try:
        yield read
    finally:
        process.stdin.close()
        process.stdout.close()
        if process.wait() != 0:
            raise ValueError('Git object reader failed; privacy check stopped.')


def scan_worktree(scanner):
    files = set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split(b'\0')) - {b''}
    for raw in sorted(files):
        name = os.fsdecode(raw)
        path = Path(name)
        if not path.exists() and not path.is_symlink():
            continue
        scanner.path(name, name)
        if path.is_symlink():
            data = os.fsencode(os.readlink(path))
        elif path.is_file():
            data = path.read_bytes()
        else:
            raise ValueError('Cannot inspect a tracked path; check submodules separately.')
        scanner.text(data, name, name)
        scanner.files += 1


def scan_index(scanner):
    with object_reader() as read:
        for entry in git('ls-files', '--stage', '-z').split(b'\0'):
            if not entry:
                continue
            metadata, raw = entry.split(b'\t', 1)
            _, oid, stage = metadata.decode().split()
            if stage != '0':
                raise ValueError('Resolve merge conflicts before checking staged privacy.')
            name = os.fsdecode(raw)
            scanner.path(name, name)
            kind, data = read(oid)
            if kind != b'blob':
                scanner.report(name, 'submodule requires a separate privacy audit')
            else:
                scanner.text(data, name, name)
            scanner.files += 1
    for kind in ('GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'):
        scanner.text(git('var', kind), 'next commit ' + kind)


def scan_history(scanner, refs):
    objects = {}
    commits = set(git('rev-list', *refs).decode().splitlines())
    with object_reader() as read:
        # Includes annotated tags and commits, including author, committer,
        # tagger, messages, trailers, and every historical file version.
        for oid in git('rev-list', '--objects', '--no-object-names', *refs).decode().splitlines():
            kind, data = read(oid)
            if kind in (b'commit', b'tag'):
                scanner.text(data, kind.decode() + ' ' + oid[:12])
            elif kind == b'blob':
                objects[oid] = None
        for commit in sorted(commits):
            for entry in git('ls-tree', '-rz', '--full-tree', commit).split(b'\0'):
                if not entry:
                    continue
                metadata, raw = entry.split(b'\t', 1)
                _, kind, oid = metadata.decode().split()
                name = os.fsdecode(raw)
                scanner.path(name, 'history ' + name)
                if kind != 'blob':
                    scanner.report('history ' + name, 'submodule requires a separate privacy audit')
                    continue
                if objects.get(oid) is None:
                    objects[oid] = name
        for oid, name in objects.items():
            _, data = read(oid)
            context = 'history ' + (name or oid[:12])
            scanner.text(data, context, name or '')
            scanner.files += 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--staged', action='store_true')
    modes.add_argument('--history', nargs='+', metavar='REF')
    modes.add_argument('--pre-push', action='store_true')
    parser.add_argument('--require-policy', action='store_true')
    args = parser.parse_args()
    os.chdir(os.fsdecode(git('rev-parse', '--show-toplevel')).strip())
    policy = Path(POLICY_PATH)
    if args.require_policy and not policy.is_file():
        raise ValueError('Local privacy policy is missing: ' + POLICY_PATH)
    values = json.loads(policy.read_text())['blocked_literals'] if policy.is_file() else []
    if not isinstance(values, list) or any(not isinstance(value, str) or not value.strip() for value in values):
        raise ValueError('Invalid local privacy policy.')
    if args.require_policy and not values:
        raise ValueError('Local privacy policy has no blocked identifiers.')
    scanner = Scanner(values)
    if args.pre_push:
        refs = []
        for line in sys.stdin:
            fields = line.split()
            if len(fields) != 4:
                raise ValueError('Invalid pre-push input; privacy check stopped.')
            if set(fields[1]) != {'0'}:
                scanner.text((fields[0] + '\n' + fields[2]).encode(), 'push ref names')
                refs.append(fields[1])
        if refs:
            scan_history(scanner, refs)
    elif args.history:
        scan_history(scanner, args.history)
    elif args.staged:
        scan_index(scanner)
    else:
        scan_worktree(scanner)
    if scanner.findings:
        print('Publication blocked by privacy findings:', file=sys.stderr)
        for context, line, reason in sorted(scanner.findings)[:80]:
            # Contexts can themselves contain private identifiers. Redact those
            # using the local policy; never print matching content or values.
            for pattern, _ in scanner.patterns:
                context = pattern.sub('[private]', context)
            print(f'  {context}' + (f':{line}' if line else '') + f' — {reason}', file=sys.stderr)
        if len(scanner.findings) > 80:
            print(f'  ... {len(scanner.findings) - 80} additional findings.', file=sys.stderr)
        print('Clean files AND existing history before publishing. See docs/publishing-privacy.md.', file=sys.stderr)
        return 1
    print(f'Privacy check passed ({scanner.files} file versions checked).')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError):
        print('Privacy check could not complete. Publication blocked; check configuration and Git objects.', file=sys.stderr)
        sys.exit(2)
