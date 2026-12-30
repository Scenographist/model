"""Bounded impact packets from scoped, revision-bound dependency evidence."""

from __future__ import annotations

import hashlib
import json
import re
from collections import OrderedDict, defaultdict, deque
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass
from typing import Final, Literal, Protocol

Repo = Literal["model", "product"]
Kind = Literal["requirement", "import", "call", "contract", "ipc", "generated", "consumer", "workflow", "test"]
KINDS: Final = frozenset({"requirement", "import", "call", "contract", "ipc", "generated", "consumer", "workflow", "test"})
PROOFS: Final = frozenset({"bound", "inferred", "lexical"})
PACKET_SCHEMA: Final = "sceno.model.architecture-impact-packet/v1"
_GIT_ID: Final = re.compile(r"[0-9a-f]{40}")


@dataclass(frozen=True)
class Revisions:
    model: str
    product: str

    def __post_init__(self) -> None:
        if not (_GIT_ID.fullmatch(self.model) and _GIT_ID.fullmatch(self.product)):
            raise ValueError("use full immutable model and product commits")


@dataclass(frozen=True)
class Locator:
    repo: Repo
    commit: str
    path: str
    blob: str
    start: int
    end: int

    def __post_init__(self) -> None:
        if self.repo not in {"model", "product"} or not (_GIT_ID.fullmatch(self.commit) and _GIT_ID.fullmatch(self.blob)):
            raise ValueError("locator requires a known repository, commit and blob")
        if any(part in {"", ".", ".."} for part in self.path.split("/")) or any(char in self.path for char in "\\\x00\n\r"):
            raise ValueError("locator path must be a tracked repository path")
        if type(self.start) is not int or type(self.end) is not int or not (1 <= self.start <= self.end < self.start + 40):
            raise ValueError("locator requires at most 40 source lines")


@dataclass(frozen=True)
class Source:
    locator: Locator
    quote: str

    def __post_init__(self) -> None:
        if not self.quote.strip() or len(self.quote.encode()) > 8192:
            raise ValueError("source requires a bounded nonempty quote")


@dataclass(frozen=True)
class Node:
    id: str
    source: Source


@dataclass(frozen=True)
class Edge:
    id: str
    start: str
    end: str
    kind: Kind
    proof: Literal["bound", "inferred", "lexical"]
    witness: Source


@dataclass(frozen=True)
class Scope:
    principal: str
    project: str


@dataclass(frozen=True)
class Change:
    roots: tuple[str, ...]
    boundaries: tuple[str, ...]
    max_reads: int

    def __post_init__(self) -> None:
        if type(self.max_reads) is not int or not 1 <= self.max_reads <= 4096:
            raise ValueError("read budget must be between 1 and 4096")
        if not self.roots or len(self.roots) + len(self.boundaries) > 512:
            raise ValueError("change requires a bounded set of public roots and boundaries")


@dataclass(frozen=True)
class Packet:
    state: Literal["ready", "incomplete", "denied"]
    revisions: Revisions
    edges: tuple[Edge, ...] = ()
    sources: tuple[Node, ...] = ()
    unresolved: tuple[str, ...] = ()
    blocked: tuple[str, ...] = ()
    nodes_read: int = 0
    truncated: bool = False


class Access(Protocol):
    def generation(self, scope: Scope) -> str | None:
        """Return the current generation for an engineering reader."""

    def allows(self, scope: Scope, locator: Locator) -> bool:
        """Check evidence rights for a pinned source before reading it."""


Read = Callable[[Locator], str | None]
_Key = tuple[Revisions, Scope, str, str, Change]


