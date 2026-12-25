// Open CASCADE operations (kernel.cpp) that the history tree (tree.cpp) builds its nodes with.
// This file is Lime Slice (MIT). It calls the LGPL library; the notice is third_party/occt/NOTICE.md.

#pragma once

#include <NCollection_List.hxx>
#include <Message_ProgressIndicator.hxx>
#include <Message_ProgressRange.hxx>
#include <NCollection_IndexedDataMap.hxx>
#include <array>
#include <cstdint>
#include <functional>
#include <map>
#include <utility>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include <TopAbs_ShapeEnum.hxx>
#include <NCollection_IndexedMap.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>

#include <BRepTools_History.hxx>
#include <Standard_ErrorHandler.hxx>
#include <NCollection_HArray1.hxx>
#include <NCollection_HSequence.hxx>

namespace lime_occt {

// Open CASCADE 8.0's handle templates. The names are ours.
using ShapeSequence = NCollection_HSequence<TopoDS_Shape>;
using PntHArray1 = NCollection_HArray1<gp_Pnt>;

/// The continuity bounds, in one place: what a patch, a blend and a G2 fillet are built to, and what model_check
/// {surfaces:true} classes an edge by. G0: the gap is under kContinuityGapMm. G1: G0 and the oriented normals meet within
/// kContinuityAngleDeg. G2: G1 and the normal curvature across the edge jumps by at most kContinuityJump per mm.
constexpr double kContinuityGapMm = 1e-4;
constexpr double kContinuityAngleDeg = 0.1;
constexpr double kContinuityJump = 1e-3;

/// The refusal for a step Open CASCADE crashed inside: an access violation, an illegal instruction, or an integer
/// divide by zero that no check of ours can see coming, such as the null edge BRepOffset_Inter2d hands
/// BRepAdaptor_Curve when a wall beside raised lettering is pushed.
extern const char* const kInternalError;

class Timed;

/// Every bridge entry point holds one, through LIME_CATCH_FAULTS: it notes the phase timer open on this thread when the
/// call starts and puts it back when the call's `try` ends, however it ends. Off Windows a fault jumps from inside Open
/// CASCADE straight to the entry point, past the ends of the timers opened between, which would leave this thread's
/// timer stack pointing at a frame that is gone and every later timer adding into it. The mark is made before the jump's
/// landing point (OCC_CATCH_SIGNALS) in the entry point's own frame, which the jump returns to, so it is still whole
/// there, and the failure thrown from the landing point ends it like any other object of that `try`.
class TimingMark {
public:
    TimingMark();
    ~TimingMark();
    TimingMark(const TimingMark&) = delete;
    TimingMark& operator=(const TimingMark&) = delete;

private:
    Timed* const top_;
};

// On MSVC OCC_CATCH_SIGNALS is empty (Open CASCADE defines OCC_CONVERT_SIGNALS only elsewhere): FaultScope does its work.
// The entry points that only copy numbers or free a shape (lime_tree_free, lime_tree_counts, lime_tree_fingerprint…)
// call no Open CASCADE algorithm and go without.
#if defined(_MSC_VER)
/// While alive, a hardware fault on this thread is thrown as a Standard_Failure carrying kInternalError, through the
/// frames between, with their destructors run (this needs /EHa, which build.rs sets). The previous translator comes
/// back at the end of the call.
class FaultScope {
public:
    FaultScope();
    ~FaultScope();
    FaultScope(const FaultScope&) = delete;
    FaultScope& operator=(const FaultScope&) = delete;

private:
    void* previous_;
};
/// Every bridge entry point opens its `try` with this, so a crash inside Open CASCADE refuses the step instead of
/// ending the app. The nearest `catch (const Standard_Failure&)` answers it: an op's own refusal, or the entry
/// point's kInternalError. Here the timers' destructors run as the fault unwinds, so the mark only confirms them.
#define LIME_CATCH_FAULTS \
    const lime_occt::TimingMark lime_timing_mark; \
    const lime_occt::FaultScope lime_fault_scope
#else
/// Sets the handlers once. A fault then jumps to the nearest OCC_CATCH_SIGNALS on its thread, which throws it as a
/// Standard_Failure; a fault outside one goes to the handler that was there before, such as Rust's stack overflow check.
void watch_faults();
/// The mark comes first: it must exist before the setjmp in OCC_CATCH_SIGNALS so the jump finds it alive.
#define LIME_CATCH_FAULTS \
    const lime_occt::TimingMark lime_timing_mark; \
    lime_occt::watch_faults(); \
    OCC_CATCH_SIGNALS
#endif

/// What `hold_mesh_to_surface` found and did: the farthest a side between two triangles was from the surface, and is now,
/// the sides it turned and the points it added inside the face. `again`: part of the face lay flat on its seam, and it
/// was meshed again from its outline. `flat`: it still does.
struct MeshHeld {
    double before = 0.0;
    double after = 0.0;
    int turned = 0;
    int added = 0;
    int surface = 0;
    bool again = false;
    bool flat = false;
};

/// The exact constrained triangulation (src/flat_mesh.rs, handed over by the Rust side): `n` x, y pairs, `nf` segments of
/// the outline (the face on one side), `ni` inner segments (the face on both sides) in; the triangles inside the face
/// out, each counterclockwise, and their count, or -1.
using FlatFaceMesh = int (*)(const double* xy, int n, const int* frontier, int nf, const int* inner, int ni, int* triangles, int capacity);
/// Null until the Rust side has handed it over.
FlatFaceMesh flat_face_mesh();

/// Keep a curved face's mesh within `chord` of its surface (true_mesh.cpp). The points on its edges stay as they are, so
/// it still meets the faces beside it.
MeshHeld hold_mesh_to_surface(const TopoDS_Face& face, double chord);

/// One shape with what was computed from it once. A shape never changes, so its volume, its face
/// and edge numbering, and its description stay valid for as long as a tree node holds it.
struct Held {
    TopoDS_Shape shape;
    NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> faces;
    NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> edges;
    double volume = 0;
    /// Gauss-Kronrod volume with spans at 1e-6 (`exact_volume_gk`). A node's solid never changes, so this is
    /// worked out once. The step guard keeps `volume`, the quick measure.
    mutable double exact_gk = 0;
    mutable bool exact_gk_set = false;
    /// The chord the faces were last meshed at. A reply at that chord meshes nothing again.
    double meshed = 0;
    /// Built from another solid: the faces it shares with that solid carry that solid's mesh, and `made` lists the
    /// others, by index from 1. Then a mesh at a chord the shared faces are already meshed at meshes only around `made`.
    bool built_on = false;
    std::vector<int> made;
    /// The order a mesh reads the faces out in, by index from 1: the faces shared with the solid it was built on in that
    /// solid's order, then `made`. A step then leaves every other face's triangles where they were in the soup, and a
    /// slicer that keys its layers by their triangles plans again only the layers the step reached. Empty is index order.
    std::vector<int> order;
    /// `describe`'s JSON, written by the first reply.
    std::string about;
    /// Each face's `{"areaMm2":…,"normal":[…]}` and each edge's length, as the reply writes them, by index, once
    /// worked out. Empty text is not worked out yet. A solid built from another takes those of the faces and edges
    /// the two share (`inherit_about`), so a step measures only what it changed.
    std::vector<std::string> face_about;
    std::vector<std::string> edge_about;
    /// The Model view's display mesh lives on a copy of `shape`, so its finer triangles never reach the faces of
    /// `shape`, whose mesh is the one committed, sliced and exported. `display_faces[i]` is the copy of face i + 1,
    /// with its orientation; `display_edges[i]` is the copy of edge i + 1; `display_meshed` is the chord the copy was
    /// meshed at, 0 for none yet.
    ///
    /// When built from a parent solid that already had a display mesh, `display_inherited_*` hold ref-counted handles
    /// to that parent's copied faces/edges for sub-shapes shared with the parent (null for faces/edges this step made),
    /// so `display_faces()` can copy and mesh only around `made` instead of copying and re-meshing the whole solid.
    TopoDS_Shape display_shape;
    std::vector<TopoDS_Face> display_faces;
    std::vector<TopoDS_Edge> display_edges;
    double display_meshed = 0;
    double display_inherited_chord = 0;
    std::vector<TopoDS_Face> display_inherited_faces;
    std::vector<TopoDS_Edge> display_inherited_edges;

