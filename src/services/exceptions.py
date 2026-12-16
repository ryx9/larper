from __future__ import annotations

from typing import Any


class ServiceError(Exception):
    """Base exception for application service errors."""


class NotFoundError(ServiceError):
    """Raised when a requested note or task does not exist."""


class ValidationError(ServiceError):
    """Raised when input data or a path fails validation."""


class RevisionConflictError(ServiceError):
    """Raised when an operation's base_revision mismatches the server's current revision."""

    def __init__(
        self,
        entity_type: str,
        entity_id: int | str,
        expected_revision: int,
        current_revision: int,
        server_state: dict[str, Any] | None = None,
    ) -> None:
        self.entity_type = entity_type
        self.entity_id = entity_id
        self.expected_revision = expected_revision
        self.current_revision = current_revision
        self.server_state = server_state or {}
        super().__init__(
            f"Revision conflict on {entity_type} {entity_id}: "
            f"expected {expected_revision}, current {current_revision}"
        )
