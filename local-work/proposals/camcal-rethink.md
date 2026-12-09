# Camera auto-calibration re-think — how the field does camera-to-map pose fusion

Date: 2026-12-09. Trigger: R3 oracle run on VDOT `va:3642` (Main St & University Dr,
Fairfax) converged to a pose with 66% "paint lines up" that the visual oracle shows is
visibly wrong (overlay crosses the street instead of following the lane paint). Justin:
"results are usually way way way off — take a new look, look at how other vision models
do live sensor fusion."

## 1. Why the current approach fails (diagnosis, with evidence)

Current chain (`sandbox/twinui.js` autoChain + worker): paint mask → undirected
point-to-point chamfer vs aerial paint points → random-restart basin search → gate on
fit %. Four structural weaknesses, each confirmed by an observed failure:

1. **Undirected point cost can't see direction.** Chamfer distance between paint pixels
   ignores which way lines run. A 4-way symmetric intersection has ~4 poses with near-
   equal chamfer scores; the search picks one essentially by noise. Evidence: Fairfax
   run converged to the cross-street axis (overlay horizontal, real paint vertical),
   `local-work/R3-oracle-22163-daytime.png`.
2. **No topology / lane identity.** Paint blobs are matched as anonymous points. Lane
   count, lane width, arrow orientation, stop-line placement — all distinguishing
   structure — are thrown away by the mask.
3. **One-shot batch fit, no temporal fusion.** A single noisy window locks the pose;
   the fit-% gate measures in-basin consistency, not correctness, so a wrong basin
   passes the gate (66% > 45% threshold while visibly misaligned). Production systems
   treat calibration as a continuously monitored estimate with drift handling, not a
   batch fit [7][8][9].
4. **Appearance-dependent cue.** Paint mask works by day, collapses at night; the
   search has no appearance-invariant signal. Motion (vehicles) is visible day and
   night and is used by production roadside systems as "a natural calibration signal
   source" [7].

## 2. What the field actually does (cited patterns)

**Pattern A — structured geometric features with direction and heading.**
Traffic-camera calibration from road geometry uses parallel lane lines → vanishing
point for heading + real-world lane distances for scale [3]. Vehicle localization work
matches camera-detected lane markings to map lanes with point-to-**curve** matching
using distance **plus direction and heading**, not point-to-point [4][5], or registers
tracked lane markings to OSM via ICP with lane-topology probability factors [6].
Takeaway: the matching cost must carry orientation/heading; direction resolves
symmetric ambiguities that point chamfer cannot.

**Pattern B — neural BEV-vs-map matching (the "vision model" route).**
OrienterNet (CVPR 2023, Meta) localizes a single ground image in 3-DoF (x, y, yaw)
with sub-meter accuracy by matching a learned bird's-eye-view rendering of the image
against OpenStreetMap vector maps; supervised only by camera poses [1]. Coarse-to-fine:
a probability volume over poses, then fine matching. Cross-view geo-localization for AR
does the same ground→aerial matching with coarse-to-fine descriptor matching [2].
CMRNet regresses 6-DoF from RGB vs map with a correlation layer from a rough prior [10].
Takeaway: coarse global pose search over a probability volume beats fine random-restart
search; matching learned/semantic BEV structure against the map is robust to paint
quality and lighting.

**Pattern C — traffic flow as a calibration signal + temporal fusion.**
Roadside LiDAR-camera calibration papers use the traffic flow itself to calibrate and
monitor online, with temporal consistency in the optimization and interlaced updates
for 30 fps streams [7]. A highway-surveillance system adds lightweight online camera-
rotation detection (difference hashing) that re-triggers calibration when the viewpoint
changes, plus spatio-temporal filtering to reject pseudo-motion [8]. TUM's multi-camera
traffic localization architecture extracts corresponding targets from HD maps with a
stabilization mechanism against vibration and slow drift [9].
Takeaway: vehicle motion is a first-class, day/night-invariant calibration cue; the
pose estimate should be filtered over time and re-validated continuously.

**Pattern D — browser-feasible ML.**
onnxruntime-web (WebGPU/WebGL/WASM) is production-grade [11]; a 25 MB int8 lane-detection
U-Net already runs in-browser via ORT-web with a public demo [12]; row-anchor lane
models (UFLD family) run ~7 fps on a CPU-only laptop in ONNX [13]. So a small learned
lane/BEV component inside the sandbox is feasible if ever needed — but it is the last
resort, not the first move.

## 3. Proposed re-think (staged; each stage bench-testable alone)

**Stage 0 — structured signal extraction (per frame, ~2–5 Hz, no ML).**
- Keep the paint mask but split white vs yellow families.
- Extract oriented line segments from each family (RANSAC/Hough; line machinery partly
  exists in `linecal.js`).
- Vehicle motion vectors from existing detections (autoCal already watches traffic):
  per-track screen-space velocity.
- Topology tokens: lane-line family count, stop-line/crosswalk blob presence, arrow
  template hits.