    /// Drops the surface_at face cache. Defined in kernel.cpp, where that cache lives.
    ~Held();
};

/// One tessellation as the reply sends it, as binary arrays.
struct Mesh {
    /// Nine per triangle: the corners of a triangle soup, wound outward.
    std::vector<float> positions;
    /// Nine per triangle: exact outward unit surface normals at each corner (`BRepLProp_SLProps`). The display mesh, and
    /// the standard mesh when its normals are asked for (`plate_normals`); otherwise empty.
    std::vector<float> normals;
    /// The face index of each triangle.
    std::vector<uint32_t> triangles;
    /// Every edge's polyline, one after another, three per point.
    std::vector<float> edge_points;
    /// Edge `i` is points `edge_offsets[i]` up to `edge_offsets[i + 1]`.
    std::vector<uint32_t> edge_offsets;
};

/// --- Organic surfaces S1: lazy surface inspection (per-vertex curvature scalars, UV isoparms,
/// shared-edge G0/G1/G2 continuity, and NURBS surface health).
struct SurfaceInspect {
    /// One per triangle corner (same order as Mesh::positions / 3): minimum bend radius in mm (1e9 when flat).
    std::vector<float> min_radius_mm;
    /// One per triangle corner: Gaussian curvature K = k1 * k2 (1/mm²).
    std::vector<float> gaussian;
    /// One per triangle corner: signed Mean curvature H = (k1 + k2)/2 (1/mm; negative convex, positive concave).
    std::vector<float> mean;
    /// Line-segment pairs (6 floats per segment) of UV isoparametric curves on curved/freeform faces.
    std::vector<float> iso_points;
    /// JSON object holding `continuity` and `surfaceHealth`.
    std::string meta;
};

char* alloc(const std::string& text);
void route_occt_log();

Held hold_of(const TopoDS_Shape& shape, double volume);
TopoDS_Shape as_solid(const TopoDS_Shape& shape);
bool has_solid(const TopoDS_Shape& shape);
/// False, with the refusal every edit answers, for a shape of surfaces with no closed solid.
bool editable(const TopoDS_Shape& shape, std::string& error);

/// --- 3.1 F9. The step being built stops after `budget_ms` (0: no limit): a boolean or a blend polls it and fails with
/// `deadline_message()`, so a slow step is a refusal, not a killed engine.
void set_deadline(long long budget_ms);
bool past_deadline();
std::string deadline_message();
/// Why a section stopped at its deadline (`set_deadline`), as a sentence.
std::string section_overran();
double volume_of(const TopoDS_Shape& shape);
/// The volume a person or an agent reads: `BRepGProp::VolumePropertiesGK` at 1e-6 with spans, cached on `held`.
double exact_volume_gk(const Held& held);
/// That volume as six-decimal text (`append_num`). The one rounding of the exact volume.
std::string exact_volume_text(const Held& held);
/// Each face integrated about `about` (in parallel), added in order: a part's volume is the sum over its faces, so a swap of faces moves it by the
/// difference of those faces' volumes about one point.
double faces_volume(const std::vector<TopoDS_Face>& faces, const gp_Pnt& about);
/// Mesh the faces unless they are meshed at this chord already, and read the mesh out.
/// `display`: the Model view's finer mesh with analytic normals (mesh_angle_of), on a copy of the shape. Otherwise the
/// mesh every commit, slice and export uses: half a radian, no normals, unless `plate_normals` asks for the analytic
/// normals at its corners too (Prepare and Pose shade the plate mesh with them). The positions, triangles and edges
/// are the same either way.
Mesh tessellate(Held& held, double chord, bool display = false, bool plate_normals = false);
/// The last Hermite patch or blend's own measure at its stations, as JSON, for the tests.
std::string last_fill_report();
/// --- Organic surfaces S1: lazy curvature buffers, UV isoparms, shared-edge G0/G1/G2 continuity, and NURBS health.
SurfaceInspect surface_inspect(Held& held, double chord, bool want_curvature, bool want_isoparms, int iso_count, bool display = false);
/// What a reply says of the shape whatever the chord, as a JSON object: `volumeMm3` (the quick measure the
/// step guard reads), `solid`, `faces` (area and outward normal), and `edgeLengths`. The exact volume is a
/// separate read (`exact_volume_text`), not part of this reply.
std::string describe(Held& held);
/// Give `held` the face and edge measures `from` has worked out for the faces and edges the two share.
void inherit_about(Held& held, const Held& from);
/// Give `held` ref-counted handles to `from`'s display-copied faces and edges for sub-shapes the two share.
void inherit_display(Held& held, const Held& from);
bool measure_distance(
    const Held& held,
    const char* a_kind,
    int a_index,
    const char* b_kind,
    int b_index,
    double& out,
    std::string& error);

TopoDS_Shape read_step(const char* path, std::string& error);
bool write_step(const TopoDS_Shape& shape, const char* path, std::string& error);
/// A display colour, sRGB from 0 to 1 (docs/plan-kicad-parts.md, section 3). `set` false: none.
struct StepColor {
    bool set = false;
    double rgb[3] = {0, 0, 0};
};
/// `solids` as one STEP file of free shapes in this order, each a product named by `names` (the XCAF document writer).
/// The lists have the same length; the schema, units and p-curve mode are `write_step`'s. `colors` is empty, or one a
/// solid: each set colour goes on that solid's own shape, so the file holds a `STYLED_ITEM` for it.
bool write_step_named(
    const std::vector<TopoDS_Shape>& solids,
    const std::vector<std::string>& names,
    const std::vector<StepColor>& colors,
    const char* path,
    std::string& error);
/// One member of a STEP AP242 assembly export (docs/plan-pose-export.md E1).
struct StepAssemblyMember {
    std::string name;
    int parent = -1;
    int part_index = 0;
    double place[12] = {1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0};
    bool has_color = false;
    double color[3] = {0, 0, 0};
};
/// Writes a STEP AP242 assembly tree via XCAF: one product per distinct part and colour, nested sub-assemblies following
/// the joint tree, located instances with names, and optional sRGB colours, each on a product's shape, never on an
/// instance.
bool write_step_assembly(
    const std::string& assembly_name,
    const std::vector<TopoDS_Shape>& parts,
    const std::vector<std::string>& part_names,
    const std::vector<StepAssemblyMember>& members,
    const char* path,
    std::string& error);
/// Reads back an XCAF STEP assembly structure as JSON (`{assemblyName, products, instances}`) for round-trip tests.
std::string read_step_assembly_json(const char* path, std::string& error);
/// The free shapes of a STEP file with their product names, in the file's order (the XCAF document reader). Each name
/// starts with A when the shape is an assembly of components, or S when it is a simple shape.
bool read_step_named(
    const char* path,
    std::vector<std::pair<std::string, TopoDS_Shape>>& out,
    std::string& error);
/// The shape in Open CASCADE's own binary format (BinTools), without triangulation: every number as the
/// kernel holds it, and sub-shapes in the order it numbers them, so a read gives back the same faces and edges.
std::string write_brep(const TopoDS_Shape& shape);
/// A shape `write_brep` wrote. Null, with `error`, when the bytes do not read.
TopoDS_Shape read_brep(const char* data, size_t size, std::string& error);

/// A primitive solid in millimetres, turned by `rx`, then `ry`, then `rz` degrees about its centre.
/// Each kind reads its own fields; docs/step-modeler.md lists them.
struct PrimitiveSpec {
    std::string kind;
    double x = 0, y = 0, z = 0;
    double dx = 0, dy = 0, dz = 0;
    double radius = 0, height = 0;
    double rx = 0, ry = 0, rz = 0;
    /// A cone's top, a torus's tube, a tube's hole.
    double top_radius = 0, tube_radius = 0, inner_radius = 0;
    /// A wedge's top face, along X from `x`.
    double top_x = 0;
    /// A polygon prism: its side count, and its width across corners, or across flats with `flats`.
    double sides = 0, across = 0;
    bool flats = false;
    /// A box's four edges along Z rounded to this radius. 0 keeps them sharp.
    double corner_radius = 0;
};

/// The primitive, built and turned. Null, with `error` in plain words, when a size is out of range.
TopoDS_Shape make_solid(const PrimitiveSpec& spec, std::string& error);

/// `history`, when set, receives the boolean's face history (`Modified` / `Generated`) so a later step can
/// tell a face this boolean only trimmed from a face it created. Null leaves the history unfilled, as before.
/// `before` is the volume of `current`. A fuse that comes back smaller than that volume is built once more;
/// 0 skips that retry.
TopoDS_Shape build_boolean(
    const TopoDS_Shape& current,
    const std::string& which,
    const PrimitiveSpec& tool,
    double& volume,
    std::string& error,
    Handle(BRepTools_History)* history = nullptr,
    double before = 0);
/// Another solid, placed by a rigid matrix, fused with, cut from, or intersected with `current`.
/// `place` is the 3×3 turn row by row, then the move: twelve numbers.
/// `before` is the volume of `current`, as for `build_boolean`.
TopoDS_Shape build_join(
    const TopoDS_Shape& current,
    const TopoDS_Shape& tool,
    const std::string& which,
    const double* place,
    double& volume,
    std::string& error,
    Handle(BRepTools_History)* history = nullptr,
    double before = 0);
/// A hole as its op stores it, in the solid's own frame.
struct HoleSpec {
    double x = 0;
    double y = 0;
    double z = 0;
    /// Into the material. Zero drills straight down, toward −Z.
    double dx = 0;
    double dy = 0;
    double dz = 0;
    double radius = 0;
    double depth = 0;
    /// Cut to wherever the part ends along the axis. `depth` is not read.
    bool through = false;
    /// A wider, shallow bore at the entry.
    bool bore = false;
    double bore_radius = 0;
    double bore_depth = 0;
};
/// `before` is the volume of `current`; `volume` gets the result's.
TopoDS_Shape build_hole(const TopoDS_Shape& current, double before, const HoleSpec& hole, double& volume, std::string& error);
bool blend_build(
    const TopoDS_Shape& current,
    const std::vector<TopoDS_Edge>& edges,
    double size,
    bool chamfer,
    TopoDS_Shape& built,
    double& volume,
    std::string& error);
double largest_blend(const TopoDS_Shape& current, const std::vector<TopoDS_Edge>& edges, double hi, bool chamfer);
/// A chamfer whose first distance `size` runs along `faces[i]` for `edges[i]`: the second is `second` mm with `by_angle`
/// false, else `second` degrees from that face.
bool chamfer2_build(
    const TopoDS_Shape& current,
    const std::vector<TopoDS_Edge>& edges,
    const std::vector<TopoDS_Face>& faces,
    double size,
    double second,
    bool by_angle,
    TopoDS_Shape& built,
    double& volume,
    std::string& error);
/// --- Print transitions. A chamfer on each edge by its own distance along `faces[i]` and its own angle from that face,
/// in degrees.
bool chamfer_angles_build(
    const TopoDS_Shape& current,
    const std::vector<TopoDS_Edge>& edges,
    const std::vector<TopoDS_Face>& faces,
    const std::vector<double>& sizes,
    const std::vector<double>& angles_deg,
    TopoDS_Shape& built,
    double& volume,
    std::string& error);
/// --- Print transitions. Each triangle pushed along its vector into a prism, fused to `current` one after another (or
/// cut from it, with `cut`), and the faces left on one surface merged.
TopoDS_Shape build_wedges(
    const TopoDS_Shape& current,
    const std::vector<std::array<gp_Pnt, 3>>& triangles,
    const std::vector<gp_Vec>& along,
    bool cut,
    double& volume,
    std::string& error);
/// --- Print transitions, lips. The gusset under a lip as a solid of its own: `face` swept along -`build` by `depth`,
/// on the side of the plane through `at` that `keep` points to, less `current`; the piece holding `inside`. `out` gets
/// its volume, its lowest reach along `build` from `at`, 1 when every lowest point of it lies on `current` (0 when one
/// hangs in the air), and one lowest point (3 numbers).
TopoDS_Shape build_lip_gusset(
    const TopoDS_Shape& current,
    const TopoDS_Face& face,
    const gp_Pnt& at,
    const gp_Dir& keep,
    const gp_Dir& build,
    double depth,
    const gp_Pnt& inside,
    double* out,
    std::string& error);
/// --- Print transitions, step 6. `count` stations along `edge`, from its first vertex as oriented, 12 numbers each: the
/// point, the unit tangent, and the outward normals of `face_a` and `face_b` there (zero where one cannot be read).
bool edge_stations(const TopoDS_Edge& edge, const TopoDS_Face& face_a, const TopoDS_Face& face_b, int count, double* out);
/// --- Print transitions, step 6. Each point's signed distance to the face's surface along its outward normal, positive
/// outside the solid; NaN where it does not project.
bool face_distances(const TopoDS_Face& face, const double* points, int count, double* out);
/// --- Print transitions, step 6. One edge's tool: `section` (a closed polygon at the edge's first vertex as oriented)
/// pushed along a straight edge, or swept along a curved one with its binormal held to the build direction. `ext` grows
/// it past its start and its end along the edge's tangent there; a mitred end keeps the side of the plane through
/// `mitre_at` that `mitre_keep` points to.
struct TransitionTool {
    TopoDS_Edge edge;
    bool straight = true;
    std::vector<gp_Pnt> section;
    double ext[2] = {0.0, 0.0};
    bool mitre[2] = {false, false};
    gp_Pnt mitre_at[2];
    gp_Dir mitre_keep[2];
};
/// --- Print transitions, step 6. Every tool built, fused into one (`tools`), then fused to `current` (or cut from it).
/// `touched` gets the faces of `current` the boolean changed or removed; `tools_volume` the tools' own volume.
TopoDS_Shape build_transition_tools(
    const TopoDS_Shape& current,
    const std::vector<TransitionTool>& specs,
    const gp_Dir& binormal,
    bool cut,
    TopoDS_Shape& tools,
    std::vector<TopoDS_Face>& touched,
    double& volume,
    double& tools_volume,
    Handle(BRepTools_History)* history,
    std::string& error);
/// Faces and edges on one surface or curve merged into one. `history`, when set, takes the merge's history after its own.
TopoDS_Shape merge_same_domain(const TopoDS_Shape& shape, Handle(BRepTools_History)* history);
/// `kept` is the negative side of the plane, `other` the positive side. Both are solids on success,
/// and each volume is integrated once, while the pieces are sorted.
bool build_split(
    const TopoDS_Shape& current,
    double x,
    double y,
    double z,
    double nx,
    double ny,
    double nz,
    TopoDS_Shape& kept,
    TopoDS_Shape& other,
    double& kept_volume,
    double& other_volume,
    std::string& error);
/// One solid of a partition and its volume, integrated once.
struct PartitionPiece {
    TopoDS_Shape shape;
    double volume;
};
constexpr size_t kMaxPartitionPieces = 24;
/// True when every edge of `shape`, a degenerate one aside, lies on exactly two faces: the shell has no hole and no
/// fin.
bool every_edge_shared_by_two(const TopoDS_Shape& shape);
/// Cuts `current` along every plane at once, each plane given as x, y, z, nx, ny, nz. The pieces come back in the
/// order of the planes' signs, negative first, the first plane's sign most significant. Each is one valid, closed
/// solid; if any is not, or there are more than `kMaxPartitionPieces`, nothing is returned.
/// --- Split to print, cut profiles (plan sections 6 and 7). One cut's shape, `kind` 0 straight, 1 lap, 2 tongue, 3 zig-zag, 4
/// dovetail; `u` is the cut's U, so V = W × U with W the plane's normal. A lap: `a` is how far the step carries the second
/// flat along W (signed, the side that carries it), `b` where the step sits along V from the plane's origin. A tongue: `a`
/// its width along V, `b` how far it stands along W, `c` the clearance each side, `d` the end gap, `e` the side that carries
/// it (+1 or -1), `f` and `g` its ends along U and `h` its middle along V, all from the origin. A dovetail: the same, `a` the
/// wide end's width, with `angle` its flanks' lean from W in degrees and `slide` 0 for U or 1 for V: its ends `f` and `g` and
/// its middle `h` are along the slide and across it. A zig-zag: `a` its depth along W (signed), `b` the pitch, `c` the flank's
/// lean in degrees, `d` where a period starts along U. A sketch, `kind` 5: an open chain in (U, W) from the plane's origin,
/// starting at (`c`, `d`), each segment `kChainStride` numbers of `chain`: 0 for a line or 1 for an arc, the arc's through
/// point (U, W), and the segment's end (U, W). `a` is where its segments start in the call's chain numbers, `b` how many.
struct PartitionProfile {
    int kind = 0;
    double a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, angle = 0;
    int slide = 0;
    double u[3] = {0, 0, 0};
    std::vector<double> chain;
};
constexpr int kProfileStride = 14;
constexpr int kChainStride = 5;
constexpr int kProfileSketch = 5;
bool build_partition(
    const TopoDS_Shape& current,
    const std::vector<std::array<double, 6>>& planes,
    std::vector<PartitionPiece>& pieces,
    std::string& error,
    const std::vector<PartitionProfile>& profiles = {});
/// The tongue and groove of every cut whose profile is a tongue, on the pieces the plain split made: the tongue fused
/// onto the piece that carries it, the groove, the tongue grown by the clearance and the end gap, cut from its mate.
bool build_tongues(
    std::vector<PartitionPiece>& pieces,
    const std::vector<std::array<double, 6>>& planes,
    const std::vector<PartitionProfile>& profiles,
    std::string& error);
/// --- Split to print, part numbers. One stroke of a number in the label's own U, V: its centre, its length along
/// `angle_deg` from U, as `textStrokes` in src/modeling/text.ts draws it, centred on the label.
struct NumberStroke {
    double u = 0, v = 0, length = 0, angle_deg = 0;
};
/// Each piece's strokes in partition order, the stroke width, how deep the number is cut, how far the label keeps
/// from a face's edge, and each cut's U (the direction the number reads along on its face).
struct PartitionNumbers {
    std::vector<std::vector<NumberStroke>> digits;
    std::vector<std::array<double, 3>> us;
    double width = 0, depth = 0, inset = 0;
};
/// Where a number was cut: on the face of cut `cut` (-1 for a side face), centred at `at`, the face's outward normal.
struct NumberPlace {
    int cut = -1;
    double at[3] = {0, 0, 0};
    double normal[3] = {0, 0, 0};
};
/// Engraves each piece's number on every face it has on a cut plane, where the label fits inside the face less the
/// inset, or, when no cut face has room, on its largest side face that does. A piece with no room anywhere, or whose
/// cut does not give one closed solid, keeps its shape and gets no place. `placed` has one list per piece.
void engrave_numbers(
    std::vector<PartitionPiece>& pieces,
    const std::vector<std::array<double, 6>>& planes,
    const PartitionNumbers& numbers,
    std::vector<std::vector<NumberPlace>>& placed);
/// --- Split to print, connectors (plan sections 7 and 9). One connector on cut `cut`: a dowel (holes in both pieces and a
/// pin), a plug (fused to the `side` piece, +1 positive or -1 negative, with a socket in the mate), or a hardware hole
/// (holes in both pieces, no pin). `a`, `b` are fractions of the section's box along the cut's U and V when `fraction`,
/// and millimetres from the cut's origin otherwise. `radius` is the pin's, the plug's, or half the bought part's
/// diameter; the hole is that plus `clearance`. `depth` is the pin's or the bought part's whole length (each hole takes
/// half of it plus `end_gap`), or how far a plug stands (its socket is `end_gap` deeper). `teardrop` asks for a 45° roof
/// on a hole whose axis lies within 45° of horizontal.
struct JointSpec {
    int cut = 0;
    int type = 0;
    bool fraction = true;
    double a = 0.5, b = 0.5;
    double radius = 0, clearance = 0, depth = 0, end_gap = 0;
    bool teardrop = false;
    int side = 1;
    double height = 0, angle = 0;
    int slide = 0;
    /// A connector on a flat of a shaped cut: `flat` is set, and (`a`, `b`) are millimetres in that flat's own frame. The
    /// flat's plane runs through (`flat_u`, `flat_w`) of the cut's U and W from its origin, square to W turned toward U
    /// by `flat_tilt` degrees, with V along the cut's V and its U along the flat.
    bool flat = false;
    double flat_u = 0, flat_w = 0, flat_tilt = 0;
};
constexpr int kJointStride = 18;
constexpr int kJointDowel = 0;
constexpr int kJointPlug = 1;
constexpr int kJointHardware = 2;
/// A key (`radius` is its width along U, `height` along V) and a dovetail (`radius` its wide end's width, `angle` its flanks'
/// lean in degrees, `slide` 0 for U or 1 for V): a prism fused to the `side` piece and its groove, grown by the clearance and
/// the end gap, cut from the mate.
constexpr int kJointKey = 3;
constexpr int kJointDovetail = 4;
/// What became of one connector: `placed`, or why it was left out, `outside` (its centre is on no cut face of two
/// pieces) or `breaks` (a tool reaches past a piece, or a result is not one valid, closed solid). `at` is its centre on the
/// cut, and `teardrop` whether its holes got the roof.
struct JointResult {
    int status = 0;
    double at[3] = {0, 0, 0};
    bool teardrop = false;
};
constexpr int kJointPlaced = 0;
constexpr int kJointOutside = 1;
constexpr int kJointBreaks = 2;
/// The pin's chamfer at each end, so it starts into its hole (plan section 7).
constexpr double kPinChamfer = 0.5;
/// Builds each connector on the pieces a partition cut, in order, each checked on the real solids; one that fails
/// leaves the pieces as they were and is reported. `us` is each cut's U, and `up` the print's up in the solid's frame,
/// which a teardrop's roof points along. `pins` gets every placed dowel's pin, standing along `up` in a row beside the
/// part, or stays null with none.
void build_joints(
    std::vector<PartitionPiece>& pieces,
    const std::vector<std::array<double, 6>>& planes,
    const std::vector<std::array<double, 3>>& us,
    const std::vector<JointSpec>& joints,
    const gp_Dir& up,
    std::vector<JointResult>& results,
    TopoDS_Shape& pins);
/// A dowel pin standing on `base` along `axis`: `radius`, `length` long, with `kPinChamfer` at each end.
TopoDS_Shape make_pin(const gp_Pnt& base, const gp_Dir& axis, double radius, double length);
/// --- Split to print, the fit coupon (plan section 2, milestone 6). A plate from the origin to `size` with blind holes
/// bored into its front face (y = 0) along +Y, the hole's roof toward +Z when `teardrop`, and labels cut into that face;
/// and the pins that go in the holes, standing along +Z on z = 0. Every hole is a `Geom_CylindricalSurface` of its radius.
struct CouponHole {
    double x = 0, z = 0, radius = 0, depth = 0;
    bool teardrop = false;
};
struct CouponPin {
    double x = 0, y = 0, radius = 0, length = 0;
};
struct FitCoupon {
    double size[3] = {0, 0, 0};
    std::vector<CouponHole> holes;
    /// Strokes of the labels in the front face's X and Z, as `NumberStroke` has them: `u` is X and `v` is Z.
    std::vector<NumberStroke> strokes;
    double stroke_width = 0, engrave_depth = 0;
    std::vector<CouponPin> pins;
};
struct FitCouponResult {
    TopoDS_Shape plate;
    TopoDS_Shape pins;
    double plate_volume = 0, pins_volume = 0;
    /// The volume the labels took from the plate.
    double engraved = 0;
};
bool build_fit_coupon(const FitCoupon& coupon, FitCouponResult& made, std::string& error);
/// A uniform scale about the centre. The result's volume is the original's times `factor` cubed.
TopoDS_Shape build_scale(const TopoDS_Shape& current, double factor, std::string& error);
/// Set origin (docs/plan-kicad-parts.md D7): `point` becomes 0, 0, 0, then the solid turns by `turn` (degrees about X,
/// then Y, then Z) about that new origin. A rigid move: the volume and the faces stay. When `history` is given, each face
/// is recorded as modified into its moved copy, so the faces keep their lineage.
TopoDS_Shape build_set_origin(const TopoDS_Shape& current, const double point[3], const double turn[3], std::string& error,
                              const Handle(BRepTools_History)& history = Handle(BRepTools_History)());

/// A closed outline on a plane. `origin` and `turn` (degrees about X, then Y, then Z) are the plane's frame, as a
/// workplane's: the turn's columns are U, V, and W. `points` is u, v pairs in that plane.
struct ProfileSpec {
    double origin[3] = {0, 0, 0};
    double turn[3] = {0, 0, 0};
    std::vector<double> points;
    /// Splines through the points instead of straight edges. A point listed in `corners` is a sharp corner: the
    /// run between two corners is one spline, and two corners side by side are joined by a straight edge.
    bool smooth = false;
    std::vector<int> corners;
};

// --- K1 profile v2 (loops, arcs, holes). Distinct from ProfileSpec so other packages can edit that struct. ---

/// One edge of a loop, from the previous end (the loop's start, for the first) to `to`.
enum class ProfileSegKind { Line, Arc, Spline, Nurbs };

struct ProfileSeg {
    ProfileSegKind kind = ProfileSegKind::Line;
    double to[2] = {0, 0};
    /// u, v pairs. One pair for an arc, one or more for a spline/nurbs (interior control poles), none for a line.
    std::vector<double> through;
    /// --- Organic surfaces S2: optional NURBS parameters (used when kind == ProfileSegKind::Nurbs).
    int degree = 0;
    std::vector<double> weights;
    std::vector<double> knots;
    std::vector<int> mults;
};

/// A closed loop on the profile plane. The last segment's `to` meets `start`.
struct ProfileLoop {
    double start[2] = {0, 0};
    std::vector<ProfileSeg> segments;
};

/// One cross-section of a loft: a profile on its plane, or, with `radius` above 0, a circle about the plane's origin
/// (an ellipse with `radius_v` above 0, `radius` along U and `radius_v` along V). `loops`, when set, replaces the profile.
struct LoftSection {
    ProfileSpec profile;
    double radius = 0;
    double radius_v = 0;
    /// K1: closed loops instead of `profile`. Empty when the section uses a radius or a profile.
    std::vector<ProfileLoop> loops;
    /// S3: punctual point-apex section (first or last section only).
    bool has_apex = false;
    double apex[3] = {0, 0, 0};
};

/// K1. Read one loop blob from `data`. `used` is how many doubles it consumed. The blob is `encode_loops` in tree.rs:
/// loop count, then each loop as start u, start v, segment count, then each segment as kind (0 line, 1 arc, 2 spline),
/// to u, to v, through count, and the through points.
bool decode_profile_loops(const double* data, int count, std::vector<ProfileLoop>& loops, int& used, std::string& error);

/// The profile pushed `depth` along W (−W when negative), or `depth` centred on the plane with `symmetric`, combined
/// with `current` by `which`. `before` is the volume of `current`; `volume` gets the result's.
TopoDS_Shape build_extrude(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const ProfileSpec& profile,
    double depth,
    bool symmetric,
    double& volume,
    std::string& error);

// --- K3: two-sided depth, draft, and up to a face. Absent on a plain extrude, which stays `build_extrude`. ---

/// Optional ends of an extrude. A flag is false when that field was not sent, and the number is then ignored.
struct ExtrudeExtent {
    /// A distance on the other side of the plane. The prism runs from −`depth2` to `depth` when `depth` is
    /// positive, and from `depth` to +`depth2` when `depth` is negative.
    bool has_depth2 = false;
    double depth2 = 0;
    /// Draft angle in degrees. Positive makes the section smaller as W increases.
    bool has_draft = false;
    double draft_deg = 0;
    /// Stop at this face of `current` instead of at `depth`.
    bool has_up_to = false;
    TopoDS_Face up_to;
};

/// `build_extrude` plus `extent`. All three flags false calls `build_extrude`, so a plain request builds as before.
TopoDS_Shape build_extrude_extent(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const ProfileSpec& profile,
    double depth,
    bool symmetric,
    const ExtrudeExtent& extent,
    double& volume,
    std::string& error);
/// The profile turned `angle_deg` about the in-plane axis through (`axis_u`, `axis_v`) along (`dir_u`, `dir_v`),
/// combined with `current` by `which`.
TopoDS_Shape build_revolve(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const ProfileSpec& profile,
    const double* axis,
    double angle_deg,
    double& volume,
    std::string& error);
/// Exact hits of rays on `held`, as JSON `{"hits":[...]}`. Each ray is origin x, y, z and direction x, y, z.
/// `error` is set when the call itself is refused; a ray that misses is a hit row.
std::string surface_at_json(const Held& held, const double* rays, int count, std::string& error);

/// A solid through the sections in order, smooth or `ruled` (flat between sections), combined with `current` by
/// `which`. `before` is the volume of `current`; `volume` gets the result's.
TopoDS_Shape build_loft(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const std::vector<LoftSection>& sections,
    bool ruled,
    double& volume,
    std::string& error);

// --- K1 profile v2 builders. The point-list builders above are unchanged. ---

TopoDS_Shape build_extrude_loops(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const double origin[3],
    const double turn[3],
    const std::vector<ProfileLoop>& loops,
    double depth,
    bool symmetric,
    double& volume,
    std::string& error);
/// `build_extrude_loops` plus `extent`: a second depth, a draft, or a face to stop at, on loops with arcs, splines,
/// and holes. No extent calls `build_extrude_loops`.
TopoDS_Shape build_extrude_loops_extent(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const double origin[3],
    const double turn[3],
    const std::vector<ProfileLoop>& loops,
    double depth,
    bool symmetric,
    const ExtrudeExtent& extent,
    double& volume,
    std::string& error);

/// The tools, each built alone, meeting `current` in one boolean by `which`, checked as one tool is: a cut or fuse
/// that changes nothing and a fuse that leaves a separate body are refused. `noun` names the edit in those sentences.
/// With no `current`, the tools fused are the new solid.
TopoDS_Shape combine_profile_tools(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const std::vector<TopoDS_Shape>& tools,
    const char* noun,
    double& volume,
    std::string& error);

/// --- Organic surfaces S2: exact 3D curve specification (`Curve3D`) for `build_sweep` (and later S3–S5 rails/patches).
enum class Curve3DSegKind { Line, Arc, Spline, Nurbs };

struct Curve3DSeg {
    Curve3DSegKind kind = Curve3DSegKind::Line;
    double to[3] = {0, 0, 0};
    /// x, y, z triples between previous end and `to` (1 for Arc, 1+ for Spline, 0+ for Nurbs interior poles).
    std::vector<double> pts;
    int degree = 0;
    std::vector<double> weights;
    std::vector<double> knots;
    std::vector<int> mults;
};

struct Curve3DSpec {
    /// 0 = Polyline, 1 = Spline, 2 = Nurbs, 3 = Segments, 4 = Solid edge indices.
    int kind = 0;
    bool closed = false;
    int degree = 0;
    double start[3] = {0, 0, 0};
    std::vector<double> pts;
    std::vector<double> weights;
    std::vector<double> knots;
    std::vector<int> mults;
    std::vector<Curve3DSeg> segments;
    std::vector<int> edge_indices;
};

struct SweepSpec {
    std::vector<LoftSection> sections;
    Curve3DSpec spine;
    /// 0 = CorrectedFrenet (default), 1 = Frenet, 2 = FixedBinormal, 3 = an auxiliary spine, 4 = through the sections: the
    /// wall is the loft through them, and the spine is only the way they stand along.
    int mode = 0;
    double binormal[3] = {0, 0, 1};
    /// 0 = RoundCorner (default), 1 = RightCorner (mitred), 2 = Transformed.
    int transition = 0;
    /// Optional [t, scale] pairs along normalized spine 0..1 (Law_Interpol).
    std::vector<double> scale_stations;
    /// Optional smooth total twist along spine in degrees.
    double twist_deg = 0.0;
    bool has_aux_spine = false;
    Curve3DSpec aux_spine;
    /// 0 = flat, 1 = round dome, 2 = point tip. Built on the pipe's own end face.
    int cap_start = 0;
    int cap_end = 0;
    /// How far the dome or tip reaches, in millimetres. 0 uses the round cap's depth.
    double cap_length = 0.0;
};

/// Decode a `Curve3DSpec` blob written by Rust `encode_curve3d`.
bool decode_curve3d(const double* data, int count, Curve3DSpec& out, int& used, std::string& error);

/// True kernel sweep (`BRepOffsetAPI_MakePipeShell`) combined with `current` by `which` (or standalone when `current` is null).
TopoDS_Shape build_sweep(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const SweepSpec& spec,
    const Held* held_for_edges,
    double& volume,
    std::string& error);

/// --- Organic surfaces S3: variable-radius, G2 curvature-continuous, and conic-rho fillets.
struct FilletV2Spec {
    double size = 0.0;
    /// 0 = Circular G1 (default), 1 = Smooth G2 quintic NURBS, 2 = Conic rational quadratic (rho).
    int continuity = 0;
    /// Conic rho in (0.05, 0.95); default 0.5 (parabola).
    double rho = 0.5;
    /// Optional flat [u0, r0, u1, r1, ...] variable-radius stations along edge parameter u in [0, 1].
    std::vector<double> variable;
};

bool fillet_v2_build(
    const TopoDS_Shape& current,
    const std::vector<TopoDS_Edge>& edges,
    const FilletV2Spec& spec,
    TopoDS_Shape& built,
    double& volume,
    std::string& error);

/// --- Organic surfaces S3: controlled Loft v2 (apex caps, guide rails, boundary tangency/curvature, closed periodic, degree cap).
struct LoftBoundarySpec {
    /// 0 = Free, 1 = Normal, 2 = Tangent, 3 = Curvature.
    int kind = 0;
    bool has_dir = false;
    double dir[3] = {0, 0, 1};
    double tension = 1.0;
};

struct LoftV2Spec {
    std::vector<LoftSection> sections;
    bool ruled = false;
    std::vector<Curve3DSpec> guides;
    LoftBoundarySpec start_cond;
    LoftBoundarySpec end_cond;
    bool closed = false;
    bool smoothing = false;
    int max_degree = 0;
};

TopoDS_Shape build_loft_v2(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const LoftV2Spec& spec,
    const Held* held_for_edges,
    double& volume,
    std::string& error);

/// A recipe's queued fuses or cuts (docs/plan-native-recipes.md 7.1): the tools, whose boxes are apart, meet `current`
/// in one boolean, checked as `combine_profile_tools` checks several. `missed[i]` is 1 for a tool that changed nothing
/// (every one of its faces is gone from the result), which alone would have been refused.
TopoDS_Shape combine_tools_checked(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const std::vector<TopoDS_Shape>& tools,
    bool merge,
    double& volume,
    std::string& error,
    std::vector<int>& missed);

/// What `build_extrude_cells` did with its cells: built, clipped by the region, left out (outside it, under the
/// smallest area, or failing to build), and each corner it rounded as full, reduced, or left sharp.
struct CellCounts {
    int cells = 0;
    int clipped = 0;
    int outside = 0;
    int small = 0;
    int failed = 0;
    int full = 0;
    int reduced = 0;
    int sharp = 0;
    std::string first_failure;
};

/// A lattice of cells in one boolean (docs/plan-recipe-ingredients.md I20). Each outline in `loops`, with its holes,
/// is one cell: clipped to the region `clip` (loops on the same plane; none clips nothing), left out under `min_area`
/// mm², its corners rounded to `corner_radius`, then pushed by `depth` and `extent` (a second depth or a draft, not a
/// face). Every cell's tool meets `current` in one boolean by `which`. A cell that does not build is left out and
/// counted; none left is a refusal.
TopoDS_Shape build_extrude_cells(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const double origin[3],
    const double turn[3],
    const std::vector<ProfileLoop>& loops,
    const std::vector<ProfileLoop>& clip,
    double depth,
    bool symmetric,
    const ExtrudeExtent& extent,
    double corner_radius,
    double min_area,
    CellCounts& counts,
    double& volume,
    std::string& error);
TopoDS_Shape build_revolve_loops(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const double origin[3],
    const double turn[3],
    const std::vector<ProfileLoop>& loops,
    const double* axis,
    double angle_deg,
    double& volume,
    std::string& error);
TopoDS_Shape build_loft_loops(
    const TopoDS_Shape& current,
    double before,
    const std::string& which,
    const std::vector<LoftSection>& sections,
    bool ruled,
    double& volume,
    std::string& error);
/// The sealed hollows and loose pieces `built` has that `from` did not, as JSON fields without braces: `voids`, each
/// a box, and `pieces`, each a box with its volume and its gap to the largest body. Empty when there are none.
std::string piece_report(const TopoDS_Shape& from, const TopoDS_Shape& built);
/// `current` hollowed to walls `thickness` thick, inward, with `open` removed.
TopoDS_Shape build_shell(
    const TopoDS_Shape& current,
    double before,
    const std::vector<TopoDS_Face>& open,
    double thickness,
    double& volume,
    std::string& error);
int count_of(const TopoDS_Shape& shape, TopAbs_ShapeEnum kind);
/// For each edge of `edges`: 1 convex, 2 concave, 0 anything else (smooth, a seam, or on one face).
std::vector<int> edge_kinds(const TopoDS_Shape& shape, const std::vector<TopoDS_Edge>& edges);

// --- K4: faceExtrude, moveFaces, faceLoops. Keep this block together. ---

/// One face of a `moveFaces`, offset `distance` along the solid's outward normal.
struct FaceOffset {
    TopoDS_Face face;
    double distance = 0;
};

/// The face extruded along its outward normal. Positive distance is fused on, negative is cut out.
/// `draft_deg` of 0 and a null `up_to` build a prism; a draft or a stop-face uses a feature prism.
TopoDS_Shape build_face_extrude(
    const TopoDS_Shape& current,
    double before,
    const TopoDS_Face& face,
    double distance,
    double draft_deg,
    const TopoDS_Face* up_to,
    double& volume,
    std::string& error);
/// The faces offset by `FaceOffset::distance`; every other face stays, and the neighbours extend or trim. A flat face
/// beside a round slides with it, which sets `slid`: before 8.8 the distance went over to the round and past it.
TopoDS_Shape build_move_faces(
    const TopoDS_Shape& current,
    double before,
    const std::vector<FaceOffset>& picked,
    double& volume,
    std::string& error,
    bool& slid);
/// DE2a: `edges` moved by `offset`, each parallel to itself; every flat face beside one turns about its far side, and a
/// round rim's wall becomes a cone (move_edge.cpp). Only the part of the offset across the edge counts. With `stay`, the
/// end of the one edge nearest to it stays and only the other goes, so the edge tilts. Where the part
/// would break, `may_settle` takes the nearest place that works. `placed` is the offset used, or, when it is refused and
/// `nearest` is set, that place. An edge of a bevel that runs round corners only goes along one face: `nearest` with a
/// result says that some of the offset led off it.
TopoDS_Shape build_move_edges(
    const TopoDS_Shape& current,
    const std::vector<TopoDS_Edge>& edges,
    const gp_Vec& offset,
    const gp_Pnt* stay,
    bool may_settle,
    gp_Vec& placed,
    bool& nearest,
    double& volume,
    std::string& error);
/// A step that is asked for at a place, and where it went.
struct Settled {
    TopoDS_Shape shape;
    double a = 0.0;
    double b = 0.0;
};
/// The good place nearest to `a`, `b`, for at most a second: halve the way back from there to the start, walk along the
/// limit towards it, and look once more around it. `at` is null where a place is no good. A null shape when none on the
/// way is good.
Settled settle_near(const std::function<TopoDS_Shape(double, double)>& at, double a, double b);
/// The same along one line, from the start to `a`.
Settled settle_along(const std::function<TopoDS_Shape(double)>& at, double a);
/// DE3: the flat `face` turned by `degrees` about the line through `point` along `axis`, which lies in it. The side a
/// quarter turn on from `axis`, seen from outside, comes out for a positive angle. The neighbours follow, and rounds beside it
/// come off and go on again. `may_settle`, `placed` and `nearest` are as for `build_move_edges`.
TopoDS_Shape build_turn_face(
    const TopoDS_Shape& current,
    const TopoDS_Face& face,
    const gp_Pnt& point,
    const gp_Dir& axis,
    double degrees,
    bool may_settle,
    double& placed,
    bool& nearest,
    double& volume,
    std::string& error);
/// Flat faces moved along their normals by two turns each, one side first and then the other (move_edge.cpp): the
/// neighbours follow as for a turn. Null when a face is not flat, or the part would not be sound.
TopoDS_Shape move_flats_by_turns(const TopoDS_Shape& solid, const std::vector<FaceOffset>& rows);
/// The faces on each side of `edge`, once each: one for a seam.
std::vector<TopoDS_Face> faces_beside(const TopoDS_Shape& solid, const TopoDS_Edge& edge);
/// The faces `a` and `b` run into each other over `edge` without a corner.
bool run_smoothly(const TopoDS_Edge& edge, const TopoDS_Face& a, const TopoDS_Face& b);
/// DE2c: a part without some of its rounds, and the way back (rounds.cpp).
using ShapeNumbers = NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher>;
using FaceOwners = NCollection_IndexedDataMap<TopoDS_Shape, NCollection_List<TopoDS_Shape>, TopTools_ShapeMapHasher>;
struct RoundsPlan;
struct WithoutRounds {
    /// The part without the rounds, and the same rounded again: the part as it was.
    TopoDS_Shape sharp;
    TopoDS_Shape whole;
    /// The faces it had, and what each that is not one of the rounds is on `sharp`, by its number.
    ShapeNumbers before;
    std::map<int, TopoDS_Face> faces;
    /// Step by step, the edges to round.
    std::shared_ptr<const RoundsPlan> plan;