class Index:
    """A trusted adapter supplies typed edges and exact source spans.

    A bound edge carries a witness emitted by a parser or reviewed trace.
    A lexical match cannot stand in for that attestation.
    """

    def __init__(self, revisions: Revisions, nodes: Iterable[Node], edges: Iterable[Edge]) -> None:
        self.revisions = revisions
        catalog = tuple(sorted(nodes, key=lambda node: node.id))
        relations = tuple(sorted(edges, key=lambda edge: edge.id))
        self._nodes = {node.id: node for node in catalog}
        if len(self._nodes) != len(catalog) or len({edge.id for edge in relations}) != len(relations):
            raise ValueError("duplicate graph identity")
        outgoing: dict[str, list[Edge]] = defaultdict(list)
        for node in catalog:
            self._check_revision(node.source)
        for edge in relations:
            self._check_revision(edge.witness)
            if edge.kind not in KINDS or edge.proof not in PROOFS or edge.start not in self._nodes or edge.end not in self._nodes:
                raise ValueError("invalid edge or unrecognized boundary")
            at = edge.witness.locator
            origins = (self._nodes[edge.start].source.locator, self._nodes[edge.end].source.locator)
            if not any((at.repo, at.path, at.blob) == (origin.repo, origin.path, origin.blob) for origin in origins):
                raise ValueError("edge witness is outside its endpoints")
            outgoing[edge.start].append(edge)
        self._outgoing = {key: tuple(value) for key, value in outgoing.items()}
        content = json.dumps(
            [asdict(revisions), [asdict(node) for node in catalog], [asdict(edge) for edge in relations]],
            sort_keys=True,
            separators=(",", ":"),
        )
        self.digest = hashlib.sha256(content.encode()).hexdigest()

    def _check_revision(self, source: Source) -> None:
        locator = source.locator
        if locator.commit != getattr(self.revisions, locator.repo):
            raise ValueError("source is at another revision")


class Analyzer:
    """The reader must resolve a blob and line range from the immutable Git object pair."""

    def __init__(self, access: Access, read: Read) -> None:
        self._access = access
        self._read = read
        self._cache: OrderedDict[_Key, Packet] = OrderedDict()

    def analyze(self, index: Index, scope: Scope, change: Change) -> Packet:
        generation = self._access.generation(scope)
        for previous in tuple(self._cache):
            if previous[1] == scope and previous[2] != generation:
                del self._cache[previous]
        denied = Packet("denied", index.revisions)
        if generation is None:
            return denied
        key = (index.revisions, scope, generation, index.digest, change)
        packet = self._cache.get(key)
        if packet is None:
            packet = self._walk(index, scope, change)
        if self._access.generation(scope) != generation:
            self._cache.pop(key, None)
            return denied
        self._cache[key] = packet
        self._cache.move_to_end(key)
        if len(self._cache) > 64:
            self._cache.popitem(last=False)
        return packet

    def _walk(self, index: Index, scope: Scope, change: Change) -> Packet:
        read: dict[Locator, str | None] = {}
        visited: set[str] = set()
        queue = deque(sorted(set(change.roots)))
        found: dict[str, Node] = {}
        edges: list[Edge] = []
        unresolved: set[str] = set()
        truncated = False

        def permitted(source: Source) -> bool:
            return self._access.allows(scope, source.locator)

        def verified(source: Source) -> bool:
            nonlocal truncated
            location = source.locator
            if location not in read:
                if len(read) == change.max_reads:
                    truncated = True
                    return False
                read[location] = self._read(location)
            return bool(source.quote == read[location])

        while queue:
            node_id = queue.popleft()
            if node_id in visited:
                continue
            visited.add(node_id)
            source = index._nodes.get(node_id)
            if source is None or not permitted(source.source) or not verified(source.source):
                continue
            found[source.id] = source
            for edge in index._outgoing.get(node_id, ()):
                target = index._nodes[edge.end]
                if edge.proof == "lexical" or not permitted(target.source) or not permitted(edge.witness):
                    continue
                if edge.proof == "inferred" or not verified(edge.witness) or not verified(target.source):
                    if edge.id in change.boundaries:
                        unresolved.add(edge.id)
                    continue
                edges.append(edge)
                queue.append(edge.end)

        proven = {edge.id for edge in edges}
        blocked = tuple(sorted(set(change.boundaries) - proven))
        return Packet(
            "ready" if all(root in found for root in change.roots) and not blocked and not truncated else "incomplete",
            index.revisions,
            tuple(sorted(edges, key=lambda edge: edge.id)),
            tuple(sorted(found.values(), key=lambda node: node.id)),
            tuple(sorted(unresolved - proven)),
            blocked,
            len(read),
            truncated,
        )
