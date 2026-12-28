"""Batches that are read when a step needs them, or a few ahead and no further."""

import threading
from collections.abc import Callable, Iterable, Iterator
from queue import SimpleQueue

from ..errors import Refusal

#: Finished batches that may wait, with the one that is being read. None by default: on a CPU the features are worked out in
#: Python, which takes turns with the step, so reading ahead doubled the processor time and saved none (docs/ml/streaming.md).
AHEAD = 0


def cancelled() -> Refusal:
    return Refusal("CANCELLED", "the run was cancelled while it read data")


def ahead[T](
    reads: Iterable[Callable[[], T]], guard: Callable[[], None], halted: Callable[[], bool] = lambda: False, depth: int = AHEAD
) -> Iterator[T]:
    """What each of `reads` gives, in order. At most `depth` results exist that nobody has taken.

    `guard` refuses when the permission is gone and `halted` says that somebody cancelled. Both are asked before each
    read, in the thread that reads. An error comes out at its place in the order. With depth 0 there is no thread.
    Closing this iterator stops the thread before its next read and waits for the read that is under way.
    """

    def one(read: Callable[[], T]) -> T:
        guard()
        if halted():
            raise cancelled()
        return read()

    if depth == 0:
        yield from map(one, reads)
        return
    done: SimpleQueue[tuple[T] | BaseException | None] = SimpleQueue()
    free, closed = threading.Semaphore(depth), threading.Event()

    def work() -> None:
        try:
            for read in reads:
                # The place is taken before the read, so a batch that waits for one doesn't exist yet.
                free.acquire()
                if closed.is_set():
                    return
                done.put((one(read),))
            done.put(None)
        except BaseException as error:  # whatever it is, the reader of the queue has to get it
            done.put(error)

    thread = threading.Thread(target=work, name="read-ahead", daemon=True)
    thread.start()
    try:
        while (got := done.get()) is not None:
            if isinstance(got, BaseException):
                raise got
            free.release()
            yield got[0]
    finally:
        closed.set()
        free.release()
        thread.join()