    /// `face` of the part, on `sharp`. Null for one of the rounds.
    TopoDS_Face now(const TopoDS_Face& face) const;
};
/// Takes off the rounds that touch `around`, with the ones that touch those. False when they do not come off cleanly, or
/// when rounding the same edges again does not give the part back.
bool take_rounds_off(const TopoDS_Shape& solid, const std::vector<TopoDS_Face>& around, WithoutRounds& out);
/// A bevel that runs round a corner without a break, as a chamfer all round a plate with round corners: one smooth band,
/// which can only change as a whole.
class BevelBand {
public:
    /// The face all of the band lies along, and how far it reaches on that and on the faces beside it.
    TopoDS_Face shared;
    double on_shared = 0.0;
    double on_other = 0.0;

    /// Reads the band `face` is part of. False when it is part of none, or cannot be taken off and put back exactly.
    bool read(const TopoDS_Shape& solid, const TopoDS_Face& face);
    /// `face` of the part is one of the band.
    bool holds(const TopoDS_Face& face) const;
    /// The point nearest `near` on the corners the band took. `near` itself when there is none.
    gp_Pnt corner(const gp_Pnt& near) const;
    /// The part with the band reaching that far instead. Null where it does not fit.
    TopoDS_Shape at(double shared_reach, double other_reach) const;

private:
    WithoutRounds without_;
    /// The band's faces by number. The same bevel past sharp corners is off as well, and keeps its size.
    std::set<int> band_;
};
/// `changed` is `how.sharp` with a few faces elsewhere: rounds it the same way. Null where a round does not fit any more.
TopoDS_Shape round_again(const TopoDS_Shape& changed, const WithoutRounds& how);
/// The area of `shape`'s faces.
double area_of(const TopoDS_Shape& shape);
/// The rounds `face` was made with, itself among them: those of its radius it runs on into, or with `alone` false every
/// round those touch. Empty when it is no round.
std::vector<TopoDS_Face> rounds_with(const TopoDS_Shape& solid, const TopoDS_Face& face, bool alone);
/// DE3 and DE4 (features.cpp): the faces of the hole, pocket or boss `face` is part of. Empty when it is part of none.
/// `hosts` gets the faces it stands on.
std::vector<TopoDS_Face> feature_of(const TopoDS_Shape& solid, const TopoDS_Face& face, std::vector<TopoDS_Face>* hosts);
/// What `face` is part of, as the app shows it: its faces, the one or two directions it can go in, and what to call it.
struct Feature {
    std::vector<TopoDS_Face> faces;
    std::vector<gp_Dir> along;
    std::string what;
};
/// DE3: false, with the reason, when `face` is part of no hole, pocket or boss that can slide.
bool read_feature(const TopoDS_Shape& solid, const TopoDS_Face& face, Feature& feature, std::string& error);
/// DE3: the hole, pocket or boss `face` is part of, moved by `offset` over the faces it stands on. Only the part of the
/// offset along those counts. It keeps its shape and its size, so the part keeps its volume.
TopoDS_Shape build_move_feature(
    const TopoDS_Shape& current,
    const TopoDS_Face& face,
    const gp_Vec& offset,
    bool may_settle,
    gp_Vec& placed,
    bool& nearest,
    std::string& what,
    double& volume,
    std::string& error);
/// DE4: `picked` taken off, the faces around them closing the gap. Where that cannot be with these alone, the rounds they
/// were made with go too, else the whole hole, pocket, boss, slot or step: `gone` names what went.
TopoDS_Shape build_delete_faces(
    const TopoDS_Shape& current,
    const std::vector<TopoDS_Face>& picked,
    std::vector<TopoDS_Face>& gone,
    double& volume,
    std::string& error);
/// The deadline of the step being built, for a builder that polls it. `watch` stays alive while the build runs.
Message_ProgressRange kernel_deadline(Handle(Message_ProgressIndicator)& watch);
/// `face` runs into another face of `solid` without a corner, as into a round.
bool runs_into_a_round(const TopoDS_Shape& solid, const TopoDS_Face& face);
/// `solid` is open, fails the kernel's check, or crosses itself.
bool damaged_solid(const TopoDS_Shape& solid);
/// A flat or round face's direction out of the part, at its middle.
bool outward_normal(const TopoDS_Face& face, gp_Dir& normal);
/// Count one build in the call's statistics.
void note_build();
/// The picked faces tilted by `angle_deg`. Positive opens them toward `pull`: matter leaves that side of the
/// neutral plane, so a box drafted about its bottom shrinks at the top. A `neutral` face, else `plane_origin`
/// and `plane_normal`, else the plane through the lowest point of the picked faces along `pull`, normal `pull`.
/// `names` are the faces' indices on the solid, one per face, for refusals; empty names them by their place.
/// It refuses only when neither the volume nor the surface area changes.
TopoDS_Shape build_draft(
    const TopoDS_Shape& current,
    double before,
    const std::vector<TopoDS_Face>& faces,
    const std::vector<int>& names,
    double angle_deg,
    const gp_Dir& pull,
    const TopoDS_Face* neutral,
    const gp_Pnt* plane_origin,
    const gp_Dir* plane_normal,
    double& volume,
    std::string& error);
/// `{origin, turn, loops}` for a flat face: D2 loops in the face's plane. Empty, and `error` set, otherwise.
std::string face_loops_json(const TopoDS_Face& face, std::string& error);

// --- Recipe reads (docs/plan-recipe-ingredients.md I5–I7). Keep this block together. ---
/// I5: a flat face's outline, inset `inset` mm (0 for none), in a frame: `frame` is nine numbers (origin, U, V) in
/// the face's plane, or null for the face's own (its centre, as `face_loops_json`). The answer is the frame with the
/// `extrude` origin and turn that draw in it, `loops` ready for `extrude.loops`, `regions` sampled to `chord` mm, and
/// `areaMm2`. An inset that leaves nothing answers with no loops.
std::string face_region_json(const TopoDS_Face& face, const double* frame, double inset, double chord, std::string& error);
/// I6: the shape cut by the plane (`plane`: origin and normal), in the frame `frame` (nine numbers in that plane), as
/// `face_region_json` answers.
std::string section_json(const TopoDS_Shape& shape, const double* plane, const double* frame, double chord, std::string& error);

/// Lettering on a flat face (docs/plan-text-on-curves-and-fonts.md, milestone 1; cpp/text.cpp). `data` is the laid-out glyph
/// faces as `text::encode` writes them, in millimetres on the plane at `origin` turned by `turn`; raised `depth` from that
/// plane, or cut `depth` into it with `cut`. `path` is 1 when built directly (no boolean) and 2 by the boolean build;
/// `history` then names the face the letters replaced. The refusals are sentences.
TopoDS_Shape build_lettering(
    const TopoDS_Shape& current,
    double before,
    bool cut,
    const double origin[3],
    const double turn[3],
    double depth,
    const double* data,
    int len,
    double& volume,
    int& path,
    Handle(BRepTools_History)& history,
    std::string& note,
    std::string& error);

/// Lettering on a cylinder or a cone (milestone 2). `text_face_json` says which face the point is on: a flat one, a cylinder or a
/// cone (with its surface, the anchor's parameters and the face's box), another kind, or none. `build_lettering_curved` takes the
/// letters already mapped into that surface's (u, v) (`text::wrap`); `force_boolean` is set when they cross the face's seam.
std::string text_face_json(const TopoDS_Shape& current, const double point[3]);
TopoDS_Shape build_lettering_curved(
    const TopoDS_Shape& current,
    double before,
    bool cut,
    const double point[3],
    double depth,
    bool force_boolean,
    const double* data,
    int len,
    double& volume,
    int& path,
    Handle(BRepTools_History)& history,
    std::string& note,
    std::string& error);

/// Lettering on a sphere, a torus or a freeform face (milestone 3). `skin_open` finds the face under the point (null with none) and
/// says what it is as JSON; `skin_d1` is its surface's point and partials at (u, v), false outside it; `skin_close` frees it.
/// `build_lettering_skin` takes the letters already mapped into the surface's (u, v) (`text::skin`).
struct SkinHandle;
SkinHandle* skin_open(const TopoDS_Shape& current, const double point[3], std::string& info);
bool skin_d1(const SkinHandle* skin, double u, double v, double out[9]);
void skin_close(SkinHandle* skin);
TopoDS_Shape build_lettering_skin(
    const TopoDS_Shape& current,
    double before,
    bool cut,
    const double point[3],
    double depth,
    bool force_boolean,
    const double* data,
    int len,
    double& volume,
    int& path,
    Handle(BRepTools_History)& history,
    std::string& note,
    std::string& error);

/// S4: Specification for building an open B-rep surface ("Sheet") from 3D curves.
/// `mode`: 0 = extrude, 1 = revolve, 2 = loft, 3 = planar.
struct SheetSpec {
    int mode = 0;
    std::vector<Curve3DSpec> curves;
    double dir[3] = {0, 0, 1};
    double distance = 10.0;
    double axis_origin[3] = {0, 0, 0};
    double angle_deg = 360.0;
    bool ruled = false;
    bool symmetric = false;
};

/// S4: Build an open surface ("Sheet"), standalone when `current` is null or compounded with `current`.
TopoDS_Shape build_sheet(
    const TopoDS_Shape& current,
    const Held* held_for_edges,
    const SheetSpec& spec,
    std::string& error);

/// S4: Sew faces/shells (plus optional extra placed shapes) within `tolerance`.
/// When `cap_planar` is true, planar naked boundary loops are capped before sewing.
/// When `make_solid` is true and zero naked edges remain, auto-promotes to a watertight solid.
TopoDS_Shape build_sew(
    const TopoDS_Shape& current,
    const std::vector<const TopoDS_Shape*>& extra_tools,
    const std::vector<std::array<double, 12>>& tool_places,
    double tolerance,
    bool make_solid,
    bool cap_planar,
    double& volume,
    bool& promoted_to_solid,
    int& naked_after,
    std::string& error);

/// Open in Model: a mesh's flat faces (`src/mesh_faces.rs`): every corner once, each loop as indices into them, each
/// face's loop count (the outside first, then its holes) and unit normal.
struct FlatFacesInput {
    const double* points = nullptr;
    int point_count = 0;
    const int* loop_points = nullptr;
    const int* loop_sizes = nullptr;
    int loop_count = 0;
    const int* face_loops = nullptr;
    const double* normals = nullptr;
    int face_count = 0;
};

/// What sewing a mesh's flat faces made, and how long each stage took.
struct SewnFacesReport {
    int faces_built = 0;
    int faces_refused = 0;
    int faces = 0;
    int shells = 0;
    int free_edges = 0;
    int free_loops = 0;
    int free_chains = 0;
    int solids = 0;
    int invalid_solid = 0;
    double volume = 0.0;
    double build_ms = 0.0;
    double sew_ms = 0.0;
    double solid_ms = 0.0;
};

/// Open in Model: build each flat face as a plane in its straight-edged loops and sew them within `tolerance`. A closed
/// result is a solid per shell; one with free edges stays the sewn faces (a sheet). Nothing is filled.
TopoDS_Shape build_sewn_flat_faces(
    const FlatFacesInput& in,
    double tolerance,
    SewnFacesReport& report,
    std::string& error);

/// S4: Thicken an open surface/shell into a watertight solid (`direction`: 0 = normal, 1 = reverse, 2 = both).
TopoDS_Shape build_thicken(
    const TopoDS_Shape& current,
    double thickness,
    int direction,
    double tolerance,
    double& volume,
    std::string& error);

/// S4: Split a solid or sheet by an open surface (`cutter`). `keep_mode`: 0 = above, 1 = below, 2 = both.
TopoDS_Shape build_trim_split(
    const TopoDS_Shape& current,
    const TopoDS_Shape& cutter,
    int keep_mode,
    TopoDS_Shape* other_out,
    double& volume,
    std::string& error);

/// S4: Replace `target_face` on a solid with `replacement` sculpted surface, extending/trimming side walls cleanly.
TopoDS_Shape build_replace_face(
    const TopoDS_Shape& current,
    const TopoDS_Face& target_face,
    const TopoDS_Shape& replacement,
    double& volume,
    std::string& error);

/// S5: One side of a patch or blend. `continuity` is -1 (default), 0 (G0), 1 (G1), or 2 (G2).
/// `face` is a 0-based face index, or -1 when the side does not name one.
struct PatchBoundSpec {
    int continuity = -1;
    int face = -1;
    std::vector<int> edges;
    bool has_curve = false;
    Curve3DSpec curve;
};

/// S5: Fill a boundary. Two to four G0 sides with no guide point use GeomFill.
/// G1, G2, a guide point, or five or more sides are N Hermite–Coons pieces.
struct PatchBuildSpec {
    std::vector<PatchBoundSpec> bounds;
    std::vector<Curve3DSpec> guides;
    std::vector<std::array<double, 3>> points;
    double tolerance = 0;
};

/// S5: One Hermite sheet between two edges. Continuity is G1 or G2.
struct BlendBuildSpec {
    PatchBoundSpec a;
    PatchBoundSpec b;
    int continuity = -1;
    double tension_a = 0;
    double tension_b = 0;
    double tolerance = 0;
};

/// S5: A sheet that fills `spec` on `current` (null when the patch starts a part).
TopoDS_Shape build_patch(
    const TopoDS_Shape& current,
    const Held* held,
    const PatchBuildSpec& spec,
    std::string& error);

/// S5: A Hermite sheet bridging `spec` on `current`.
TopoDS_Shape build_blend(
    const TopoDS_Shape& current,
    const Held* held,
    const BlendBuildSpec& spec,
    std::string& error);

/// S6: One NURBS sheet from the blob `build_nurbs_shape` writes. `current` is empty when the surface starts a part.
TopoDS_Shape build_nurbs_surface(
    const TopoDS_Shape& current,
    const double* blob,
    int len,
    std::string& error);

/// S4: Project/imprint a 3D curve onto `target_faces` of a solid or sheet, splitting those faces cleanly.
TopoDS_Shape build_split_face(
    const TopoDS_Shape& current,
    const Held* held_for_edges,
    const std::vector<TopoDS_Face>& target_faces,
    const Curve3DSpec& curve,
    bool has_dir,
    const double dir[3],
    double& volume,
    std::string& error);

/// Compression spring (docs/plan-spring.md §2, option B): 2D centreline on a cylinder swept with CorrectedFrenet.
/// `ends`: 0 = open, 1 = closed, 2 = closed-ground (cut flat at z = 0 and z = length).
TopoDS_Shape make_spring(
    double wire,
    double diameter,
    double coils,
    int ends,
    bool left_hand,
    double length,
    const double origin[3],
    const double turn[3],
    std::string& error);

#ifdef LIME_OCCT_TEST_HOOKS
/// Debug builds only, for tests: 1 when a phase timer is open on this thread, plus 2 when a timed call is open on it.
/// Between two bridge calls neither is, so 0 there says a caught fault left the timing state sound.
int timing_open();
/// Debug builds only, for tests: the null-edge access violation of `lime_tree_test_fault`, inside a boolean timer and a
/// volume timer nested in it, so the fault leaves with two timers open.
void fault_in_nested_timers(const TopoDS_Face& face);

/// Debug builds only, for tests: the cheap checks of a text build next to the exact calls they stand in for, on the face nearest
/// `point`, as JSON.
std::string text_checks_json(const TopoDS_Shape& shape, const double point[3]);

/// Debug builds only. `BRepGProp::VolumeProperties` and `integrated_volume` on `shape`, with the hex bits of each
/// mass, so a test can see whether they are the same value. `stored` is the mass the step kept.
std::string volume_paths_json(const TopoDS_Shape& shape, double stored);

/// Debug builds only. The gap from the largest solid of `shape` to each other one, from the largest down, as
/// `piece_report` measures it (`prepared`) and by `BRepExtrema_DistShapeShape` on the two solids (`plain`), with the
/// microseconds each took.
std::string gap_paths_json(const TopoDS_Shape& shape);

/// Debug builds only. Points of the same `Geom_BSplineCurve` a profile NURBS edge is built from, one xyz per parameter.
/// Empty knots mean the clamped or periodic vector `nurbs-eval.ts` builds. Not an MCP tool.
bool eval_nurbs_curve(
    const double* poles_xyz,
    int npoles,
    const double* weights,
    int degree,
    const double* knots,
    const int* mults,
    int nknots,
    bool periodic,
    const double* params,
    int nparams,
    double* out_xyz,
    std::string& error);

/// Debug builds only. Points of a tensor-product `Geom_BSplineSurface`. Poles are u-major, `nu` by `nv`.
/// Empty knots mean the clamped vector `nurbs-eval.ts` builds. Not an MCP tool.
bool eval_nurbs_surface(
    const double* poles_xyz,
    int nu,
    int nv,
    const double* weights,
    int degree_u,
    int degree_v,
    const double* knots_u,
    const int* mults_u,
    int nknots_u,
    const double* knots_v,
    const int* mults_v,
    int nknots_v,
    const double* params_uv,
    int nparams,
    double* out_xyz,
    std::string& error);
#endif

}  // namespace lime_occt
