# Animation performance and playback

In Pose, choose an animation and press Play. The controls appear under the scene for plugin clips, motion runs and Spin. Dragging the timeline pauses on the chosen frame. Space toggles playback when the scene has focus. Escape or Stop restores the original pose. Speed and Loop affect viewing only. Export has its own FPS and frame count.

## Turning a joint

Choose Turn on a ball joint. The red X, green Y and blue Z grips follow the selected part's local axes, and the cube glyph at the pivot says so. Hover a grip to see the axis through the pivot and the direction to drag, and its cone if it has one. Drag along the ring or pull an edge-on grip along the arrows: a wedge fills the turn so far, and the readout beside the grip counts it ("Z +30°"). Hold Shift to see the ticks and snap in 15° steps. Type digits while dragging to set the angle exactly; Enter keeps it and Esc puts the part back. A hinge has a single H grip with a hinge glyph; its readout shows the hinge angle ("H 25°"), and its stops are bars on the ring that turn amber when the drag reaches one. These are the shared rotation gizmo's rules (`docs/plan-rotation-gizmo.md`).

Move's right-drag turns a part in design space with the same rings, shown only while the drag lasts: Z lit at first, X or Y pressed during the drag lights that ring and turns from where the part stands. The rings follow Move's frame switch: in the Model frame they are model space's axes, with the model glyph; in the Part frame they are the part's own, with the cube glyph, and the part turns about its own axis.

![A ball joint's rings in the isometric view: on hover the part-frame glyph and the 25° cone; dragging Z with Shift, the ticks, the wedge and "Z +15°" at the grip](screenshots/pose-rotation.png)

## Focused measurements

Local Node 24 medians in milliseconds. Sampling used 61 frames at 30 fps, two warm-ups and nine alternating trials. Complete sampled output matched the original.

| Sampling workload | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| 80 disjoint parts | 8.55 | 3.44 | 2.49x |
| 200 disjoint parts | 40.00 | 11.77 | 3.40x |
| Three parts, rotating ball, 100k vertices, no supplied centre | 12.76 | 0.70 | 18.23x |
| Three parts, 2,000 keys, no crossing checks | 44.27 | 12.95 | 3.42x |
| Three parts, two keys | 0.50 | 0.43 | 1.16x |

GIF encoding used six 480 by 480 RGB frames, two warm-ups and seven alternating trials. The byte streams matched for all four workloads. The moving disc had a radius of 150 pixels and moved 12 pixels per frame.

| GIF workload | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| Moving disc | 9.07 | 5.40 | 1.68x |
| Changing gradient | 18.81 | 9.73 | 1.93x |
| Noise | 65.21 | 36.48 | 1.79x |
| Stationary disc | 4.35 | 2.82 | 1.54x |

## Revisit

- Profile time to first frame separately from script compilation, mesh transfer and interference checks. Small assemblies save little sampling time.
- Measure GPU frame intervals during orbit and steady playback on integrated and discrete graphics. The viewport now skips duplicate stationary draws between samples and sleeps during offscreen capture. The CPU measurements above cannot establish displayed FPS.
- Measure readback, encoding and file writes separately for full exports. GIF timings exclude rendering. PNG and APNG still use the existing encoders.
