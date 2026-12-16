from __future__ import annotations

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from src.services import auth_service

_bearer = HTTPBearer(auto_error=False)


async def require_api_auth(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict | None:
    """Enforce Bearer token auth when LARPER_API_TOKEN or DB device tokens exist."""
    if not await auth_service.has_any_active_token():
        return None
    if not credentials or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    verified = await auth_service.verify_api_token(credentials.credentials)
    if not verified:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or revoked bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return verified
