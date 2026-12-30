"""Nested parts."""

from __future__ import annotations

from pydantic import BaseModel, Field


class Leaf(BaseModel):
    """A leaf.

    Second paragraph with :class:`~a.b.Leaf` and ``code``."""

    v: int
    note: str | None


class Branch(BaseModel):
    leaf: Leaf
    leaves: list[list[Leaf]]
    maybe: Leaf | None
    maybe_list: list[Leaf] | None
    by_key: dict[str, Leaf | None]
    deep: dict[str, list[dict[str, int]]]


class Box[T](BaseModel):
    item: T
    items: list[T]


class Stamp(BaseModel):
    id: str
    created: str
