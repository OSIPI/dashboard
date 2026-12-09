import json
import sys

import numpy as np
import osipy
from osipy.common.backend import GPUConfig, set_backend
from osipy.dce import (
    DCEAcquisitionParams,
    compute_t1_vfa,
    fit_model,
    get_model,
    signal_to_concentration,
)

set_backend(GPUConfig(force_cpu=True, n_workers=1))


def dce_batch(raw):
    p = json.loads(raw)
    protocol = p["protocol"]
    vfa = np.asarray(p["vfa"], dtype=float).T[:, None, None, :]
    vfa_input = np.all(np.isfinite(vfa) & (vfa > 0), axis=-1)
    t1 = compute_t1_vfa(
        signal=np.where(vfa_input[..., None], vfa, 0.0),
        flip_angles=protocol["vfaFlipDegrees"],
        tr=protocol["vfaTrMs"],
    )
    t1_valid = vfa_input & t1.quality_mask & np.isfinite(t1.t1_map.values)
    t1_values = np.where(t1_valid, t1.t1_map.values, np.nan)
    maps = [("T1", "ms", t1_values)]
    kinetic_valid = np.zeros(t1_valid.shape, dtype=bool)
    at_bound = np.zeros(t1_valid.shape, dtype=bool)
    trace = None

    if p["model"] != "vfa":
        time = np.asarray(p["time"], dtype=float)
        aif = np.asarray(p["aif"], dtype=float)
        dynamic = np.asarray(p["dynamic"], dtype=float).T[:, None, None, :]
        baseline = protocol["baselineFrames"]
        usable = (
            t1_valid
            & np.all(np.isfinite(dynamic) & (dynamic >= 0), axis=-1)
            & (np.mean(dynamic[..., :baseline], axis=-1) > 0)
        )
        # OSIPY replaces invalid concentrations with zero. Keep invalid inputs out
        # of the fit mask rather than treating those zeros as measured data.
        t1.t1_map.values = t1_values
        concentration = signal_to_concentration(
            np.where(usable[..., None], dynamic, 0.0),
            t1.t1_map,
            DCEAcquisitionParams(
                tr=protocol["dynamicTrMs"],
                flip_angles=[protocol["dynamicFlipDegrees"]],
                baseline_frames=baseline,
                temporal_resolution=protocol["timeStepSeconds"],
                relaxivity=protocol["relaxivity"],
            ),
            method=p["conversion"],
        )
        usable &= np.ptp(concentration, axis=-1) > 0
        if np.any(usable):
            fit = fit_model(p["model"], concentration, aif, time, mask=usable, fitter="lm")
            kinetic_valid = usable & fit.quality_mask
            for param in fit.parameter_maps.values():
                kinetic_valid &= np.isfinite(param.values)
            # An estimate pinned to an OSIPY model bound is not a converged fit.
            for name, (low, high) in get_model(p["model"]).get_bounds().items():
                values = fit.parameter_maps[name].values
                tolerance = 1e-6 * max(1.0, high - low)
                at_bound |= kinetic_valid & (
                    (np.abs(values - low) <= tolerance) | (np.abs(values - high) <= tolerance)
                )
            kinetic_valid &= ~at_bound
            maps += [
                (name, param.units, np.where(kinetic_valid, param.values, np.nan))
                for name, param in fit.parameter_maps.items()
            ]
            if fit.r_squared_map is not None:
                maps.append(("R²", "", np.where(kinetic_valid, fit.r_squared_map, np.nan)))
            if p["trace"] and bool(usable.item()):
                predicted = None
                if bool(kinetic_valid.item()):
                    model = get_model(p["model"])
                    params = np.asarray(
                        [fit.parameter_maps[name].values.item() for name in model.parameters]
                    )
                    predicted = model.predict(time, aif, params)
                trace = {
                    "concentration": concentration.ravel().tolist(),
                    "fitted": clean(predicted) if predicted is not None else None,
                }

    return json.dumps({
        "maps": [{"name": name, "units": units, "values": clean(values)} for name, units, values in maps],
        "t1Valid": t1_valid.ravel().astype(int).tolist(),
        "kineticValid": kinetic_valid.ravel().astype(int).tolist(),
        "atBound": int(np.count_nonzero(at_bound)),
        "trace": trace,
    }, allow_nan=False)


def clean(values):
    return [float(v) if np.isfinite(v) else None for v in values.ravel()]
