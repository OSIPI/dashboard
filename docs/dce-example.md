# Public synthetic DCE example

The dataset library lists the public DCE reference and links to
`/viewer?reference=synthetic-dce-p1` (`/dashboard/viewer?reference=synthetic-dce-p1`
on Pages). The DCE tab uses the same series browser, image viewer, cine,
voxel signal chart, ROI tools and saved-voxel inspector as IVIM. **Analyze** runs
the pinned P1 analysis in browser-local Python. It does not import scans into the local library or
change IVIM or the general local-file importer. The original ZIP
can be downloaded from OSF from either the library or the viewer.

## What opens

OSIPI DCE Challenge **Synthetic_P1, Visit1**, not a clinical perfusion acquisition.
The challenge replaced the RIDER DCE and VFA signals with simulated signals.
The original study also contains acquired anatomical/diffusion series; this
viewer intentionally does not load them.

- Dynamic series: 65 timepoints, each 256 × 256 × 16, 1 × 1 × 5 mm.
- Six separate VFA input stacks: 5°, 10°, 15°, 20°, 25°, 30°.
- Native DICOM rows/columns and increasing LPS z slices, no reorientation,
  registration, interpolation, normalization or smoothing of the source images.
- Native unsigned 12-bit samples in 16-bit explicit-VR little-endian DICOM;
  DICOM stored-bit decoding and declared linear scaling are applied.
- Slice and acquisition navigation, multiview, windowing, voxel and ROI measurements,
  and session-only saved voxels. Plots and CSVs use header elapsed seconds for the
  dynamic series and degrees for VFA, and omit acquisitions that are not loaded.
- VFA images are inputs, not T1 or B1 maps. The analysis below can estimate T1.
  The published AIF is an input, not a result; the published R10 map is not used.

## Public transport, integrity and limits

The **original complete P1 ZIP** remains available from its official resource:

<https://osf.io/download/stmua/>

200,646,930 bytes; SHA256
`fa05af5208b75976918910f2ab2ceb134cd7decb13cc704a261cdd15de98c093`.

The application does **not** fetch/extract this ZIP. Narrow HTTP probes on
2026-12-02 found missing `Access-Control-Allow-Origin` on the OSF/Waterbutler
redirect responses. A terminal download succeeding does not establish a
browser-readable redirect chain. We do not add a proxy, embed expiring signed
object-storage URLs, or bypass CORS.

Instead, the official OSIPI repository already publishes the individual DICOMs:

<https://github.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/tree/21011076eea84f86e60e2b0ca99103e4c0041127/ChallengeDICOMData/Synthetic_Data/Synthetic_P1/Visit1/21-03-1904-BRAINRESEARCH-24118>

The worker requests only fixed, URL-encoded paths from
`https://raw.githubusercontent.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/21011076eea84f86e60e2b0ca99103e4c0041127/`
under that study. An actual GET of the first dynamic DICOM returned HTTP 200,
`Access-Control-Allow-Origin: *`, 133,132 bytes, and bytes identical to the
corresponding OSF ZIP member. No GitHub API calls are needed at runtime.

`frontend/src/lib/imports/dce-catalog.ts` pins SHA256 for the concatenation of
each volume's 16 original DICOM files in lexical filename order. The catalog
was derived from the existing local official ZIP **only during development**;
all 1,136 selected files (1,040 dynamic + 96 VFA) were first matched by size
and Git blob hash against the official GitHub tree
`6fb6646029dbf352c05a08d6285de95a2ff73956`. No MRI bytes are shipped.
To update the catalog, explicitly select a new official commit, inspect its
study/tree and source metadata, match the original files, and recompute these
volume hashes. Do not silently follow `main` or replace a failing hash.

Before any DICOM parsing, the worker verifies the selected volume SHA256.
It then validates encoding, pixel payload bounds, geometry, slice spacing,
acquisition number/time, TR/TE and flip angle. Only this pinned example is
supported; unsupported encodings are rejected, not guessed.

- Four requests concurrently; 140,000 bytes maximum per response.
- 30-second timeout per request; cancellation terminates the worker and fetches.
- One volume is fetched and verified at a time, around 2.1 MB per volume.
  The first opens automatically; thumbnails and step controls fetch others on demand.
  **Load full series** opts into the remaining transfer for the complete plot and
  acquisition cine (about 138 MB total for dynamics). Slice cine needs only one volume.
