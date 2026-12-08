# T7 (stretch) — Counting cars per minute from a CHART camera: feasibility notes

**Notes only. No models downloaded, no detection run (per handoff — Justin's call).**
All stream facts below were verified anonymously on 2026-12-08 with curl + ffprobe/ffmpeg
(ffmpeg 9.0.1, already on this box) against camera `7a00a1dc01250075004d823633235daa`
("I-270 & Old Hundred Rd", CAM-0165, opStatus OK).

## 1. What the feed gives us (verified)

| Property | Value | How verified |
|---|---|---|
| Codec / size | H.264, **704×480** | master playlist `RESOLUTION` + `ffprobe -show_entries stream` |
| Frame rate | container **29.97 fps**; decoded **94 frames in a 3.20 s segment ≈ 29.4 fps** | `ffprobe r_frame_rate=30000/1001`; `ffmpeg -f null -` frame count on `media_w985294052_857.ts` |
| Segment length | ~3.2 s (playlist `TARGETDURATION:15`, segments rotate every 3–4 s) | chunklist |
| Bitrate | ~755 kbps variant | master playlist |
| Burned-in OSD | camera id baked into pixels: `CAM-0165 M` | extracted frame, visual |
| Night behavior | **frame at 22:31 ET is near-black** (CMOS column noise + OSD only, no IR visible) | extracted `cam_frame.jpg`, visual |
| Transmission artifacts | 2 of 2 sampled segments had ~4 corrupted macroblocks each (decodes fine, frames usable) | ffmpeg decode errors |
| Frame extraction paths | (a) ffmpeg on downloaded `.ts`; (b) in-browser `hls.js → video → canvas drawImage` (untainted: segments send `Access-Control-Allow-Origin: *`) | curl headers + ffprobe |
| JPEG size | ~30 KB per 704×480 frame at q3 | extracted frame |

## 2. Do the terms allow automated processing? (quoted)

From `sources.md` #2/#4 (CHART feeds, incl. cameras):

> "Terms: no explicit data license on the feed or its page; site footer reads
> '© Copyright chart.maryland.gov. All rights reserved.' The feed is linked publicly
> (no auth) from MDOT's official Data Feeds page `https://chart.maryland.gov/DataFeeds/GetDataFeeds`
> ('Open JSON' buttons). Treat: free to view/use for this project; ask MDOT before redistribution."

Reading: automated counting = a form of *use* of a publicly linked, no-auth feed —
within the "free to view/use for this project" treatment. **Publishing or
redistributing derived counts is the red line** → "ask MDOT before redistribution"
applies. That call is Justin's, not mine. (MDOT site copyright notice is the only
stated term; there is no explicit data license either way.)

## 3. Would a small local detector work on this footage?

- **Resolution/fps:** 704×480 @ ~30 fps is comfortable for a YOLO-class nano model
  (letterbox to 640×640; YOLOv8n/YOLO11n run >100 fps on an RTX 4090 via TensorRT/
  ONNX — real-time 30 fps counting with headroom). Vehicle-class detection at this
  resolution is standard for highway cameras.
- **The real problems are not the model:**
  1. **Night:** verified near-black frames at 22:31 ET → counting must be
     daytime-only (or find IR-equipped cameras; unknown per camera). A quality gate
     (mean brightness / variance per frame) skips night frames automatically.
  2. **Per-camera calibration is the cost:** each camera needs a counting line/zone
     (ROI polygon + direction). 168 DC-area cameras → pilot 3–5 first; this is
     manual labor per camera, not compute.
  3. **OSD burn-in:** mask the `CAM-xxxx` text region so it never registers as motion.
  4. **Corruption:** gate on decoder error count / frame quality; live TS feeds drop
     macroblocks (verified above).
  5. **Occlusion/shadows/rain:** standard tracking failure modes; ByteTrack-class
     tracker (centroid-IoU association) handles brief occlusions; per-minute rate is
     a flow estimate, not a census — say so in any output.
- **Counting method:** detections → tracker (assign ids across frames) → cross a
  virtual line in a time window → count/window = vehicles per minute. No model
  training needed; COCO-pretrained nano models detect `car`/`truck`/`bus` zero-shot.

## 4. What we'd need (checklist, if Justin green-lights)

1. Frame pull: ffmpeg on `.ts` segments (present) or in-browser canvas (verified path).
2. Detector weights: YOLOv8n or YOLO11n export (ONNX/TensorRT) — **download is Justin's call; not done here.**
3. Tracker: ~200-line ByteTrack/Sort implementation (no heavy deps).
4. Per-camera ROI config file (JSON: cameraId → polygon + line + direction).
5. Quality gate: brightness/variance/corruption thresholds (night skip).
6. Validation harness: compare counted flow vs CHART TSS spot speeds
   (`getTSSMapDataJSON.do`, sources.md #5 — mph, re-check at peak hours) and vs
   manual counts on 10-minute daytime samples.
7. Legal check by Justin before anything derived is shared outside this project.

## 5. Verdict

**Technically feasible on this 4090** — resolution, fps and decoder path are all
verified sufficient. The binding constraints are (a) night darkness (daytime-only
counting), (b) per-camera calibration labor, (c) the redistribution-terms call.
Recommended: pilot 2–3 daytime cameras with a nano detector + line-counting, validate
against TSS speeds, and only then decide about scale. Do not build a fleet counter
before the pilot numbers exist.