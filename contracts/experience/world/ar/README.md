# AR calibration and plan fallback

The calibration reference takes a frozen item and its metric dimensions, two surveyed
anchors, a measured floor normal, and an observation window. It levels the world to +Y,
solves yaw and translation and fixes scale at 1:1. Positions stay in metres. Convert each
declared site unit before comparing baselines. Floor tilt beyond ten degrees, unidentified
units, invalid normals and short or near-vertical anchors produce refusals.

A separate assessment compares held-out points, independent metric span and heading, and
an optional repeat survey for drift. It never uses the checks to fit the transform.
A limit is accepted only with its source and a declaration timestamp preceding observations.
Add point measurement uncertainty before making a confident pass or fail. Values whose
error band overlaps a limit remain unknown. The fixture thresholds are 0.04 m position,
2% independent scale error, 2° heading and 0.03 m drift. Those numbers belong to the
synthetic visual-review fixture.

A user-started, authorized session accepts only a fit observed during that entry and within
its validity period. Denial, cancellation, tracking loss, moved origin, take change, page
hide, expiry or reload return to the same object's plan and invalidate the entry epoch.
Tracking restored cannot turn an old alignment into a live overlay. Product owns camera
access and the actual preview.

Field claims require an exact handset or passthrough headset, runtime and build, an approved
operator receipt with held-out residuals and repeat drift, and observed recovery after
tracking loss. Browser doubles may exercise the flow and stay unqualified for field use.
Roll back by discarding the active overlay or reopening the frozen object's plan. The
workflow makes no structural, construction or installation determination.
