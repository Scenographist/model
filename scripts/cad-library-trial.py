"""Lets Open CASCADE and IfcOpenShell read our small CAD files, whole and damaged (#231). A trial, and no part of any program.

  python3 -m venv t && t/bin/pip install ifcopenshell==0.9.0.post1 cadquery-ocp-novtk==8.0.1.2.0
  mkdir files && node bin/run.mjs scripts/cad-library-files.ts files
  t/bin/python scripts/cad-library-trial.py files

Each file has a process of its own, with at most 4 GB, 10 s of CPU and 20 s in all.
"""
import collections, concurrent.futures, json, pathlib, random, re, resource, subprocess, sys, tempfile

MARK = 'ANSWER '


def step(path):
    from OCP.BRep import BRep_Tool
    from OCP.BRepCheck import BRepCheck_Analyzer
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPControl import STEPControl_Reader
    from OCP.TopAbs import TopAbs_SHELL
    from OCP.TopExp import TopExp_Explorer
    r = STEPControl_Reader()
    if r.ReadFile(path) != IFSelect_RetDone:
        return {'refused': True}
    r.TransferRoots()
    s = r.OneShape()
    if s is None or s.IsNull():
        return {'refused': True}
    g, e, closed = GProp_GProps(), TopExp_Explorer(s, TopAbs_SHELL), []
    BRepGProp.VolumeProperties_s(s, g)
    while e.More():
        closed.append(BRep_Tool.IsClosed_s(e.Current()))
        e.Next()
    return {'volume': g.Mass() / 1e9, 'valid': BRepCheck_Analyzer(s).IsValid(), 'closed': closed}


def ifc(path):
    import ifcopenshell, ifcopenshell.geom, ifcopenshell.util.shape
    f = ifcopenshell.open(path)
    s = ifcopenshell.geom.settings()
    return {'volume': [float(ifcopenshell.util.shape.get_volume(ifcopenshell.geom.create_shape(s, w).geometry)) for w in f.by_type('IfcWall')]}


def limits():
    for what, most in ((resource.RLIMIT_AS, 4 << 30), (resource.RLIMIT_CPU, 10), (resource.RLIMIT_CORE, 0)):
        resource.setrlimit(what, (most, most))


def read(path):
    try:
        q = subprocess.run([sys.executable, '-I', __file__, 'read', str(path)], capture_output=True, timeout=20, preexec_fn=limits)
    except subprocess.TimeoutExpired:
        return 'out of time', None
    if q.returncode < 0:
        return f'killed by signal {-q.returncode}', None
    if q.returncode:
        return 'error', None
    # The libraries print there too.
    answer = json.loads(q.stdout.decode(errors='replace').rsplit(MARK, 1)[1].split('\n')[0])
    return ('refused' if 'refused' in answer else 'answer'), answer


def damaged(text, r):
    """30 ways: cut off, a wrong reference, a reference that no 32 or 64 bits hold, an odd number, another name. And one deep list."""
    numbers, reals, names = (list(re.finditer(p, text)) for p in (r'#\d+', r'-?\d+\.\d*', r'[A-Z_0-9]{4,}'))
    put = lambda m, new: text[:m.start()] + new + text[m.end():]
    for i in range(30):
        yield [lambda: text[:r.randrange(len(text))], lambda: put(r.choice(numbers), r.choice(numbers).group()), lambda: put(r.choice(numbers), '#99999999999999999999'),
               lambda: put(r.choice(reals), r.choice(['1.E400', '-1.E308', '0.', '1.E-320'])), lambda: put(r.choice(names), r.choice(['$', '*', 'PLANE', '']))][i % 5]()
    end = text.index('ENDSEC;\nEND-ISO')
    yield text[:end] + '#90000=X(' + '(' * 200_000 + ')' * 200_000 + ');\n' + text[end:]


def main(folder):
    files = sorted(p for p in pathlib.Path(folder).iterdir() if p.suffix in ('.step', '.ifc'))
    for p in files:
        print(p.name, *read(p))
    r = random.Random(231)
    with tempfile.TemporaryDirectory() as d, concurrent.futures.ThreadPoolExecutor(4) as pool:
        for suffix in ('.step', '.ifc'):
            paths = []
            for p in files:
                if p.suffix == suffix and p.stem != 'open':
                    for i, t in enumerate(damaged(p.read_text(), r)):
                        paths.append(pathlib.Path(d, f'{p.stem}-{i}{suffix}'))
                        paths[-1].write_text(t)
            print(len(paths), 'damaged', suffix, dict(collections.Counter(x for x, _ in pool.map(read, paths))))


if __name__ == '__main__':
    if sys.argv[1] == 'read':
        print('\n' + MARK + json.dumps(step(sys.argv[2]) if sys.argv[2].endswith('.step') else ifc(sys.argv[2])))
    else:
        main(sys.argv[1])
