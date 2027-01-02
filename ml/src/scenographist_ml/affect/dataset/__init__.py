"""Rights-aware, deliberately synthetic data for experiential evaluation."""

from .authority import ProjectionRights
from .catalogue import read_catalogue
from .dataset import Dataset, open_dataset
from .holdout import Custody, independent_offer, reservation
from .study import StudySource

__all__ = ["Custody", "Dataset", "ProjectionRights", "StudySource", "independent_offer", "open_dataset", "read_catalogue", "reservation"]
