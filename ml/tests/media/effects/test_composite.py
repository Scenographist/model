from dataclasses import replace

import numpy as np
import pytest

from scenographist_ml.media.effects import Array, Graph, Pass, Picture, Plane, Registration, composite, read_pass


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
