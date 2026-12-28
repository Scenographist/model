"""Builds the native program twice from the committed files and compares the bytes (#217).

    python3 scripts/native-repeat-build.py

The two builds have different directories and different Cargo homes. The second home is empty, so Cargo downloads every
crate again and checks it against Cargo.lock. Both times the names of these directories are replaced, because panics name
their source file. Without that the program contains the path of the Cargo home, and two machines differ.
"""
import concurrent.futures, hashlib, json, os, pathlib, subprocess, sys, tempfile, tomllib

ROOT = pathlib.Path(__file__).resolve().parent.parent
INDEX = 'registry+https://github.com/rust-lang/crates.io-index'


def lock_faults(text):
    """What Cargo.lock says about crates that are not from this repository."""
    outside = [p for p in tomllib.loads(text)['package'] if 'source' in p]
    return len(outside), [p['name'] for p in outside if p['source'] != INDEX or len(p.get('checksum', '')) != 64]


def build(where, home):
    where.mkdir(parents=True)
    files = subprocess.run(['git', 'archive', 'HEAD', 'native', 'contracts/native-compute'], cwd=ROOT, check=True, capture_output=True).stdout
    subprocess.run(['tar', '-x', '-C', where], input=files, check=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith('CARGO_') and k != 'RUSTFLAGS'}
    env |= {'CARGO_HOME': str(home), 'CARGO_BUILD_JOBS': '2', 'RUSTFLAGS': f'--remap-path-prefix={home}=/cargo --remap-path-prefix={where}=/build'}
    subprocess.run(['cargo', 'build', '-q', '--release', '--locked', '--bins'], cwd=where / 'native', env=env, check=True)
    out = where / 'native/target/release'
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(out.iterdir()) if p.is_file() and os.access(p, os.X_OK)}


def main():
    crates, faults = lock_faults((ROOT / 'native/Cargo.lock').read_text())
    if faults: sys.exit(f'Cargo.lock has no checksum or another source for {faults}')
    with tempfile.TemporaryDirectory() as d, concurrent.futures.ThreadPoolExecutor(2) as pool:
        d, home = pathlib.Path(d).resolve(), pathlib.Path(os.environ.get('CARGO_HOME', pathlib.Path.home() / '.cargo')).resolve()
        one, two = pool.map(build, [d / 'one', d / 'another/place/two'], [home, d / 'empty'])
    said = subprocess.run(['rustc', '-vV'], cwd=ROOT / 'native', check=True, capture_output=True, text=True).stdout.split('\n')
    head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()
    print(json.dumps({'commit': head, 'rustc': said[0], 'host': next(x[6:] for x in said if x.startswith('host: ')), 'cratesWithChecksum': crates, 'same': one == two and bool(one), 'sha256': one if one == two else [one, two]}, indent=1))
    return 0 if one == two and one else 1


if __name__ == '__main__': sys.exit(main())
