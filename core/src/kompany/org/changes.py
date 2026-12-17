"""What changes between two statutes, field by field, with what widens the permissions marked.

Pure: it compares two documents in canonical form and knows nothing of the database. A path names a field by the
document's own names joined with `.`; an element of a collection is named by its id, or by its key, in brackets:
`budget.monthly`, `extensions[github]`, `agents[dev].tools[delivery]`, `actions[github.create_pull_request].caps[day]`
(the cap's value is its maximum). An element that appears or disappears is one change, with the whole element as its
value; an element on both sides is compared field by field. A scalar, a list of scalars, `cadence`, `target`,
`measure` and `deadline` are compared whole.

`widens` says that the change gives more freedom than there was. It is declared in `WIDENS`, one judgement per kind of
path, and nothing else widens: a rule or a grant that is taken away narrows, because an action without a rule is
forbidden. The phases and the goals have an order of their own: when the elements on both sides come in another
order, the collection itself has a change, with the ids in their order as its values.
"""
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any, Literal

from kompany.ledger.chain import canonical_json

ADDED, REMOVED, CHANGED = "added", "removed", "changed"
ChangeKind = Literal["added", "removed", "changed"]

# The classes of an action from the most closed to the most open.
CLASS_ORDER = ("forbidden", "approval", "free")


@dataclass(frozen=True)
class Change:
    path: str
    kind: ChangeKind
    before: Any
    after: Any
    widens: bool


class _Absent:
    """A side that does not have the element, as opposed to a JSON null."""


ABSENT = _Absent()


@dataclass(frozen=True)
class Whole:
    """A value compared as it is."""


@dataclass(frozen=True)
class Fields:
    """An object whose named fields are compared one by one."""

    fields: dict[str, "Shape"]


@dataclass(frozen=True)
class Items:
    """A collection whose elements are told apart by a key; `index` gives the elements by key, in their order."""

    index: Callable[[Any], dict[str, Any]]
    element: "Shape"
    ordered: bool = False


Shape = Whole | Fields | Items

WHOLE = Whole()


def _by_id(items: list[dict[str, Any]]) -> dict[str, Any]:
    return {item["id"]: item for item in items}


def _by_period(caps: list[dict[str, Any]]) -> dict[str, Any]:
    return {cap["per"]: cap["max"] for cap in caps}


def _by_key(items: dict[str, Any]) -> dict[str, Any]:
    return items


DOCUMENT = Fields(
    {
        "schema": WHOLE,
        "mission": WHOLE,
        "extensions": Items(_by_key, WHOLE),
        "phases": Items(_by_id, Fields({"name": WHOLE, "plan_confirmation": WHOLE}), ordered=True),
        "agents": Items(
            _by_id,
            Fields(
                {
                    "name": WHOLE,
                    "role": WHOLE,
                    "reports_to": WHOLE,
                    "model": WHOLE,
                    "tools": Items(_by_key, WHOLE),
                }
            ),
        ),
        "actions": Items(
            _by_key,
            Fields(
                {
                    "class": WHOLE,
                    "caps": Items(_by_period, WHOLE),
                    "arguments": Items(_by_key, Fields({"one_of": WHOLE})),
                }
            ),
        ),
        "budget": Fields({"currency": WHOLE, "monthly": WHOLE, "unknown_cost": WHOLE}),
        "approver": WHOLE,
        "goals": Items(
            _by_id,
            Fields(
                {
                    "title": WHOLE,
                    "description": WHOLE,
                    "deadline": WHOLE,
                    "target": WHOLE,
                    "measure": WHOLE,
                    "responsible": WHOLE,
                    "for": WHOLE,
                    "cadence": WHOLE,
                    "state": WHOLE,
                }
            ),
            ordered=True,
        ),
    }
)


def _same(before: Any, after: Any) -> bool:
    """Equality of JSON values as the canonical form tells them: `1` and `true` are not the same value."""
    return canonical_json(before) == canonical_json(after)


def _gains(before: Any, after: Iterable[Any]) -> bool:
    """Whether `after` holds a value that `before` does not (`before` is empty when the list is new)."""
    known = {canonical_json(value) for value in (before if isinstance(before, list) else [])}
    return any(canonical_json(value) not in known for value in after)