- Decoded 4 MiB volumes are kept only for the open series (up to 260 MiB for
  dynamics or 24 MiB for VFA). Switching series releases the old image buffers;
  ROIs and saved voxels stay scoped to their series for the current viewer session.
- No up-front contiguous 4D allocation, ZIP extraction, arbitrary URL input, local scan path,
  server/proxy, uploads, new dependencies or persistent scan storage.
- Failed requests/integrity/metadata leave the previous image unchanged.
  Raw GitHub availability, rate limiting, secure-context/browser support and
  local network policy can still prevent loading. Retry or download the original
  for use with external DICOM software; no hidden alternate service is used.
- DCE CSV and SVG export identities use the SHA-256 of the concatenated ordered
  per-volume source hashes; each volume is still verified independently.

## Two distinct time axes

Displayed elapsed seconds are parsed from DICOM `AcquisitionTime`, relative to
the first volume (`074201.112484`). `AcquisitionNumber` identifies the volume;
all 16 slices must have matching time and the expected acquisition number.
P1 visit 1 has header elapsed time 0–304.752521 s, with intervals
4.759982–4.762517 s. This is native header provenance, not fitted timing.

The challenge guidelines specify a **nominal 4.8 s** sampling interval.
The public generation code uses `dt = 4.8/60` minutes for its forward model:

<https://github.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/blob/21011076eea84f86e60e2b0ca99103e4c0041127/DRO_Production/main.py>

Its plotting vector uses endpoint-inclusive `linspace(0, dt*N, N)`, which is
another reason not to infer a quantitative time vector from a plotted axis.
The viewer labels the clocks separately. Kinetic fitting uses the explicit
generation grid `sample_index × 4.8 s`, not the plot or the DICOM clock.
VFA acquisition clock times are not presented as DCE elapsed time.

Dynamic header TR/TE/flip are 3.8 ms / 1.81 ms / 25°.
VFA header TR/TE are 4.43 ms / 2.1 ms. The guideline's rounded dynamic TE
is 1.8 ms; the UI retains the actual 1.81 ms header value.

## Browser analysis

Open **Analyze** in the P1 viewer. Choose a selected voxel, voxelwise ROI,
or whole dataset. VFA-only runs the six-angle OSIPY linear T1 estimator.
For a kinetic run choose Tofts, Extended Tofts, Patlak, 2CXM or 2CUM and
SPGR or linear signal-to-concentration conversion. The pinned **OSIPY 0.1.4**
public APIs run inside a **Pyodide 0.27.7** Web Worker, without a server.

