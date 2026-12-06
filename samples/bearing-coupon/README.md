# Bearing Print-in-Place Fit Coupon (M6a)

Six print-in-place bearings on the **608 envelope** (`8 × 22 × 7 mm`, pitch ⌀15 mm): three deep-groove ball bearings (7 balls, `Dw = 3.969 mm`) and three NU V-groove roller bearings (9 rollers, `Dw = 4.0 mm`, `Lw = 7.0 mm` with 1.2 mm 45° cones at both ends), each at radial clearances of **0.15**, **0.20**, and **0.25 mm** per side.

**Print the rollers first.**

## Files

| File | Type | Elements | Clearance (per side) | Rim notches (top face) |
|---|---|---|---:|---:|
| `ball-0.15.stl` | 608 ball (print) | 7 balls, ⌀3.969 mm | 0.15 mm | 1 |
| `ball-0.20.stl` | 608 ball (print) | 7 balls, ⌀3.969 mm | 0.20 mm | 2 |
| `ball-0.25.stl` | 608 ball (print) | 7 balls, ⌀3.969 mm | 0.25 mm | 3 |
| `roller-0.15.stl` | 608 NU V-groove roller (print) | 9 rollers, ⌀4.0 × 7.0 mm | 0.15 mm | 1 |
| `roller-0.20.stl` | 608 NU V-groove roller (print) | 9 rollers, ⌀4.0 × 7.0 mm | 0.20 mm | 2 |
| `roller-0.25.stl` | 608 NU V-groove roller (print) | 9 rollers, ⌀4.0 × 7.0 mm | 0.25 mm | 3 |
| `bearing-coupon.stl` | All six on one plate (flat-bed only) | 2 × 3 grid (balls top row, rollers bottom), 5 mm apart, flat at Z = 0 | 0.15 / 0.20 / 0.25 mm | 1 / 2 / 3 |

## Notch code

Each bearing's outer ring has **1, 2, or 3 notches** cut into its top outer rim (0.6 mm wide × 0.4 mm deep, clear of the raceway):

- **1 notch** = 0.15 mm radial clearance
- **2 notches** = 0.20 mm radial clearance
- **3 notches** = 0.25 mm radial clearance

## Print settings

- **Material:** PETG
- **Nozzle:** 0.4 mm
- **Layer height:** 0.2 mm
- **Flat-bed printer:** import `bearing-coupon.stl` (or the individual STLs) flat on a face at Z = 0, **no supports**.
- **45° belt printer (e.g. Ideaformer IR3 V2):** import the **six separate STLs**, not `bearing-coupon.stl`. Turn each one **`rotX +45`** (never `-45`), so the layers run parallel to its face. Turn **supports on** to hold the lower face.
  - Verified on `roller-0.15`, `roller-0.20`, and `roller-0.25` at `rotX +45` with default supports on: **100% of support paths stay below the lower face** (stopping one 0.2 mm Z-gap before the face); **zero** support lands between a roller and a ring, between two rollers, or in the bore. No custom paint or override is needed.
- **Print the rollers first.**

### Note on the ball bearings

Each ball starts **1.515 mm above the bed**, over the **1.19 mm** slot between the lips, with nothing under it. It may fuse to the races. B9's "no support inside" is unproven for balls until the print.

## Regenerating the STLs

Generated from the OCCT kernel (never hand-edited):

```powershell
$env:OCCT_ROOT="D:\occt-8.0.2"; $env:CARGO_BUILD_JOBS="4"
cargo test -p lime-model-occt --lib print_tests::generate_bearing_coupon_stls -- --ignored --nocapture
```

## What to report (for M6b)

After printing and breaking free by hand, record for each of the six bearings (along with printer and orientation):

1. **Feel:** `spins freely` / `stiff` / `fused` / `rattles`
2. **Retention:** whether any balls or rollers fell out (yes / no)