def _raised(kind: str, before: Any, after: Any) -> bool:
    return kind == CHANGED and after > before


def _class_opened(kind: str, before: Any, after: Any) -> bool:
    return kind == CHANGED and CLASS_ORDER.index(after) > CLASS_ORDER.index(before)


# The judgement of each kind of path, by its rule: the path with every key of a collection written as `[]`.
WIDENS: dict[str, Callable[[str, Any, Any], bool]] = {
    "extensions[]": lambda kind, before, after: kind != REMOVED,
    "agents[]": lambda kind, before, after: kind == ADDED and any(after["tools"].values()),
    "agents[].tools[]": lambda kind, before, after: kind != REMOVED and _gains(before, after),
    "actions[]": lambda kind, before, after: kind == ADDED and after["class"] != "forbidden",
    "actions[].class": _class_opened,
    "actions[].caps[]": lambda kind, before, after: kind == REMOVED or _raised(kind, before, after),
    "actions[].arguments[]": lambda kind, before, after: kind == REMOVED,
    "actions[].arguments[].one_of": lambda kind, before, after: kind == CHANGED and _gains(before, after),
    "budget.monthly": _raised,
    "budget.unknown_cost": lambda kind, before, after: kind == CHANGED and (before, after) == ("stop", "approval"),
    "phases[].plan_confirmation": lambda kind, before, after: kind == CHANGED and before is True and after is False,
}


def changes(before: dict[str, Any] | None, after: dict[str, Any]) -> list[Change]:
    """The changes from `before` to `after`, sorted by path; with no `before` every top-level field is added."""
    return sorted(_compare("", "", DOCUMENT, {} if before is None else before, after), key=lambda change: change.path)


def _compare(path: str, rule: str, shape: Shape, before: Any, after: Any) -> list[Change]:
    if isinstance(shape, Whole) or before is ABSENT or after is ABSENT:
        change = _whole(path, rule, shape, before, after)
        return [] if change is None else [change]
    if isinstance(shape, Fields):
        return [
            change
            for name, inner in shape.fields.items()
            for change in _compare(
                _dot(path, name), _dot(rule, name), inner, before.get(name, ABSENT), after.get(name, ABSENT)
            )
        ]
    old, new = shape.index(before), shape.index(after)
    elements = [
        change
        for key in old.keys() | new.keys()
        for change in _compare(f"{path}[{key}]", f"{rule}[]", shape.element, old.get(key, ABSENT), new.get(key, ABSENT))
    ]
    return elements + _order(path, shape, list(old), list(new))


def _order(path: str, shape: Items, old: list[str], new: list[str]) -> list[Change]:
    """A change of the collection when the elements it keeps come in another order; a new order never widens."""
    if not shape.ordered or [key for key in old if key in new] == [key for key in new if key in old]:
        return []
    return [Change(path, CHANGED, old, new, False)]


def _whole(path: str, rule: str, shape: Shape, before: Any, after: Any) -> Change | None:
    if before is ABSENT and after is ABSENT:
        return None
    if before is ABSENT:
        kind = ADDED
    elif after is ABSENT:
        kind = REMOVED
    elif _same(before, after):
        return None
    else:
        kind = CHANGED
    return Change(
        path,
        kind,
        None if before is ABSENT else before,
        None if after is ABSENT else after,
        _widens(rule, shape, kind, before, after),
    )


def _widens(rule: str, shape: Shape, kind: str, before: Any, after: Any) -> bool:
    """A part that has no judgement of its own widens when something inside it, as it is added, does."""
    judge = WIDENS.get(rule)
    if judge is not None:
        return judge(kind, before, after)
    if kind != ADDED:
        return False
    if isinstance(shape, Fields):
        return any(
            _widens(_dot(rule, name), inner, ADDED, ABSENT, after[name])
            for name, inner in shape.fields.items()
            if name in after
        )
    if isinstance(shape, Items):
        return any(_widens(f"{rule}[]", shape.element, ADDED, ABSENT, element) for element in shape.index(after).values())
    return False


def _dot(path: str, name: str) -> str:
    return f"{path}.{name}" if path else name
