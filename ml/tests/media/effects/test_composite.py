from dataclasses import replace

import numpy as np
import pytest

from scenographist_ml.media.effects import Array, Graph, Motion, Pass, Picture, Plane, Registration, composite, read_pass


def figure(frame: int) -> Picture:
    registration = Registration(take="t", scene="s", camera="c", pose=f"camera-at-{frame}", frame=frame, height=2, width=3)

    def plane(samples: Array) -> Plane:
        return Plane(registered=registration, samples=samples)

    near_far = np.array([[1.0, 1.0, 5.0], [5.0, 5.0, 5.0]])
    clear_glass = np.array([[0.0, 1.0, 0.0], [0.0, 0.0, 0.0]])
    mask = np.array([[1.0, 1.0, 1.0], [0.0, 0.5, 1.0]])
    protected = np.array([[0.0, 0.0, 0.0], [0.0, 0.0, 1.0]])
    if frame == 1:
        near_far = np.roll(near_far, 1, axis=1)
        clear_glass = np.roll(clear_glass, 1, axis=1)
    return Picture(
        registered=registration,
        rgb=plane(np.full((2, 3, 3), 0.25)),
        depth=plane(near_far),
        transmission=plane(clear_glass),
        protected=plane(protected),
        masks={"stage": plane(mask)},
    )


def graph(pictures: tuple[Picture, ...]) -> Graph:
    layer = Pass(id="pass", operation="over", parent="reference", opacity=1, depth_m=2, mask="stage", rgb=(1, 0, 0.5), seed=1)
    return Graph(registrations=tuple(p.registered for p in pictures), nodes=(layer,), output="pass")


def test_golden_frames_and_off() -> None:
    pictures = (figure(0), figure(1))
    layers = graph(pictures)
    expected_alpha = (
        np.array([[0, 1, 1], [0, 0.5, 0]]),
        np.array([[1, 0, 1], [0, 0.5, 0]]),
    )
    result = composite(layers, pictures)
    for output, alpha, picture in zip(result, expected_alpha, pictures, strict=True):
        expected = np.tile([0.25, 0.25, 0.25], (2, 3, 1))
        expected[..., 0] += 0.75 * alpha
        expected[..., 1] -= 0.25 * alpha
        expected[..., 2] += 0.25 * alpha
        np.testing.assert_array_equal(output.rgb, expected)
        np.testing.assert_array_equal(output.passes[0][1], expected)
        assert output.registered == picture.registered
    np.testing.assert_array_equal(result[1].rgb - result[0].rgb, (expected_alpha[1] - expected_alpha[0])[..., None] * np.array([0.75, -0.25, 0.25]))
    for output, picture in zip(composite(layers, pictures, enabled=False), pictures, strict=True):
        assert output.rgb is picture.rgb.samples
        assert output.passes == ()


def test_haze_zero_alpha_and_reduced_particles() -> None:
    pictures = (figure(0), figure(1))
    layers = graph(pictures)
    (layer,) = layers.nodes
    haze = replace(layer, id="haze", operation="haze")
    particle = replace(layer, id="particle", operation="particles", parent="haze", opacity=0)
    planned = replace(layers, nodes=(particle, haze), output="particle")
    result = composite(planned, pictures)
    np.testing.assert_array_equal(result[0].rgb[0, 1], [0.625, 0.125, 0.375])
    np.testing.assert_array_equal(result[0].passes[0][1], result[0].rgb)
    stationary = replace(
        pictures[1],
        depth=replace(pictures[1].depth, samples=pictures[0].depth.samples),
        transmission=replace(pictures[1].transmission, samples=pictures[0].transmission.samples),
    )
    moving_particles = replace(planned, nodes=(replace(particle, opacity=1), haze))
    first, second = composite(moving_particles, (pictures[0], stationary), reduced_motion=True)
    np.testing.assert_array_equal(first.rgb, second.rgb)


def test_reject_before_render(monkeypatch: pytest.MonkeyPatch) -> None:
    pictures = (figure(0), figure(1))
    layers = graph(pictures)
    (layer,) = layers.nodes

    def dispatched(*_args: object) -> None:
        pytest.fail("render dispatched before validation finished")

    monkeypatch.setattr(np.random, "default_rng", dispatched)
    with pytest.raises(ValueError, match="cyclic"):
        composite(replace(layers, nodes=(replace(layer, parent=layer.id),)), pictures)
    with pytest.raises(ValueError, match="unknown operation"):
        composite(replace(layers, nodes=(replace(layer, operation="shader"),)), pictures)
    with pytest.raises(ValueError, match="effect fields"):
        read_pass({"code": "arbitrary shader"})
    with pytest.raises(ValueError, match="mask"):
        composite(replace(layers, nodes=(replace(layer, operation="particles"),)), (pictures[0], replace(pictures[1], masks={})))
    with pytest.raises(ValueError, match="registration"):
        composite(layers, (pictures[0], replace(pictures[1], depth=pictures[0].depth)))
    with pytest.raises(ValueError, match="registration"):
        composite(layers, (pictures[0], replace(pictures[1], registered=replace(pictures[1].registered, transfer="sRGB"))))
    with pytest.raises(ValueError, match="dropped"):
        composite(layers, pictures[:1])
    oversized = replace(pictures[0].registered, height=1_000, width=1_000)
    with pytest.raises(ValueError, match="texture"):
        composite(replace(layers, registrations=(oversized, oversized), nodes=(), output="reference"), pictures)


