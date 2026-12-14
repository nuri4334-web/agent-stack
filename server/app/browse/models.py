from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class RefreshRequest(BaseModel):  # POST /api/browse/refresh (S6-09)
    model_config = ConfigDict(extra="forbid")

    source: Literal["slack", "jira"]
    target: str = Field(min_length=1, max_length=100)
