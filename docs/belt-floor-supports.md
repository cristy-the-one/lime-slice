# Supports on the belt floor

A belt slice forces supports off unless the request sends `belt.floorSupports: true`. Omitted, the flag is absent, and a belt that asked for supports still prints none. The cartesian lock is unchanged.

The planner runs after the plate is rotated so the nozzle plane is horizontal. In that frame the belt is the plane `z = (y + yShift) * tan(angle) - zDrop`, from the same shift `lay_flat` stored on the frame. Printable material on a layer is `y` at or below that plane. Supports that would step through it land on it.

## Decisions

- The flag is opt-in and omitted when off. Honoring `supports: true` on a belt without it would emit horizontal supports onto a bed the printer does not have, and would change existing belt G-code.
- With the flag, the belt frame starts at the plane that meets the belt under the plate's upstream edge, lowered in whole layer steps so the part is cut on the same planes. Starting at the first plane that meets the part left the planes between the belt and an overhang unsliced, so trunks ended mid-air where the part's first layer cut them. Layers before the lowest foot print nothing and are dropped; belt positions count from the first printed layer (`Belt::start`).
- With the flag, trunks and grid columns grow along gravity, which is normal to the belt. Each layer they fall moves them `height * tan(angle)` toward the belt in slice Y, so they stand plumb in the lab. Which surfaces need support is still judged in the slice frame.
- With the flag, tree and grid supports are clipped to the half-plane. A trunk thickens where the belt is under its centre on the next layer, the way a trunk thickens on layer 0, and stops once its whole disk is past the belt. A disk that crosses the plane becomes the largest circle on the printable side that keeps its upstream edge, so the slanted foot stands on the layer above it.
- The plane is not a field of `SliceSettings`. It is mixed into the support grow and paint keys only when the flag is on, so a cartesian key keeps its bytes. Contour keys do not move.
- A raft and floor supports together are refused. Floor supports grow down to the belt, through the pad, and nothing yet decides whether they should stand on the pad instead.
- Support paint and seam paint move with the part. A disk arrives in the part frame, where the pose put it with the mesh (`docs/part-frame.md`). `prepare_belt` then gives it the mesh's move onto the belt: the bed offset, the raft lift, the rotation about X, and the frame's drop and shift (`Frame::pose` in `belt.rs`). The point takes all of it, the normal takes the rotation only, and the radius stays. A disk on a mesh vertex lands on that vertex's laid copy, bit for bit.
- The support grow and paint keys hash the moved disks, so a stroke on a belt regrows only the supports. A cartesian key does not change.
- Support prunes and regrows apply, through the same kept stages as on a flat bed. The skeleton's knots are in the reply frame, with `ls` naming each knot's layer, and its sites stay in the slice frame (`docs/support-edits.md`). A coverage gap stays in the slice frame too: its `z`, `min`, `max`, and `outline` are what a regrow sends back, and the engine grows in that frame, so a regrow runs as on a flat bed. The gap's `tilted` says where the preview draws it. A prune stands the layers it touches on the unclipped layer below, as the build did.
- Compare stays refused on a belt.
- Support edits apply to the planned part, so with copies every copy changes together. The skeleton and the gaps are the first copy's; the reply's `beltCopies` says how far the others sit, and the edit overlay is drawn and picked on each copy (`docs/support-edits.md`).
- `classic` still grows floor supports when the flag is on. It does not force them off.
- A support brim (`supportTreeBrimMm`, every style) lies on the belt. Each layer meets the belt along one line, `y_max(z)`; where that layer's support crosses the line, half a bead inside it, the support stands on the belt. Those pieces over every layer are the feet. The brim is the belt within the brim width of a foot, measured on the belt (`1 / cos(angle)` per slice Y), less the feet and the part grown by the XY gap. Each layer prints its share as one support line along X on its belt line, so a foot widens across the belt on its own layer and along the belt on the layers before and after it. Layers below the belt's start are dropped as before, so a brim upstream of the first foot is cut there.
- Belt anchor lines (`supportBeltAnchorMm`, every style) tie the feet to the belt, the way the start purge line holds the part's first layer. On the layers of the first and last foot along the belt, and of the next foot at least the spacing (10 mm in the app) along the belt from the anchor before, the layer prints one support line along X on its belt line. It runs from the leftmost foot on that line to the rightmost, 5 mm past each, and is printed before the layer's supports. It runs through the sparse support and tree feet it crosses (a support bead that runs along the line on the same layer is cut out of it), but not over a dense interface, a brim, or the part grown by the XY gap, so where the part lies on the belt across the whole line the anchor is gone. A stretch of belt with no foot gets none. The lines are support paths: the preview draws them as support, the estimate counts them, and Print supports gently slows them too. Omitted prints none; a flat bed and `classic` ignore it. Measured on `samples/belt_bridge.stl` (supports at 60°): grid +0.019 g and +6 s, tree +0.015 g and +4 s.

## UI

There is no separate checkbox. On a belt printer, Supports sends `floorSupports: true`, because the belt is the only floor supports can stand on. Unticked, the request omits it. Belt anchor lines (Supports, simple level) are on by default, and Anchor spacing mm (advanced) is 10; the request sends `supportBeltAnchorMm` only on a belt with supports and no raft, so a flat printer's request never changes. Supports and the belt raft replace each other: ticking one clears the other in the same undo step, and a printer picked with a raft clears Supports. A `floorSupports` field in an older saved machine is dropped on load.

## Keeping a contact connected

Automatic belt supports recover hairline edges with at least 18 mm of free
run past the angle allowance plus one bead. **Support thin belt edges** also
asks for shorter strips and widens slender grid columns. A paint blocker or
an explicit bridge rule still applies. A shaft may legitimately land on the
part where the model blocks the route to the belt.

On a belt, a planned narrow grid column now gets a line down its length on
layers where the pinned grid misses it. Narrow interface strips get a line
along the strip for both tree and grid. Classic uses the original scan fill.
When combining shaft layers, the slicer finishes the stack immediately below
an interface even if another shaft continues. This can add material and time.
Neither fix requires needle contacts or a zero Z gap.

## Experimental needle contacts on 45° belts

In Advanced → Supports, enable **Belt needle contacts** for tree or grid supports.
Use a 45° belt without a raft, set **Z gap mm** to **0** and keep at least two
interface layers (Auto gives three). The request field is `supportBeltNeedles`.
It defaults to off. Classic slicing, other angles and automatic or positive
gaps leave it inactive. The switch never changes the gap.

**Try a small coupon first.** Zero gap applies to the whole job. Broad or
otherwise ineligible contacts stay continuous and can fuse to the part.

The [needle experiments](plan-needles.md) motivated a row of short tips on an
existing support. The slicer holds thin edges automatically in this mode. It
keeps the continuous backing, tree limbs, grid columns and belt anchors. Only
the last cross-belt line on a narrow strip at least 4 mm long with matching
backing and no support crossing above gets tips. Each tip runs one line width
at up to 20 mm/s. The two end tips reach the original endpoints, with at most
2 mm between centres. Widths above 0.8 mm retain the full line.

For a reproducible check, run
`cargo test -p lime-slice-core --test integration belt_needle -- --nocapture`.
The side ledge at 0.2 mm layers and 0.45 mm width with 10 mm anchors gives
13 tips over 24.45 mm for both styles. Compare against holding thin edges at
the same gap. The test checks preview and G-code. For a physical comparison,
print both variants in the same orientation and look for missed starts,
sag between contacts, scars and removal force. The slicer estimates cannot
predict separation or stringing.