def tracked_pair() -> tuple[Graph, tuple[Picture, Picture]]:
    a, b = figure(0), figure(1)
    first_mask = np.array([[1.0, 0, 0], [1.0, 0, 0]])
    second_mask = np.ones((2, 3))
    # In the current frame x=1 saw x=0 on the preceding frame. Offscreen x=0 cannot use history.
    directions = np.zeros((2, 3, 2))
    directions[..., 0] = -1
    validity = np.array([[1.0, 1, 0], [1.0, 0, 1]])

    def prepare(picture: Picture, mask: Array) -> Picture:
        registered = picture.registered
        return replace(
            picture,
            depth=replace(picture.depth, samples=np.full((2, 3), 5.0)),
            masks={"stage": Plane(registered=registered, samples=mask)},
            illumination=Plane(registered=registered, samples=np.tile([0.5, 1.0, 0.25], (2, 3, 1))),
        )

    a = prepare(a, first_mask)
    b = prepare(b, second_mask)
    b = replace(
        b,
        motion=Motion(
            previous=a.registered,
            backward_px=Plane(registered=b.registered, samples=directions),
            valid=Plane(registered=b.registered, samples=validity),
        ),
    )
    layers = graph((a, b))
    return replace(layers, nodes=(replace(layers.nodes[0], operation="tracked-over"),)), (a, b)


def test_motion_compensation_illumination_and_disocclusion() -> None:
    layers, pictures = tracked_pair()
    first, second = composite(layers, pictures)
    tinted = [0.5, 0, 0.125]  # (1, 0, 0.5) under the registered RGB attenuation.
    baseline = [0.25, 0.25, 0.25]
    np.testing.assert_array_equal(first.rgb, [[tinted, baseline, baseline], [tinted, baseline, baseline]])
    np.testing.assert_array_equal(second.rgb, [[baseline, tinted, baseline], [baseline, baseline, baseline]])
    assert first.screen_effect_delta is None
    assert second.screen_effect_delta == 0.25
    assert second.passes[0][0] == "pass"


def test_reduced_motion_and_effects_off_keep_registered_images() -> None:
    layers, (a, b) = tracked_pair()
    no_motion = replace(b, motion=None)
    _, still = composite(layers, (a, no_motion), reduced_motion=True)
    np.testing.assert_array_equal(still.rgb[1, 0], [0.5, 0, 0.125])
    np.testing.assert_array_equal(still.rgb[1, 2], [0.25, 0.25, 0.25])  # Protected artwork.
    references = (replace(a, illumination=None), replace(no_motion, illumination=None))
    off = composite(layers, references, enabled=False)
    assert all(result.rgb is picture.rgb.samples and not result.passes for result, picture in zip(off, references, strict=True))
    assert off[-1].screen_effect_delta == 0


def test_bad_tracking_never_dispatches(monkeypatch: pytest.MonkeyPatch) -> None:
    layers, (a, b) = tracked_pair()
    motion = b.motion
    assert motion is not None

    def unexpected(*_args: object) -> None:
        pytest.fail("motion dispatched before all registrations were checked")

    monkeypatch.setattr("scenographist_ml.media.effects._track_mask", unexpected)
    for picture, error in (
        (replace(b, motion=None), "requires registered"),
        (replace(b, illumination=None), "requires registered"),
        (replace(b, illumination=a.illumination), "registration"),
        (replace(b, motion=replace(motion, previous=b.registered)), "immediately preceding"),
        (replace(b, motion=replace(motion, backward_px=replace(motion.backward_px, samples=motion.backward_px.samples / 2))), "whole pixels"),
        (replace(b, motion=replace(motion, valid=replace(motion.valid, samples=motion.valid.samples / 2))), "binary validity"),
        (replace(b, motion=replace(motion, backward_px=replace(motion.backward_px, samples=motion.backward_px.samples * 10))), "out of bounds"),
    ):
        with pytest.raises(ValueError, match=error):
            composite(layers, (a, picture))


def test_tracked_effect_keeps_near_opaque_object_and_clear_glass_distinct() -> None:
    layers, (a, b) = tracked_pair()
    depth = np.full((2, 3), 1.0)
    opaque = replace(b, depth=replace(b.depth, samples=depth), transmission=replace(b.transmission, samples=np.zeros((2, 3))))
    glass = replace(opaque, transmission=replace(b.transmission, samples=np.full((2, 3), 0.5)))
    np.testing.assert_array_equal(composite(layers, (a, opaque))[1].rgb[0, 1], [0.25, 0.25, 0.25])
    np.testing.assert_array_equal(composite(layers, (a, glass))[1].rgb[0, 1], [0.375, 0.125, 0.1875])
