# Local DICOM pixel preview

Implements the initial native pixel viewing scope of
[OHIF-41](https://github.com/OSIPI/dashboard/issues/23). In the dataset library,
choose **Import local data**, select DICOM files or a folder, then choose
**View DICOM pixels** on a supported series. Navigate slices or enter a slice
number, and adjust window center and width. **Back to series** or **Close
library** terminates the worker and releases the preview.

## Supported input

| Item | Support |
| --- | --- |
| File container | DICOM Part 10 with readable file meta information. Browse a folder for extensionless files with the `DICM` marker. |
| SOP Class | Classic MR Image Storage (`1.2.840.10008.5.1.4.1.1.4`), one frame per file. |
| Transfer syntaxes | Native Implicit VR Little Endian (`1.2.840.10008.1.2`) and Explicit VR Little Endian (`1.2.840.10008.1.2.1`). |
| Pixel data | Scalar MONOCHROME1/2, 8- or 16-bit allocated words, signed or unsigned stored values, matching native pixel length and even padding. |
| Geometry | One stack with matching study, series, frame of reference, dimensions, orientation and pixel spacing. Unique instance IDs and unique slice positions. |
| Display | Original image row/column order and pixel aspect. Apply declared linear slope/intercept and linear windowing, including MONOCHROME1 polarity. No registration, interpolation or image processing. |

Slice order is the image position projected onto the normal of the row and
column directions, not filename or Instance Number. Only selected files are
shown. Nothing is inferred about absent slices or temporal acquisitions.
The [DICOM Image Plane Module](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.7.6.2.html)
defines these coordinates and the row/column spacing convention.

Compressed or deflated transfer syntaxes, big-endian files, Enhanced MR,
color, multiframe objects, non-MR SOP classes, nonlinear presentation, lookup
tables, and series with repeated spatial positions are not supported. An
unsupported or invalid stack is rejected rather than silently changing its
geometry or pixel encoding. A decode error leaves the previous valid slice
on screen with an error message.

## Local resources and privacy

Discovery parses the header; the preview worker checks each file's metadata
and reads and decodes pixel bytes for only the slice being viewed. The existing
4 MiB pre-pixel parsing budget bounds work on untrusted metadata and sequences;
it is not a limit on total series size or the pixel payload. There is no fixed
slice-count limit. A given canvas still has to fit browser and device resources.

The preview does not save to the dataset library, send files to the local
Python API, or upload data. There is no DICOM conversion, diffusion
metadata inference, scientific fitting or map export. For quantitative IVIM,
use a validated conversion to NIfTI with the correct diffusion sidecars.
This viewer is for research, not diagnosis.