**Stage 1 — directed coarse pose search (replaces current chamfer search).**
- Coarse yaw/pitch grid as today, but cost = directed segment-to-map-polyline chamfer
  with heading-alignment term (Pattern A) using map lane edges/centerlines from the
  aerial/OSM data we already cache.
- **Hard constraint:** predicted screen-space flow direction under the candidate pose
  must agree with observed vehicle motion vectors (sign check). This kills the
  Main-St-vs-University-Dr basin by construction: a cross-street pose predicts
  perpendicular flow. Motion is day/night invariant (headlights/taillights move too).
- Output: top-K distinct basins with scores (diversity kept for review/refinement),
  not a single winner from noise.

**Stage 2 — fine refinement + temporal fusion.**
- Point-to-curve ICP / Gauss-Newton over (yaw, pitch, roll, focal, camX, camY) on the
  structured correspondences (Pattern A [4][5]).
- Running-median/EKF over per-frame estimates; DHash-style viewpoint-change trigger to
  re-fit; per-camera pose store with confidence + day/night source tag.
- Night policy: paint cue off → freeze pose cached from the daytime window; motion cue
  stays live for drift monitoring (Pattern C [7][8]).

**Stage 3 — optional neural BEV match (only if Stages 1–2 fall short).**
- OrienterNet-style [1]: render the cached OSM/aerial vector data as a BEV canvas,
  match detected-lane BEV (hand-rolled or tiny int8 net via ORT-web [11][12]) against
  it → 3-DoF probability volume, coarse-to-fine.
- License note: OrienterNet weights are CC-BY-NC [1]; a hand-rolled BEV matcher over
  our own vector data avoids the license entirely and is probably enough for lane
  geometry.

## 4. Bench test plan (before any wiring into map.html)

- Truth set: 3–5 cameras with known-correct poses (Fairfax va:3642 first; add others
  where a manual drag-overlay or aerial inspection gives ground truth).
- New metric replaces "paint lines up %": **basin correctness** (does the chosen pose
  match the truth pose within tolerance) + **basin separation margin** (score of true
  basin vs best wrong basin) + motion-constraint margin alone.
- Gate: Stage 1 must pick the correct basin on every truth camera, day and night frames;
  motion cue alone must separate the Fairfax symmetric intersection.
- Only then Stage 2 refinement is measured as overlay pixel error vs truth pose.

## 5. Open questions for Justin

1. Truth-set cameras: besides Fairfax, which cameras do you trust/recognize? (Or should
   I generate truth by aerial inspection + your eyeballs on the overlay?)
2. Keep the manual drag-dots UX as the fallback/ground-truth input, or retire it?
3. Stage 3 worth prototyping, or commit to geometric Stages 0–2 first? (Recommendation:
   0–2 first; Stage 3 only if Fairfax night or occluded-paint cameras fail.)

## References

[1] Sarlin et al., "OrienterNet: Visual Localization in 2D Public Maps with Neural
    Matching", CVPR 2023. https://openaccess.thecvf.com/content/CVPR2023/papers/Sarlin_OrienterNet_Visual_Localization_in_2D_Public_Maps_With_Neural_Matching_CVPR_2023_paper.pdf
    Code: https://github.com/facebookresearch/OrienterNet (weights CC-BY-NC)
[2] "Cross-View Visual Geo-Localization for Outdoor Augmented Reality".
    https://arxiv.org/html/2303.15676
[3] "Mobile Traffic Camera Calibration from Road Geometry for UAV-Based Traffic
    Surveillance". https://arxiv.org/html/2605.11900
[4] "Mapping and localization using GPS, lane markings and proprioceptive sensors",
    IROS 2013. https://hal.science/hal-00880566/document
[5] Same work, author copy: https://vigir.missouri.edu/~gdesouza/Research/Conference_CDs/IEEE_IROS_2013/media/files/1927.pdf
[6] "Online Map Matching for Complex Roads Using Lane Markings". https://arxiv.org/html/2505.05007v2
[7] "Traffic monitoring research based on roadside LiDAR-camera target-free wide-area
    collaborative calibration", PLOS ONE 2026. https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0356394
[8] "Adaptive calibration and spatio-temporal filtering framework ... highway wrong-way
    driving", Frontiers in Future Transportation 2026. https://www.frontiersin.org/journals/future-transportation/articles/10.3389/ffutr.2026.1935771/xml
[9] "An Online Self-Correcting Calibration Architecture for Multi-Camera Traffic
    Localization Infrastructure", TUM. https://portal.fis.tum.de/en/publications/an-online-self-correcting-calibration-architecture-for-multi-came
[10] "CMRNet: Camera to LiDAR-Map Registration". https://arxiv.org/html/1906.10109v3
[11] ONNX Runtime Web docs. https://onnxruntime.ai/docs/get-started/with-javascript/web.html
[12] Lane-detection U-Net (ResNet-34) TuSimple, int8 ONNX 25 MB, in-browser ORT-web
     demo. https://huggingface.co/haroonx02/lane-detection-unet-resnet34
[13] Ultra-Fast-Lane-Detection-V2 (ONNX, CPU ~7 fps on i5 laptop).
     https://github.com/mlbo/Ultra_Fast_Lane_Detection_V2_Orion-O6