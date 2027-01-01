from dataclasses import replace

from scenographist_ml.retrieval.design_assets import (
    AssetVersion,
    Placeholder,
    Reference,
    ReleasedReference,
    Request,
    Scope,
    find,
    prepare_template,
    resolve_reference,
)

ASSET = AssetVersion("exhibition", "surface", "1", "a" * 64)
SOURCE = AssetVersion("exhibition", "master", "2", "b" * 64)
ITEM = Reference(
    ASSET,
    (SOURCE,),
    "material",
    "Glaze",
    attribution=("Author, Glaze",),
    derivative_uses=frozenset({"material-substitution"}),
    texture_maps=frozenset({"normal"}),
    viewpoint="front",
)
SCOPE = Scope("exhibition", "reviewer", "derive", "proposal", "team", "room", "gb")
REQUEST = Request("material", texture_maps=frozenset({"normal"}), viewpoint="front")


def test_exact_revision_and_purpose() -> None:
    def allowed(scope: Scope, asset: AssetVersion) -> bool:
        return scope == SCOPE and asset in (ASSET, SOURCE)

    def use(item: Reference, scope: Scope = SCOPE, transform: str | None = "material-substitution") -> ReleasedReference | Placeholder:
        return resolve_reference([item], scope, REQUEST, ASSET, allowed, derivative_use=transform)

    assert use(ITEM) == ReleasedReference(ASSET, "material", ("Author, Glaze",), "derive", "proposal", "material-substitution")
    assert use(ITEM, replace(SCOPE, purpose="promotion")) == Placeholder(None)
    assert use(ITEM, replace(SCOPE, project="other")) == Placeholder(None)
    assert use(ITEM, transform="recolor") == Placeholder(None)
    assert use(ITEM, transform=None) == Placeholder(None)
    assert use(replace(ITEM, asset=replace(ASSET, revision="2"))) == Placeholder(None)
    assert use(replace(ITEM, attribution=(" ",))) == Placeholder(None)
    assert use(replace(ITEM, texture_maps=frozenset())) == Placeholder(None)
    assert use(replace(ITEM, viewpoint="side")) == Placeholder(None)


def test_ambiguous_descriptor_and_withdrawal() -> None:
    def allowed(_: Scope, __: AssetVersion) -> bool:
        return True

    assert resolve_reference(
        (ITEM, replace(ITEM, title="Another description")),
        SCOPE,
        REQUEST,
        ASSET,
        allowed,
        derivative_use="material-substitution",
    ) == Placeholder(None)
    checked = 0

    def withdrawn(_: Scope, asset: AssetVersion) -> bool:
        nonlocal checked
        if asset == SOURCE:
            checked += 1
        return checked < 2

    assert resolve_reference(
        [ITEM],
        SCOPE,
        REQUEST,
        ASSET,
        withdrawn,
        derivative_use="material-substitution",
    ) == Placeholder(None)
    assert checked == 2


def test_saved_slot_rechecks_fit_ambiguity_and_source_before_return() -> None:
    def allowed(_: Scope, __: AssetVersion) -> bool:
        return True

    sized = replace(ITEM, dimensions_mm=(300, 450, 12), size_resolved=True)
    desired = replace(REQUEST, dimensions_mm=(300, 450, 12))
    wrong = replace(desired, dimensions_mm=(450, 300, 12))
    assert prepare_template([sized], SCOPE, wrong, ASSET, allowed) == Placeholder(wrong.dimensions_mm)
    assert prepare_template([sized, replace(sized, size_resolved=False)], SCOPE, desired, ASSET, allowed) == Placeholder(desired.dimensions_mm)
    assert prepare_template([sized, sized], SCOPE, desired, ASSET, allowed) == sized
    opens = iter((True, False))

    def withdrawing(_: Scope, asset: AssetVersion) -> bool:
        return next(opens) if asset == SOURCE else True

    assert prepare_template([sized], SCOPE, desired, ASSET, withdrawing) == Placeholder(desired.dimensions_mm)


def test_substitution_ranking_checks_all_authorized_descriptors_before_derivative_facets() -> None:
    def allowed(_: Scope, __: AssetVersion) -> bool:
        return True

    use = "material-substitution"
    conflict = replace(ITEM, title="Unlicensed treatment", derivative_uses=frozenset())
    other = replace(ITEM, asset=replace(ASSET, asset_id="second-surface"))
    blank_credit = replace(ITEM, asset=replace(ASSET, asset_id="blank-credit"), attribution=(" ",))
    assert find([ITEM, conflict, other, blank_credit], SCOPE, REQUEST, allowed, derivative_use=use) == (other,)
    assert find([ITEM], replace(SCOPE, action="preview"), REQUEST, allowed, derivative_use=use) == ()
