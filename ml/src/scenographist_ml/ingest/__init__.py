"""Research and code text that the control plane cleared for one use (#218).

Nothing in this package opens a file, unpacks an archive or parses a table. That
happens in TypeScript, behind the quarantine. What arrives here is a projection:
canonical JSON with records that hold a right for exactly this use.
"""

from .projection import LIMITS, SERVED, Item, Locator, Projection, read_projection
from .store import Derived, ProjectionStore, Received

__all__ = ["LIMITS", "SERVED", "Derived", "Item", "Locator", "Projection", "ProjectionStore", "Received", "read_projection"]
