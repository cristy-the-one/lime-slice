# Plan for 10.8: keep the scene, use the true surface

Status: approved by the owner on 2027-01-02, with D1 to D3 as recommended. Built in 10.8.0: step 1 in #1171, step 2 in #1172,
step 3 in #1173, step 4 in #1174, and step 5 in the pull request that brings this line. It builds on 10.7.0.

**What you get:** faster raytraced films, glass and curves without the 38° guess, and parts that move live in Live RT.

## Why

- Every film frame sends all meshes again and builds the whole tree again. On bloodwork that is 670 ms, against 169 ms of
  tracing (512 px, 64 samples, plain materials).
- The film already knows each part's pose, bakes it into the corners, then works it out again from a triangle
  (`poseBetween`, `src/raytrace-part.ts`).
- Pose shades with the kernel's exact normals (`src/plate-shading.ts`). The raytracer guesses them from STL.

Measured on 10.6.2 with an RTX 5080 laptop card, plain opaque materials. "Send and build" is a frame of 64 px and one
sample; "trace" is what 512 px and 64 samples take on top of it.

| Project | Triangles | Send | Build | Trace |
|---|---|---|---|---|
| bloodwork | 1,596,868 | 151 ms | 519 ms | 169 ms |
| hickory | 1,204,168 | 141 ms | 415 ms | 204 ms |
| dragon | 666,976 | 70 ms | 257 ms | 227 ms |
| anneal | 178,824 | 20 ms | 63 ms | 132 ms |

## Steps, one PR each

1. **Split the scene.** Each shape gets its own tree in its own millimetres, and a small top tree places the parts. The
   same in Rust and CUDA. Lamps and patterns follow the part's pose.
2. **Films and stills over MCP.** Shapes go over once, as plain numbers instead of STL in base64 in JSON. A frame then
   sends only poses, colours, glow and camera. Springs and bearing cages change shape, so only they are sent again.
3. **The window.** Studio and Live RT use the same path. Moving a part in Pose sends its pose, where today the whole scene
   reloads after 180 ms. OptiX must also learn how parts moved, or they smear.
4. **Exact normals.** Taken from the kernel once per shape and kept by mesh hash. Parts without a solid (STL, 3MF) keep the
   38° rule. `smooth: false` stays.
5. **Clean up and measure.** Remove the STL path and `poseBetween`, compare pictures, bump to 10.8.0.

## Done when

- A bloodwork film frame takes under 250 ms, from about 840 ms, with the same settings.
- Stills trace at most 15 % slower. Two trees cost a little per ray; if it is more, the numbers go back to the owner.
- Old and new path give the same picture within the noise, on processor and card, before normals change.
- Anneal looks right without `smooth: false`. The owner sees before and after of anneal, hickory, bloodwork and dragon.
- Cancelling a film, hidden parts, mirrored or scaled parts and moving lamps each have a test.

## The six questions

1. **Stage:** app level; Live RT stays in Pose.
2. **Home:** Raytrace and Live RT, no new button.
3. **Command:** none new; `render_view` and `pose_animate` keep their arguments.
4. **Cannot run:** as today.
5. **Word:** none new.
6. **Undo:** rendering changes nothing in the project; a moved part is undone in Pose with Ctrl+Z.

## Decided

- **D1. Live dragging is in 10.8.** Step 1 makes it cheap, apart from the OptiX part.
- **D2. The first render waits for exact normals**, with progress shown. A plate with 1,000 holes took 5.6 s once; the
  owner's big projects are measured before step 4 is built.
- **D3. Older CUDA libraries are not supported.** The installer ships both together.

## Not in 10.8

- RT cores: they want this same split, so they come next. Lust or Slang is decided then.
- Building parts in parallel.