- P1's first five dynamics are baseline, and its documented relaxivity is
  3.9 mM⁻¹s⁻¹. Use the fixed DICOM TRs and flip angles above. The generation
  [script](https://github.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/blob/21011076eea84f86e60e2b0ca99103e4c0041127/DRO_Production/main.py)
  creates the P1 VFA and dynamic inputs from the same synthetic R10 grid.
  The worker validates the hash-pinned source geometry and analysis checks
  the origins and spacing match before combining series. This is not a
  general rule for pairing arbitrary DICOM series.
- The [published P1 AIF](https://github.com/OSIPI/TF6.2_DCE-DSC-MRI_Challenges/blob/21011076eea84f86e60e2b0ca99103e4c0041127/additionalDROData/NIfTI/Synthetic_P1/AIF.txt)
  has 65 plasma concentration samples. Fetch fixed bytes and verify SHA-256
  `fc0793a4328723cc336c3f27384211756678368251617cf3f5b937e0b6f19b1a`.
  Preserve the published baseline noise (including negative values). There
  is no AIF estimation, smoothing, B1 correction or correction for T2\*.
  Dose and administration rate are not inferred.
- The worker preserves OSIPY's T1/kinetic quality masks, keeps invalid maps
  as NaN, and excludes unusable inputs and flat concentration curves before
  kinetic fitting. A voxel whose estimate lies on one of OSIPY's model
  bounds (for example `ve = 1`, `PS = 50` or `vp = 0`) is treated as not
  converged: it stays out of the kinetic validity mask and its maps, and the
  panel and report give the number of voxels excluded this way. The conversion retains OSIPY's built-in nonnegative tissue
  concentration handling. The linear conversion is an approximation, not
  interchangeable with SPGR. The models have different assumptions; running
  them on P1 is not evidence that each is an appropriate model for the tissue.
- Unloaded source volumes are fetched on demand for the run, up to about
  151 MB of public DICOM data for a kinetic run. Reuse already loaded volumes
  from the active series without detaching the viewer buffers. Scope signals
  are transferred to the worker, which fits batches of 256 voxels; batch size
  limits temporary Python work, not total voxels. Browser memory and runtime
  still vary. Cancel stops preparation or terminates the fitting worker.
- Native overlays, NIfTI maps and masks, and a provenance report are available
  on completion. Single-voxel kinetic runs also export a concentration CSV
  on the fitting grid; this is separate from the viewer's raw-signal CSV.
  Results are session-only. This workflow does not support Look–Locker,
  which requires different data with inversion times, or fitting other DCE scans.

## Attribution

The OSF project's official license metadata declares **CC BY 4.0**:

<https://api.osf.io/v2/nodes/u7a6f/>
<https://api.osf.io/v2/licenses/563c1cf88c5e4a3877f9e96a/>

Kazerooni, A. F., Shalom, E., Ahmed, Z., van der Heijden, R., Zhao, M., Kim, H.,
and Sourbron, S. (2021). OSIPI DCE Challenge.
<https://doi.org/10.17605/OSF.IO/U7A6F>

Underlying acquired anatomy: Barboriak, D. (2015), Data From RIDER Neuro MRI,
The Cancer Imaging Archive.
<https://doi.org/10.7937/K9/TCIA.2015.VOSN3HN1>

Challenge guidelines and publication/citation policy:
<https://osf.io/download/qagc3/>. Historical guidelines describe an embargo
until publication; retain the challenge publication and repository citations
when reusing data. The source project README describes its published
supplementary data. The dashboard's MIT license does not relicense these images.

Research use only, not for diagnosis.

## Checks performed during implementation

No application tests were authored, modified or run. No production build,
publication, deployment or personal browser was used.

- Official OSF metadata and bounded HTTP probes: exit 0. OSF ZIP HEAD ended at
  HTTP 200; one-byte GET probes ended at HTTP 206. The intermediate redirect
  responses lacked ACAO, so that chain was not chosen for browser fetch.
- Official pinned raw DICOM GET probes: exit 0, HTTP 200 / ACAO `*`, both for
  dynamic (133,132 bytes) and VFA (133,108 bytes) samples. Bytes matched the
  corresponding original ZIP members. The localhost-origin VFA probe also
  returned ACAO `*`; production-origin dynamic probe did likewise.
- Official Git tree / original ZIP metadata inventory: exit 0 after using
  the bounded study subtree. An initial whole-repository recursive GitHub API
  request failed with HTTP 500 (exit 1). An initial VFA metadata lookup used an
  incorrect filename (`1-001.dcm`, exit 1); inspecting the ZIP inventory established
  the actual `1-01.dcm` convention used by the implementation.
- Focused TypeScript compiler: exit 0:
  `bunx tsc --noEmit --target es2022 --module esnext --moduleResolution bundler --lib es2022,dom --skipLibCheck src/lib/imports/dce-catalog.ts src/lib/imports/dce-demo.ts src/lib/imports/dce-demo.worker.ts`
- Direct `svelte/compiler` client compilation of
  `src/routes/dce-example/+page.svelte` and `src/routes/+page.svelte`: exit 0,
  zero warnings after removing an unsupported explicit canvas role.
- Focused Prettier formatting and `git diff --check`: exit 0.
- Temporary Vite preview: route and worker-module HTTP probes both returned 200
  (exit 0). The preview process later ended at its 120-second tool timeout
  (exit 143); no service remains intentionally running.

The checks above preceded a separately requested screenshot session on
2026-12-02. In isolated headless Playwright, the public-source images loaded
and were captured at dynamic timepoint 21 (95.235 s) and VFA 20°, both on
native slice 8, using display window 0–300. The PNGs were visually inspected;
the only console error was an unrelated favicon 404. Those presentation
captures are not distributed with the source, and no application tests were
authored or run. This observation does not establish all-timepoint, all-angle,
mobile or general DICOM support.

Modern Web Guidance informed credential-free, integrity-checked fetches and
avoiding unsafe DOM sinks.
