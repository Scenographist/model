"""The embedding worker for tests/integration/withdrawal: account, project and the time of the test. `--describe` prints the encoder's digest."""

import sys

from scenographist_ml.ingest import ProjectionStore
from scenographist_ml.protocol import serve
from scenographist_ml.retrieval import HashEncoder
from scenographist_ml.retrieval.worker import hash_worker

if sys.argv[1] == "--describe":
    print(HashEncoder(64).identity.digest)
else:
    account, project, now = sys.argv[1:]
    serve(hash_worker(account, project, ProjectionStore(), now_ms=lambda: int(now)))
