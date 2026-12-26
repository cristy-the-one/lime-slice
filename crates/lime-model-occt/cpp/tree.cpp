// Shapes for the Model history tree. This file is Lime Slice (MIT).
// It calls the LGPL library; the notice is third_party/occt/NOTICE.md.
//
// The tree itself lives in Rust (src/tree.rs). Each node owns one LimeShape, built once and kept
// until the node is evicted. Nothing here locks: the Rust store serialises every call.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <locale>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include <limits>
#include <BRepAdaptor_Curve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRep_Tool.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <Poly_Triangulation.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <GeomLib_IsPlanarSurface.hxx>
#include <BRepBuilderAPI_NurbsConvert.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopLoc_Location.hxx>
#include <BRepBndLib.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <ShapeAnalysis_Surface.hxx>
#include <BRepGProp.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>
#include <Standard_VersionInfo.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <NCollection_IndexedDataMap.hxx>
#include <NCollection_List.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <NCollection_IndexedMap.hxx>
#include <Geom2d_Curve.hxx>
#include <gp_Pnt2d.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <gp_Vec.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <gp_Mat.hxx>
#include <gp_Quaternion.hxx>
#include <gp_Trsf.hxx>

#include "kernel.h"

using namespace lime_occt;

struct EdgeInfo {
    bool ready = false;
    double mid[3] = {0, 0, 0};
    double length = 0;
};

struct FaceInfo {
    bool ready = false;
    double mid[3] = {0, 0, 0};
    double area = 0;
};

/// Everything a node keeps about its solid. The volume comes from the op that built it; edge
/// midpoints are computed when a fillet or chamfer first asks for them, face middles when a shell does.
/// `created` is the edges the op that built it made or changed: those not on the solid it was built from.
/// `from_face` is, for each face, the parent face it descends from, or -1 when this step made it.
struct LimeShape {
    Held held;
    std::vector<EdgeInfo> edges;
    std::vector<FaceInfo> faces;
    std::vector<int> created;
    std::vector<int> from_face;
    /// A face move that took a round along (DE1). Before 8.8 the same step moved other faces too.
    bool slid = false;
    /// Each edge's faces, read the first time an edge's kind is asked.
    NCollection_IndexedDataMap<TopoDS_Shape, NCollection_List<TopoDS_Shape>, TopTools_ShapeMapHasher> edge_faces;
    bool edge_faces_ready = false;
};

/// A Mesh's arrays as bytes in this machine's order, and the shape's description as JSON.
struct LimeMeshView {
    const unsigned char* positions;
    size_t positions_bytes;
    const unsigned char* normals;
    size_t normals_bytes;
    const unsigned char* triangles;
    size_t triangles_bytes;
    const unsigned char* edge_points;
    size_t edge_points_bytes;
    const unsigned char* edge_offsets;
    size_t edge_offsets_bytes;
    const char* meta;
};

/// --- Organic surfaces S1: lazy surface inspection arrays as bytes, plus JSON `continuity` & `surfaceHealth`.
struct LimeSurfaceInspectView {
    const unsigned char* min_radius_mm;
    size_t min_radius_bytes;
    const unsigned char* gaussian;
    size_t gaussian_bytes;
    const unsigned char* mean;
    size_t mean_bytes;
    const unsigned char* iso_points;
    size_t iso_points_bytes;
    const char* meta;
};

namespace {

void set_error(char** out, const std::string& message) {
    if (out != nullptr) {
        *out = alloc(message);
    }
}

void set_failure(char** out, const Standard_Failure& failure) {
    const char* message = failure.what();
    if (message == nullptr || message[0] == '\0') {
        set_error(out, "Open CASCADE failed");
        return;
    }
    // A fault on one of Open CASCADE's worker threads comes back named by its type ("Standard_Failure: The modeler…")
    // or, caught there as an unknown exception, with no words at all; with several workers, under "Multiple exceptions".
    if (std::strstr(message, kInternalError) != nullptr || std::strstr(message, "Error: Unknown exception") != nullptr) {
        set_error(out, kInternalError);
        return;
    }
    set_error(out, message);
}

std::unique_ptr<LimeShape> hold(const TopoDS_Shape& shape, double volume) {
    auto out = std::make_unique<LimeShape>();
    out->held = hold_of(shape, volume);
    out->edges.resize(static_cast<size_t>(out->held.edges.Extent()));
    out->faces.resize(static_cast<size_t>(out->held.faces.Extent()));
    // A solid with no parent made every edge it has, and every face.
    out->created.resize(out->edges.size());
    for (size_t i = 0; i < out->created.size(); ++i) {
        out->created[i] = static_cast<int>(i);
    }
    out->from_face.assign(out->faces.size(), -1);
    return out;
}

/// A result face still equal to a parent face keeps that parent's index. A boolean's history then
/// fills the rest: a face it only trimmed is `Modified` (or `Generated`) from a parent face, and
/// stays that parent's. Tool faces and anything else stay -1, made by this step. IsSame wins, so
/// history never reassigns a face the parent still has.
void note_lineage(LimeShape& out, const LimeShape& from, const Handle(BRepTools_History)& history) {
    const int count = static_cast<int>(out.faces.size());
    out.from_face.assign(static_cast<size_t>(count), -1);
    for (int index = 0; index < count; ++index) {
        const int parent = from.held.faces.FindIndex(out.held.faces(index + 1));
        if (parent > 0) {
            out.from_face[static_cast<size_t>(index)] = parent - 1;
        }
    }
    if (history.IsNull()) {
        return;
    }
    const auto claim = [&](int parent_index, const TopoDS_Shape& made) {
        const int found = out.held.faces.FindIndex(made);
        if (found <= 0) {
            return;
        }
        int& slot = out.from_face[static_cast<size_t>(found - 1)];
        if (slot < 0) {
            slot = parent_index;
        }
    };
    for (int parent = 0; parent < from.held.faces.Extent(); ++parent) {
        const TopoDS_Shape face = from.held.faces(parent + 1);
        for (NCollection_List<TopoDS_Shape>::Iterator it(history->Modified(face)); it.More(); it.Next()) {
            claim(parent, it.Value());
        }
    }
    for (int parent = 0; parent < from.held.faces.Extent(); ++parent) {
        const TopoDS_Shape face = from.held.faces(parent + 1);
        for (NCollection_List<TopoDS_Shape>::Iterator it(history->Generated(face)); it.More(); it.Next()) {
            claim(parent, it.Value());
        }
    }
}

/// `held.order` for a solid built on `from`: each face `from` reads out, in its turn, is followed by the faces of `held`
/// that are that face or lie on its surface, as a face a step trimmed or cut a hole in does. Faces on no surface of
/// `from` come last. Inside a layer a step did not reach, a trimmed face's triangles that its mesh kept then stay where
/// they were among the other faces'.
void mesh_order(Held& held, const Held& from) {
    const int faces = held.faces.Extent();
    std::vector<char> placed(static_cast<size_t>(faces) + 1, 0);
    struct Made {
        int index;
        const Geom_Surface* surface;
        TopLoc_Location location;
    };
    std::vector<Made> made;
    made.reserve(held.made.size());
    for (const int index : held.made) {
        TopLoc_Location location;
        const Handle(Geom_Surface)& surface = BRep_Tool::Surface(TopoDS::Face(held.faces(index)), location);
        made.push_back({index, surface.get(), location});
    }
    held.order.clear();
    held.order.reserve(static_cast<size_t>(faces));
    const int parent_faces = from.faces.Extent();
    for (int at = 0; at < parent_faces; ++at) {
        const int parent = from.order.empty() ? at + 1 : from.order[static_cast<size_t>(at)];
        const TopoDS_Face face = TopoDS::Face(from.faces(parent));
        const int index = held.faces.FindIndex(face);
        if (index > 0 && !placed[static_cast<size_t>(index)]) {
            placed[static_cast<size_t>(index)] = 1;
            held.order.push_back(index);
        }
        TopLoc_Location location;
        const Handle(Geom_Surface)& surface = BRep_Tool::Surface(face, location);
        for (const Made& one : made) {
            if (!placed[static_cast<size_t>(one.index)] && surface.get() != nullptr && one.surface == surface.get() &&
                one.location == location) {
                placed[static_cast<size_t>(one.index)] = 1;
                held.order.push_back(one.index);
            }
        }
    }
    for (const Made& one : made) {
        if (!placed[static_cast<size_t>(one.index)]) {
            placed[static_cast<size_t>(one.index)] = 1;
            held.order.push_back(one.index);
        }
    }
    if (held.order.size() != static_cast<size_t>(faces)) {
        held.order.clear();
    }
}

/// The accepted result of an edit: one solid with volume. `volume` is what the op integrated.
/// `empty` is the refusal when there is no solid. Released to the caller only once nothing can throw.
/// `from` is the solid it was built from: an edge still on it, the same edge, was not made by this op.
std::unique_ptr<LimeShape> adopt(
    const TopoDS_Shape& result,
    double volume,
    const std::string& empty,
    char** error,
    const LimeShape* from,
    const Handle(BRepTools_History)& history = Handle(BRepTools_History)()) {
    const TopoDS_Shape solid = as_solid(result);
    if (solid.IsNull() || !has_solid(solid) || !(volume > 1e-6)) {
        set_error(error, empty);
        return nullptr;
    }
    std::unique_ptr<LimeShape> out = hold(solid, volume);
    if (from != nullptr) {
        inherit_about(out->held, from->held);
        inherit_display(out->held, from->held);
        out->held.built_on = true;
        for (int index = 1; index <= out->held.faces.Extent(); ++index) {
            if (!from->held.faces.Contains(out->held.faces(index))) {
                out->held.made.push_back(index);
            }
        }
        mesh_order(out->held, from->held);
        out->created.clear();
        for (int index = 1; index <= out->held.edges.Extent(); ++index) {
            if (!from->held.edges.Contains(out->held.edges(index))) {
                out->created.push_back(index - 1);
            }
        }
        note_lineage(*out, *from, history);
    }
    return out;
}

/// `p` is the plane's origin and turn, then the op's own numbers. `points` is `count` u, v pairs. `shape` points at
/// smooth (0 or 1), the number of corners, and the corners' indexes.
ProfileSpec profile_of(const double* p, const double* points, int count, const double* shape = nullptr) {
    ProfileSpec spec;
    for (int i = 0; i < 3; ++i) {
        spec.origin[i] = p[i];
        spec.turn[i] = p[3 + i];
    }
    spec.points.assign(points, points + 2 * static_cast<size_t>(std::max(count, 0)));
    if (shape != nullptr) {
        spec.smooth = shape[0] != 0.0;
        const int corners = static_cast<int>(shape[1]);
        for (int i = 0; i < corners; ++i) {
            spec.corners.push_back(static_cast<int>(shape[2 + i]));
        }
    }
    return spec;
}

/// `p` is x, y, z, dx, dy, dz, radius, height, rx, ry, rz, top radius, tube radius, inner radius, top X,
/// sides, across, flats (non-zero for across flats), and a box's corner radius, in the order `Solid::numbers` in
/// src/tree.rs writes them.
PrimitiveSpec spec_of(const char* kind, const double* p) {
    PrimitiveSpec spec;
    spec.kind = kind == nullptr ? "" : kind;
    spec.x = p[0];
    spec.y = p[1];
    spec.z = p[2];
    spec.dx = p[3];
    spec.dy = p[4];
    spec.dz = p[5];
    spec.radius = p[6];
    spec.height = p[7];
    spec.rx = p[8];
    spec.ry = p[9];
    spec.rz = p[10];
    spec.top_radius = p[11];
    spec.tube_radius = p[12];
    spec.inner_radius = p[13];
    spec.top_x = p[14];
    spec.sides = p[15];
    spec.across = p[16];
    spec.flats = p[17] != 0.0;
    spec.corner_radius = p[18];
    return spec;
}

const char* blend_failed(bool chamfer, size_t count) {
    if (chamfer) {
        return count > 1 ? "The chamfer did not fit these edges" : "The chamfer did not fit this edge";
    }
    return count > 1 ? "The fillet did not fit these edges" : "The fillet did not fit this edge";
}

/// Whether the curve lies within `tol` mm of the line through its ends; `dir` gets that line's direction.
bool straight_within(const BRepAdaptor_Curve& curve, double tol, gp_Dir& dir) {
    const double first = curve.FirstParameter();
    const double last = curve.LastParameter();
    const gp_Pnt a = curve.Value(first);
    const gp_Vec chord(a, curve.Value(last));
    const double length = chord.Magnitude();
    if (length <= 10.0 * tol) {
        return false;
    }
    const gp_Vec line = chord / length;
    for (int k = 1; k < 32; ++k) {
        const gp_Vec to(a, curve.Value(first + (last - first) * k / 32.0));
        const double along = to.Dot(line);
        if (to.Crossed(line).Magnitude() > tol || along < -tol || along > length + tol) {
            return false;
        }
    }
    dir = gp_Dir(line);
    return true;
}

/// Whether the face's surface lies within `tol` mm of a plane.
bool planar_within(const TopoDS_Face& face, double tol) {
    TopLoc_Location where;
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(face, where);
    if (surface.IsNull()) {
        return false;
    }
    GeomLib_IsPlanarSurface planar(surface, tol);
    return planar.IsPlanar() == true;
}

double point_axis(const gp_Pnt& point, int axis) {
    if (axis == 0) {
        return point.X();
    }
    if (axis == 1) {
        return point.Y();
    }
    return point.Z();
}

double vector_axis(const gp_Vec& vector, int axis) {
    if (axis == 0) {
        return vector.X();
    }
    if (axis == 1) {
        return vector.Y();
    }
    return vector.Z();
}

/// Walk `sign` times one coordinate to a stationary point. `sign` is 1 for the
/// least and -1 for the greatest. The result stays inside the face's parameter range.
void newton_axis(const BRepAdaptor_Surface& surface, int axis, double sign, double& u, double& v, double u0, double u1,
                 double v0, double v1) {
    for (int step = 0; step < 10; ++step) {
        gp_Pnt point;
        gp_Vec du, dv, duu, dvv, duv;
        surface.D2(u, v, point, du, dv, duu, dvv, duv);
        const double gu = sign * vector_axis(du, axis);
        const double gv = sign * vector_axis(dv, axis);
        const double huu = sign * vector_axis(duu, axis);
        const double hvv = sign * vector_axis(dvv, axis);
        const double huv = sign * vector_axis(duv, axis);
        const double det = huu * hvv - huv * huv;
        if (!(std::abs(det) > 1e-18)) {
            return;
        }
        const double su = (huv * gv - hvv * gu) / det;
        const double sv = (huv * gu - huu * gv) / det;
        if (!std::isfinite(su) || !std::isfinite(sv)) {
            return;
        }
        const double next_u = std::min(std::max(u + su, u0), u1);
        const double next_v = std::min(std::max(v + sv, v0), v1);
        const double moved = std::abs(next_u - u) + std::abs(next_v - v);
        u = next_u;
        v = next_v;
        if (moved < 1e-12) {
            return;
        }
    }
}

/// A point of the supporting surface counts only when this face contains it.
bool on_face(const TopoDS_Face& face, const gp_Pnt& point) {
    const BRepClass_FaceClassifier classify(face, point, 1e-7);
    const TopAbs_State state = classify.State();
    return state == TopAbs_IN || state == TopAbs_ON;
}

/// A point moves the box on `axis` only when it lies more than this beyond the side it would move, so a box that was
/// already right keeps its last bits.
constexpr double kBeyondBoxMm = 1e-7;

/// The least (`greatest` false) or greatest side of `box` on `axis`; an empty box has no side to beat.
double box_side(const Bnd_Box& box, int axis, bool greatest) {
    if (box.IsVoid()) {
        return greatest ? -std::numeric_limits<double>::infinity() : std::numeric_limits<double>::infinity();
    }
    double side[6];
    box.Get(side[0], side[1], side[2], side[3], side[4], side[5]);
    return greatest ? side[axis + 3] : side[axis];
}

bool beyond(double value, double side, bool greatest) {
    return greatest ? value > side + kBeyondBoxMm : value < side - kBeyondBoxMm;
}

/// Index of pole (i, j), both 1-based, in a row-major copy of `nv` poles a row.
size_t pole_at(int i, int j, int nv) {
    return static_cast<size_t>(i - 1) * static_cast<size_t>(nv) + static_cast<size_t>(j - 1);
}

/// One knot span of a B-spline, cut to [from, to] where it meets the parameter range in use, and the 1-based run of
/// poles that shapes it: degree + 1 of them, or every pole of a periodic spline, which is taken as one span.
struct Span {
    double from;
    double to;
    int first_pole;
    int poles;
};

std::vector<Span> spans_of(const NCollection_Array1<double>& flat_knots, int degree, int pole_count, bool periodic,
                           double first, double last) {
    if (periodic) {
        return {Span{first, last, 1, pole_count}};
    }
    std::vector<Span> spans;
    for (int s = flat_knots.Lower(); s < flat_knots.Upper(); ++s) {
        const double from = std::max(flat_knots(s), first);
        const double to = std::min(flat_knots(s + 1), last);
        // Span k (1-based in the flat sequence) is shaped by poles k - degree to k.
        const int k = s - flat_knots.Lower() + 1;
        if (!(flat_knots(s + 1) > flat_knots(s)) || !(to > from) || k - degree < 1 || k > pole_count) {
            continue;
        }
        spans.push_back(Span{from, to, k - degree, degree + 1});
    }
    return spans;
}

/// Each knot cell of a B-spline face whose poles reach past the box on an axis is searched for its own extreme: a
/// B-spline cell lies inside the convex hull of the poles that shape it, so a cell whose poles stay inside the box has
/// nothing outside it and costs no evaluation. The 5 by 5 grid of Newton starts over the whole face misses an extreme
/// that lives inside one of many spans (a 0.18 mm dip in the first of 500 spans along a swept wall). A point counts
/// only when the face contains it.
void add_span_extrema(const TopoDS_Face& face, const BRepAdaptor_Surface& surface, Bnd_Box& box) {
    TopLoc_Location location;
    Handle(Geom_Surface) geometry = BRep_Tool::Surface(face, location);
    if (const Handle(Geom_RectangularTrimmedSurface) trimmed = Handle(Geom_RectangularTrimmedSurface)::DownCast(geometry);
        !trimmed.IsNull()) {
        geometry = trimmed->BasisSurface();
    }
    // A Bezier patch is one span, which the grid already searched.
    const Handle(Geom_BSplineSurface) spline = Handle(Geom_BSplineSurface)::DownCast(geometry);
    if (spline.IsNull()) {
        return;
    }
    const int nu = spline->NbUPoles();
    const int nv = spline->NbVPoles();
    const gp_Trsf& trsf = location.Transformation();
    std::vector<gp_Pnt> poles(static_cast<size_t>(nu) * static_cast<size_t>(nv));
    for (int i = 1; i <= nu; ++i) {
        for (int j = 1; j <= nv; ++j) {
            poles[pole_at(i, j, nv)] = spline->Pole(i, j).Transformed(trsf);
        }
    }
    const std::vector<Span> u_spans = spans_of(spline->UKnotSequence(), spline->UDegree(), nu, spline->IsUPeriodic(),
                                               surface.FirstUParameter(), surface.LastUParameter());
    const std::vector<Span> v_spans = spans_of(spline->VKnotSequence(), spline->VDegree(), nv, spline->IsVPeriodic(),
                                               surface.FirstVParameter(), surface.LastVParameter());
    for (const Span& us : u_spans) {
        for (const Span& vs : v_spans) {
            double low[3] = {std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity(),
                             std::numeric_limits<double>::infinity()};
            double high[3] = {-low[0], -low[1], -low[2]};
            for (int i = us.first_pole; i < us.first_pole + us.poles; ++i) {
                for (int j = vs.first_pole; j < vs.first_pole + vs.poles; ++j) {
                    const gp_Pnt& pole = poles[pole_at(i, j, nv)];
                    for (int axis = 0; axis < 3; ++axis) {
                        low[axis] = std::min(low[axis], point_axis(pole, axis));
                        high[axis] = std::max(high[axis], point_axis(pole, axis));
                    }
                }
            }
            for (int axis = 0; axis < 3; ++axis) {
                for (const bool greatest : {false, true}) {
                    const double side = box_side(box, axis, greatest);
                    if (!beyond(greatest ? high[axis] : low[axis], side, greatest)) {
                        continue;
                    }
                    // The best of a 3 by 3 sample of the cell, then Newton from it inside the cell. Newton can walk
                    // the wrong way where the cell is not convex, so the sample stands when Newton ends worse.
                    double best_u = us.from;
                    double best_v = vs.from;
                    double best = 0;
                    bool have = false;
                    for (int i = 0; i <= 2; ++i) {
                        for (int j = 0; j <= 2; ++j) {
                            const double u = us.from + (us.to - us.from) * 0.5 * i;
                            const double v = vs.from + (vs.to - vs.from) * 0.5 * j;
                            const double value = point_axis(surface.Value(u, v), axis);
                            if (std::isfinite(value) && (!have || (greatest ? value > best : value < best))) {
                                have = true;
                                best = value;
                                best_u = u;
                                best_v = v;
                            }
                        }
                    }
                    if (!have) {
                        continue;
                    }
                    double u = best_u;
                    double v = best_v;
                    newton_axis(surface, axis, greatest ? -1.0 : 1.0, u, v, us.from, us.to, vs.from, vs.to);
                    gp_Pnt point = surface.Value(u, v);
                    const double reached = point_axis(point, axis);
                    if (!std::isfinite(reached) || (greatest ? reached < best : reached > best)) {
                        point = surface.Value(best_u, best_v);
                    }
                    if (beyond(point_axis(point, axis), side, greatest) && on_face(face, point)) {
                        box.Add(point);
                    }
                }
            }
        }
    }
}

/// The same search on each knot span of an edge's B-spline or Bezier curve. Every point of the edge's parameter range is
/// on the shape, so nothing is classified. An extreme on the line where two faces meet (a swept wall's corner) is found
/// here even when Newton on either face, which stops at the face's border, does not reach it.
void add_span_extrema(const TopoDS_Edge& edge, Bnd_Box& box) {
    if (BRep_Tool::Degenerated(edge)) {
        return;
    }
    TopLoc_Location location;
    double first = 0;
    double last = 0;
    Handle(Geom_Curve) geometry = BRep_Tool::Curve(edge, location, first, last);
    if (geometry.IsNull() || !(last > first)) {
        return;
    }
    if (const Handle(Geom_TrimmedCurve) trimmed = Handle(Geom_TrimmedCurve)::DownCast(geometry); !trimmed.IsNull()) {
        geometry = trimmed->BasisCurve();
    }
    const gp_Trsf& trsf = location.Transformation();
    std::vector<gp_Pnt> poles;
    std::vector<Span> spans;
    if (const Handle(Geom_BSplineCurve) spline = Handle(Geom_BSplineCurve)::DownCast(geometry); !spline.IsNull()) {
        for (int i = 1; i <= spline->NbPoles(); ++i) {
            poles.push_back(spline->Pole(i).Transformed(trsf));
        }
        spans = spans_of(spline->KnotSequence(), spline->Degree(), spline->NbPoles(), spline->IsPeriodic(), first, last);
    } else if (const Handle(Geom_BezierCurve) bezier = Handle(Geom_BezierCurve)::DownCast(geometry); !bezier.IsNull()) {
        for (int i = 1; i <= bezier->NbPoles(); ++i) {
            poles.push_back(bezier->Pole(i).Transformed(trsf));
        }
        spans.push_back(Span{first, last, 1, bezier->NbPoles()});
    } else {
        return;
    }
    const auto at = [&](double t) { return geometry->Value(t).Transformed(trsf); };
    for (const Span& span : spans) {
        double low[3] = {std::numeric_limits<double>::infinity(), std::numeric_limits<double>::infinity(),
                         std::numeric_limits<double>::infinity()};
        double high[3] = {-low[0], -low[1], -low[2]};
        for (int i = span.first_pole; i < span.first_pole + span.poles; ++i) {
            const gp_Pnt& pole = poles[static_cast<size_t>(i - 1)];
            for (int axis = 0; axis < 3; ++axis) {
                low[axis] = std::min(low[axis], point_axis(pole, axis));
                high[axis] = std::max(high[axis], point_axis(pole, axis));
            }
        }
        for (int axis = 0; axis < 3; ++axis) {
            for (const bool greatest : {false, true}) {
                const double side = box_side(box, axis, greatest);
                if (!beyond(greatest ? high[axis] : low[axis], side, greatest)) {
                    continue;
                }
                // Minimise sign * coordinate: the least for 1, the greatest for -1.
                const double sign = greatest ? -1.0 : 1.0;
                double best_t = span.from;
                double best = 0;
                bool have = false;
                for (int i = 0; i <= 4; ++i) {
                    const double t = span.from + (span.to - span.from) * 0.25 * i;
                    const double value = point_axis(at(t), axis);
                    if (std::isfinite(value) && (!have || sign * value < sign * best)) {
                        have = true;
                        best = value;
                        best_t = t;
                    }
                }
                if (!have) {
                    continue;
                }
                double t = best_t;
                for (int step = 0; step < 10; ++step) {
                    gp_Pnt point;
                    gp_Vec d1;
                    gp_Vec d2;
                    geometry->D2(t, point, d1, d2);
                    const double g = sign * vector_axis(d1.Transformed(trsf), axis);
                    const double h = sign * vector_axis(d2.Transformed(trsf), axis);
                    if (!(h > 1e-18)) {
                        break;
                    }
                    const double next = std::min(std::max(t - g / h, span.from), span.to);
                    if (!std::isfinite(next)) {
                        break;
                    }
                    const double moved = std::abs(next - t);
                    t = next;
                    if (moved < 1e-12) {
                        break;
                    }
                }
                gp_Pnt point = at(t);
                const double reached = point_axis(point, axis);
                if (!std::isfinite(reached) || sign * reached > sign * best) {
                    point = at(best_t);
                }
                if (beyond(point_axis(point, axis), side, greatest)) {
                    box.Add(point);
                }
            }
        }
    }
}

/// OCCT 8's `BRepBndLib::AddOptimal` samples a B-spline and can stop short of the
/// surface. On an 80 by 60 by 50 ellipsoid the surface reaches x = -40 and 7.9.2
/// reports that; 8.0.2 reports -39.6526. These steps find the coordinate extremes
/// that lie on the face and add them. A trimmed face whose extreme is off the face
/// keeps the box `AddOptimal` already gave.
void add_bspline_extrema(const TopoDS_Shape& shape, Bnd_Box& box) {
    for (TopExp_Explorer faces(shape, TopAbs_FACE); faces.More(); faces.Next()) {
        try {
            const TopoDS_Face face = TopoDS::Face(faces.Current());
            BRepAdaptor_Surface surface(face);
            const GeomAbs_SurfaceType type = surface.GetType();
            if (type != GeomAbs_BSplineSurface && type != GeomAbs_BezierSurface) {
                continue;
            }
            const double u0 = surface.FirstUParameter();
            const double u1 = surface.LastUParameter();
            const double v0 = surface.FirstVParameter();
            const double v1 = surface.LastVParameter();
            if (!(u1 > u0) || !(v1 > v0)) {
                continue;
            }
            for (int axis = 0; axis < 3; ++axis) {
                // Every Newton end, in the order the grid walks. The least and the greatest that the face contains
                // are added: candidates are classified from the extreme inward and only until one is on the face, so
                // a face costs a few classifications, not one a candidate. The points are those an eager pass picks:
                // among equal values the first found wins.
                std::vector<std::pair<double, gp_Pnt>> found;
                constexpr int grid = 4;
                found.reserve((grid + 1) * (grid + 1) * 2);
                for (int i = 0; i <= grid; ++i) {
                    for (int j = 0; j <= grid; ++j) {
                        const double u = u0 + (u1 - u0) * (static_cast<double>(i) / grid);
                        const double v = v0 + (v1 - v0) * (static_cast<double>(j) / grid);
                        for (double sign : {1.0, -1.0}) {
                            double su = u;
                            double sv = v;
                            newton_axis(surface, axis, sign, su, sv, u0, u1, v0, v1);
                            const gp_Pnt point = surface.Value(su, sv);
                            const double value = point_axis(point, axis);
                            if (std::isfinite(value)) {
                                found.emplace_back(value, point);
                            }
                        }
                    }
                }
                std::vector<size_t> order(found.size());
                for (size_t k = 0; k < order.size(); ++k) {
                    order[k] = k;
                }
                std::stable_sort(order.begin(), order.end(),
                                 [&](size_t a, size_t b) { return found[a].first < found[b].first; });
                for (const size_t k : order) {
                    if (on_face(face, found[k].second)) {
                        box.Add(found[k].second);
                        break;
                    }
                }
                std::stable_sort(order.begin(), order.end(),
                                 [&](size_t a, size_t b) { return found[a].first > found[b].first; });
                for (const size_t k : order) {
                    if (on_face(face, found[k].second)) {
                        box.Add(found[k].second);
                        break;
                    }
                }
            }
            add_span_extrema(face, surface, box);
        } catch (...) {
            // One face that will not evaluate keeps the box AddOptimal already gave it.
        }
    }
    NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> edges;
    TopExp::MapShapes(shape, TopAbs_EDGE, edges);
    for (int i = 1; i <= edges.Extent(); ++i) {
        try {
            add_span_extrema(TopoDS::Edge(edges(i)), box);
        } catch (...) {
            // One edge that will not evaluate keeps the box the faces gave it.
        }
    }
}

/// Mesh vertices lie on the real surface, so a box that also holds them cannot come out smaller than the shape.
/// Only a triangulation the shape already carries is read. A face with none keeps the box it already has.
void add_mesh_vertices(const TopoDS_Shape& shape, Bnd_Box& box) {
    for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
        TopLoc_Location location;
        const Handle(Poly_Triangulation)& mesh = BRep_Tool::Triangulation(TopoDS::Face(explorer.Current()), location);
        if (mesh.IsNull() || mesh->NbNodes() < 1) {
            continue;
        }
        const bool move = !location.IsIdentity();
        const gp_Trsf& trsf = location.Transformation();
        const int count = mesh->NbNodes();
        for (int i = 1; i <= count; ++i) {
            gp_Pnt point = mesh->Node(i);
            if (move) {
                point.Transform(trsf);
            }
            box.Add(point);
        }
    }
}

}  // namespace

struct LimeSkin;

extern "C" {

void lime_tree_free(LimeShape* shape) { delete shape; }

/// A primitive root: the solid built from its numbers, with its volume integrated once.
LimeShape* lime_tree_primitive(const char* kind, const double* p, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const TopoDS_Shape made = make_solid(spec_of(kind, p), message);
        if (made.IsNull()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(made, volume_of(made), "Open CASCADE did not build the primitive", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// A compression spring solid (docs/plan-spring.md §2, option B): centreline on a cylinder swept with CorrectedFrenet.
LimeShape* lime_tree_spring(
    double wire,
    double diameter,
    double coils,
    int ends,
    int left_hand,
    double length,
    const double* origin,
    const double* turn,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const TopoDS_Shape made =
            make_spring(wire, diameter, coils, ends, left_hand != 0, length, origin, turn, message);
        if (made.IsNull()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(made, volume_of(made), "Open CASCADE did not build the spring", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Combines `count` shapes into one multi-solid compound without fusing them (docs/plan-bearings.md §2 B3).
LimeShape* lime_tree_compound(const LimeShape* const* shapes, int count, char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (shapes == nullptr || count <= 0) {
            set_error(error, "A compound needs at least one solid.");
            return nullptr;
        }
        TopoDS_Compound comp;
        BRep_Builder builder;
        builder.MakeCompound(comp);
        double volume = 0.0;
        for (int i = 0; i < count; ++i) {
            if (shapes[i] == nullptr || shapes[i]->held.shape.IsNull()) {
                set_error(error, "A compound cannot hold an empty solid.");
                return nullptr;
            }
            builder.Add(comp, shapes[i]->held.shape);
            volume += shapes[i]->held.volume;
        }
        return adopt(comp, volume, "Open CASCADE did not build the compound", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_read_step(const char* path, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const TopoDS_Shape shape = read_step(path, message);
        if (shape.IsNull()) {
            set_error(error, message);
            return nullptr;
        }
        // Surfaces with no closed solid still open, to be measured; every edit on them is refused.
        const TopoDS_Shape solid = as_solid(shape);
        return hold(solid, volume_of(solid)).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// A solid `lime_tree_write_brep` wrote. `volume` is the one its step integrated, kept with the bytes; 0 integrates it.
/// `created` is the edges its step made, `count` of them; a negative count leaves every edge, as for a root.
/// `order` is the order its mesh read the faces out in (`lime_tree_mesh_order`), `faces` of them; one that is not an
/// order of every face reads them out in index order.
LimeShape* lime_tree_read_brep(
    const char* data,
    size_t size,
    double volume,
    const int* created,
    int count,
    const int* order,
    int faces,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const TopoDS_Shape shape = read_brep(data, size, message);
        if (shape.IsNull()) {
            set_error(error, message);
            return nullptr;
        }
        std::unique_ptr<LimeShape> out = hold(shape, volume > 0.0 ? volume : volume_of(shape));
        if (count >= 0) {
            out->created.clear();
            for (int i = 0; i < count; ++i) {
                if (created[i] < 0 || static_cast<size_t>(created[i]) >= out->edges.size()) {
                    set_error(error, "This saved solid is damaged");
                    return nullptr;
                }
                out->created.push_back(created[i]);
            }
        }
        if (faces == out->held.faces.Extent()) {
            std::vector<char> seen(static_cast<size_t>(faces) + 1, 0);
            bool whole = true;
            for (int i = 0; i < faces && whole; ++i) {
                whole = order[i] >= 1 && order[i] <= faces && !seen[static_cast<size_t>(order[i])];
                if (whole) {
                    seen[static_cast<size_t>(order[i])] = 1;
                }
            }
            if (whole) {
                out->held.order.assign(order, order + faces);
            }
        }
        return out.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE could not read this solid");
        return nullptr;
    }
}

/// The solid in Open CASCADE's binary format, for the caller to free with lime_model_occt_string_free.
/// Null, and `error` set, when Open CASCADE fails.
char* lime_tree_write_brep(const LimeShape* shape, size_t* size, char** error) {
    try {
        LIME_CATCH_FAULTS;
        const std::string bytes = write_brep(shape->held.shape);
        char* out = static_cast<char*>(std::malloc(bytes.empty() ? 1 : bytes.size()));
        if (out == nullptr) {
            set_error(error, "Out of memory writing this solid");
            return nullptr;
        }
        std::memcpy(out, bytes.data(), bytes.size());
        *size = bytes.size();
        return out;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE did not write this solid");
        return nullptr;
    }
}

/// The order the shape's mesh reads its faces out in, by index from 1, into `out` when it holds `capacity`. The count,
/// or 0 when it is index order.
int lime_tree_mesh_order(const LimeShape* shape, int* out, int capacity) {
    const std::vector<int>& order = shape->held.order;
    const int count = static_cast<int>(order.size());
    if (count <= capacity) {
        std::copy(order.begin(), order.end(), out);
    }
    return count;
}

/// The linked Open CASCADE version, as `lime_model_occt_stats` reports it. Static: never freed.
const char* lime_tree_occt_version() { return OCCT_Version_String_Complete(); }

/// --- 3.1 F9. The step about to be built stops after `budget_ms`; 0 clears the limit.
void lime_tree_set_deadline(long long budget_ms) { set_deadline(budget_ms); }

/// With `merge`, faces and edges the boolean left on one surface or curve become one, and the face history runs on
/// through the merge.
LimeShape* lime_tree_boolean(
    const LimeShape* from,
    const char* op,
    const char* primitive,
    const double* p,
    int merge,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const std::string which = op == nullptr ? "" : op;
        double volume = 0.0;
        Handle(BRepTools_History) history;
        TopoDS_Shape result =
            build_boolean(from->held.shape, which, spec_of(primitive, p), volume, message, &history, from->held.volume);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        if (merge != 0) {
            result = merge_same_domain(result, &history);
        }
        return adopt(result, volume, "The boolean removed the solid", error, from, history).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Another tree's solid, placed by `place` (the 3×3 turn row by row, then the move), combined with `from`.
/// The Rust side has checked that `tool` is a solid and `place` rigid.
LimeShape* lime_tree_join(const LimeShape* from, const LimeShape* tool, const char* op, const double* place, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const std::string which = op == nullptr ? "" : op;
        double volume = 0.0;
        Handle(BRepTools_History) history;
        const TopoDS_Shape result =
            build_join(from->held.shape, tool->held.shape, which, place, volume, message, &history, from->held.volume);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The boolean removed the solid", error, from, history).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `p` is x, y, z, dx, dy, dz, radius, depth, through (0 or 1), counterbore (0 or 1), its radius, its depth.
LimeShape* lime_tree_hole(const LimeShape* from, const double* p, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        HoleSpec hole;
        hole.x = p[0];
        hole.y = p[1];
        hole.z = p[2];
        hole.dx = p[3];
        hole.dy = p[4];
        hole.dz = p[5];
        hole.radius = p[6];
        hole.depth = p[7];
        hole.through = p[8] != 0.0;
        hole.bore = p[9] != 0.0;
        hole.bore_radius = p[10];
        hole.bore_depth = p[11];
        const TopoDS_Shape cut = build_hole(from->held.shape, from->held.volume, hole, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(cut, volume, "The hole removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Every index must be on `from` and listed once; the Rust side resolves picks before this.
/// On a fit failure with `max_mm` set, it receives the largest size that still builds.
LimeShape* lime_tree_blend(
    const LimeShape* from,
    const int* edges,
    int count,
    double size,
    int chamfer,
    double* max_mm,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        const bool is_chamfer = chamfer != 0;
        if (!(size > 0.0)) {
            set_error(error, is_chamfer ? "A chamfer needs a positive distance" : "A fillet needs a positive radius");
            return nullptr;
        }
        std::vector<TopoDS_Edge> found;
        for (int i = 0; i < count; ++i) {
            if (edges[i] < 0 || edges[i] >= from->held.edges.Extent()) {
                set_error(error, "That edge is not on this solid");
                return nullptr;
            }
            found.push_back(TopoDS::Edge(from->held.edges(edges[i] + 1)));
        }
        if (found.empty()) {
            set_error(error, std::string("Pick an edge to ") + (is_chamfer ? "chamfer." : "fillet."));
            return nullptr;
        }
        std::string message;
        TopoDS_Shape built;
        double volume = 0.0;
        if (!blend_build(from->held.shape, found, size, is_chamfer, built, volume, message)) {
            if (max_mm != nullptr && message.find("did not fit") != std::string::npos) {
                *max_mm = largest_blend(from->held.shape, found, size, is_chamfer);
            }
            set_error(error, message);
            return nullptr;
        }
        return adopt(built, volume, blend_failed(is_chamfer, found.size()), error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Organic surfaces S3: variable-radius, G2 curvature-continuous, and conic-rho fillets.
LimeShape* lime_tree_fillet_v2(
    const LimeShape* from,
    const int* edges,
    int count,
    double size,
    int continuity,
    double rho,
    const double* variable,
    int variable_len,
    double* max_mm,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Edge> found;
        for (int i = 0; i < count; ++i) {
            if (edges[i] < 0 || edges[i] >= from->held.edges.Extent()) {
                set_error(error, "That edge is not on this solid");
                return nullptr;
            }
            found.push_back(TopoDS::Edge(from->held.edges(edges[i] + 1)));
        }
        if (found.empty()) {
            set_error(error, "Pick an edge to fillet.");
            return nullptr;
        }
        FilletV2Spec spec;
        spec.size = size;
        spec.continuity = continuity;
        spec.rho = rho;
        if (variable != nullptr && variable_len >= 4) {
            spec.variable.assign(variable, variable + variable_len);
        }
        std::string message;
        TopoDS_Shape built;
        double volume = 0.0;
        if (!fillet_v2_build(from->held.shape, found, spec, built, volume, message)) {
            if (max_mm != nullptr && message.find("did not fit") != std::string::npos && spec.variable.empty() && size > 0.0) {
                *max_mm = largest_blend(from->held.shape, found, size, false);
            }
            set_error(error, message);
            return nullptr;
        }
        return adopt(built, volume, blend_failed(false, found.size()), error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `faces[i]` is the face edge `i`'s first distance runs along. `mode` 1 is two distances, 2 a distance and an angle
/// in degrees from that face. The Rust side resolves edges and faces before this.
LimeShape* lime_tree_chamfer2(
    const LimeShape* from,
    const int* edges,
    const int* faces,
    int count,
    double size,
    double second,
    int mode,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Edge> found;
        std::vector<TopoDS_Face> sides;
        for (int i = 0; i < count; ++i) {
            if (edges[i] < 0 || edges[i] >= from->held.edges.Extent()) {
                set_error(error, "That edge is not on this solid");
                return nullptr;
            }
            if (faces[i] < 0 || faces[i] >= from->held.faces.Extent()) {
                set_error(error, "That edge has no face for the first distance");
                return nullptr;
            }
            found.push_back(TopoDS::Edge(from->held.edges(edges[i] + 1)));
            sides.push_back(TopoDS::Face(from->held.faces(faces[i] + 1)));
        }
        if (found.empty()) {
            set_error(error, "Pick an edge to chamfer.");
            return nullptr;
        }
        std::string message;
        TopoDS_Shape built;
        double volume = 0.0;
        if (!chamfer2_build(from->held.shape, found, sides, size, second, mode == 2, built, volume, message)) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(built, volume, blend_failed(true, found.size()), error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Print transitions. Edge `i` chamfered `sizes[i]` along `faces[i]`, leaving it at `angles[i]` degrees.
LimeShape* lime_tree_transition_chamfer(
    const LimeShape* from,
    const int* edges,
    const int* faces,
    const double* sizes,
    const double* angles,
    int count,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Edge> found;
        std::vector<TopoDS_Face> sides;
        for (int i = 0; i < count; ++i) {
            if (edges[i] < 0 || edges[i] >= from->held.edges.Extent() || faces[i] < 0 ||
                faces[i] >= from->held.faces.Extent()) {
                set_error(error, "That edge is not on this solid");
                return nullptr;
            }
            found.push_back(TopoDS::Edge(from->held.edges(edges[i] + 1)));
            sides.push_back(TopoDS::Face(from->held.faces(faces[i] + 1)));
        }
        std::string message;
        TopoDS_Shape built;
        double volume = 0.0;
        if (!chamfer_angles_build(
                from->held.shape,
                found,
                sides,
                std::vector<double>(sizes, sizes + count),
                std::vector<double>(angles, angles + count),
                built,
                volume,
                message)) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(built, volume, "The wedge removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Print transitions. `count` triangular prisms fused to `from`, or cut from it when `cut` is 1: `points` holds each
/// triangle's three corners, `along` the vector each is pushed by.
LimeShape* lime_tree_wedges(const LimeShape* from, const double* points, const double* along, int count, int cut, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<std::array<gp_Pnt, 3>> triangles;
        std::vector<gp_Vec> pushes;
        for (int i = 0; i < count; ++i) {
            const double* p = points + 9 * i;
            triangles.push_back({gp_Pnt(p[0], p[1], p[2]), gp_Pnt(p[3], p[4], p[5]), gp_Pnt(p[6], p[7], p[8])});
            pushes.emplace_back(along[3 * i], along[3 * i + 1], along[3 * i + 2]);
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape built = build_wedges(from->held.shape, triangles, pushes, cut == 1, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(built, volume, "The wedge removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Print transitions, step 6. `count` stations along edge `edge`, 12 numbers each (`edge_stations` in kernel.cpp):
/// the point, the tangent, and the outward normals of faces `face_a` and `face_b`. 0 when an index is not on the solid.
int lime_tree_edge_stations(LimeShape* shape, int edge, int face_a, int face_b, int count, double* out) {
    try {
        LIME_CATCH_FAULTS;
        if (edge < 0 || edge >= shape->held.edges.Extent() || face_a < 0 || face_a >= shape->held.faces.Extent() ||
            face_b < 0 || face_b >= shape->held.faces.Extent()) {
            return 0;
        }
        return edge_stations(
                   TopoDS::Edge(shape->held.edges(edge + 1)),
                   TopoDS::Face(shape->held.faces(face_a + 1)),
                   TopoDS::Face(shape->held.faces(face_b + 1)),
                   count,
                   out)
                   ? 1
                   : 0;
    } catch (...) {
        return 0;
    }
}

/// --- Print transitions, step 6. The faces at either end vertex of edge `edge`: up to `capacity` indexes, and the count.
int lime_tree_edge_end_faces(LimeShape* shape, int edge, int* out, int capacity) {
    try {
        LIME_CATCH_FAULTS;
        if (edge < 0 || edge >= shape->held.edges.Extent()) {
            return 0;
        }
        NCollection_IndexedDataMap<TopoDS_Shape, NCollection_List<TopoDS_Shape>, TopTools_ShapeMapHasher> at_vertex;
        TopExp::MapShapesAndAncestors(shape->held.shape, TopAbs_VERTEX, TopAbs_FACE, at_vertex);
        TopoDS_Vertex a;
        TopoDS_Vertex b;
        TopExp::Vertices(TopoDS::Edge(shape->held.edges(edge + 1)), a, b);
        int count = 0;
        for (const TopoDS_Vertex& v : {a, b}) {
            const NCollection_List<TopoDS_Shape>* faces = v.IsNull() ? nullptr : at_vertex.Seek(v);
            if (faces == nullptr) {
                continue;
            }
            for (NCollection_List<TopoDS_Shape>::Iterator it(*faces); it.More(); it.Next()) {
                const int index = shape->held.faces.FindIndex(it.Value()) - 1;
                if (index >= 0 && count < capacity && std::find(out, out + count, index) == out + count) {
                    out[count++] = index;
                }
            }
        }
        return count;
    } catch (...) {
        return 0;
    }
}

/// --- Print transitions, step 6. 1 when `point` lies inside the solid, 0 when outside or on it, -1 when it cannot tell.
int lime_tree_inside(LimeShape* shape, const double* point) {
    try {
        LIME_CATCH_FAULTS;
        BRepClass3d_SolidClassifier classify(shape->held.shape, gp_Pnt(point[0], point[1], point[2]), 1e-7);
        return classify.State() == TopAbs_IN ? 1 : 0;
    } catch (...) {
        return -1;
    }
}

/// --- Print transitions, step 6. Each of `count` points' signed distance to face `face`'s surface, positive outside.
int lime_tree_face_distances(LimeShape* shape, int face, const double* points, int count, double* out) {
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= shape->held.faces.Extent()) {
            return 0;
        }
        return face_distances(TopoDS::Face(shape->held.faces(face + 1)), points, count, out) ? 1 : 0;
    } catch (...) {
        return 0;
    }
}

/// --- Print transitions, step 6. One tool per edge, fused to `from` (or cut, with `cut`): `straight[i]` pushes the
/// section along the edge, else it is swept with its binormal held to `binormal`. `sections` holds each tool's
/// `section_counts[i]` corners, `ext` two lengths per tool (past its start, past its end), and `mitres` 14 numbers per
/// tool: per end a flag, a point and the direction of the side kept. `touched` gets 1 for each face of `from` the boolean
/// changed or removed; `out[0]` the tools' own volume; `tools` the tools as one solid.
LimeShape* lime_tree_transition_tools(
    const LimeShape* from,
    int count,
    const int* edges,
    const int* straight,
    const int* section_counts,
    const double* sections,
    const double* ext,
    const double* mitres,
    const double* binormal,
    int cut,
    int* touched,
    double* out,
    LimeShape** tools,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        *tools = nullptr;
        std::vector<TransitionTool> specs;
        const double* point = sections;
        for (int i = 0; i < count; ++i) {
            if (edges[i] < 0 || edges[i] >= from->held.edges.Extent() || section_counts[i] < 3) {
                set_error(error, "That edge is not on this solid");
                return nullptr;
            }
            TransitionTool spec;
            spec.edge = TopoDS::Edge(from->held.edges(edges[i] + 1));
            spec.straight = straight[i] != 0;
            for (int k = 0; k < section_counts[i]; ++k, point += 3) {
                spec.section.emplace_back(point[0], point[1], point[2]);
            }
            spec.ext[0] = ext[2 * i];
            spec.ext[1] = ext[2 * i + 1];
            for (int end = 0; end < 2; ++end) {
                const double* m = mitres + 14 * i + 7 * end;
                const gp_Vec keep(m[4], m[5], m[6]);
                spec.mitre[end] = m[0] != 0.0 && keep.Magnitude() > 1e-12;
                if (spec.mitre[end]) {
                    spec.mitre_at[end] = gp_Pnt(m[1], m[2], m[3]);
                    spec.mitre_keep[end] = gp_Dir(keep);
                }
            }
            specs.push_back(spec);
        }
        std::string message;
        TopoDS_Shape made;
        std::vector<TopoDS_Face> changed;
        double volume = 0.0;
        double tools_volume = 0.0;
        Handle(BRepTools_History) history;
        const TopoDS_Shape result = build_transition_tools(
            from->held.shape,
            specs,
            gp_Dir(binormal[0], binormal[1], binormal[2]),
            cut != 0,
            made,
            changed,
            volume,
            tools_volume,
            &history,
            message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        for (int i = 0; i < from->held.faces.Extent(); ++i) {
            touched[i] = 0;
        }
        for (const TopoDS_Face& face : changed) {
            const int index = from->held.faces.FindIndex(face);
            if (index > 0) {
                touched[index - 1] = 1;
            }
        }
        out[0] = tools_volume;
        std::unique_ptr<LimeShape> kept = adopt(result, volume, "The wedge removed the solid", error, from, history);
        if (!kept) {
            return nullptr;
        }
        std::unique_ptr<LimeShape> piece = adopt(made, tools_volume, "Open CASCADE did not build the wedge", error, nullptr);
        if (!piece) {
            return nullptr;
        }
        *tools = piece.release();
        return kept.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Print transitions, step 6. The tangent chain through edge `edge`: the sharp edges of its convexity that run on
/// from it at a vertex turning `max_deg` or less, with no branch. `out` gets up to `capacity` edge indexes, the picked
/// edge first; `closed` 1 when the chain comes back to it. The count, or 0 when the edge is not on the solid.
int lime_tree_edge_chain(LimeShape* shape, int edge, double max_deg, int* out, int capacity, int* closed) {
    try {
        LIME_CATCH_FAULTS;
        *closed = 0;
        if (edge < 0 || edge >= shape->held.edges.Extent() || capacity < 1) {
            return 0;
        }
        NCollection_IndexedDataMap<TopoDS_Shape, NCollection_List<TopoDS_Shape>, TopTools_ShapeMapHasher> at_vertex;
        TopExp::MapShapesAndAncestors(shape->held.shape, TopAbs_VERTEX, TopAbs_EDGE, at_vertex);
        const TopoDS_Edge start = TopoDS::Edge(shape->held.edges(edge + 1));
        const int kind = edge_kinds(shape->held.shape, {start}).front();
        std::vector<int> chain = {edge};
        if (kind != 1 && kind != 2) {
            out[0] = edge;
            return 1;
        }
        const double tight = std::cos(max_deg * std::acos(-1.0) / 180.0);
        // The direction an edge leaves vertex `v` in, or a zero vector.
        const auto leaving = [](const TopoDS_Edge& e, const TopoDS_Vertex& v) {
            BRepAdaptor_Curve curve(e);
            const double t = BRep_Tool::Parameter(v, e);
            gp_Pnt p;
            gp_Vec d;
            curve.D1(t, p, d);
            if (d.Magnitude() <= 1e-12) {
                return gp_Vec(0, 0, 0);
            }
            d.Normalize();
            const bool at_first = std::abs(t - curve.FirstParameter()) <= std::abs(t - curve.LastParameter());
            return at_first ? d : d.Reversed();
        };
        // Walk from `e` through its vertex `v`, appending (or prepending) what runs on.
        const auto walk = [&](TopoDS_Edge e, TopoDS_Vertex v, bool forward) {
            while (static_cast<int>(chain.size()) < capacity) {
                const gp_Vec arriving = leaving(e, v).Reversed();
                const NCollection_List<TopoDS_Shape>* around = at_vertex.Seek(v);
                if (around == nullptr || arriving.Magnitude() <= 1e-12) {
                    return;
                }
                TopoDS_Edge next;
                int found = 0;
                for (NCollection_List<TopoDS_Shape>::Iterator it(*around); it.More(); it.Next()) {
                    const TopoDS_Edge other = TopoDS::Edge(it.Value());
                    if (other.IsSame(e) || BRep_Tool::Degenerated(other)) {
                        continue;
                    }
                    const gp_Vec away = leaving(other, v);
                    if (away.Magnitude() <= 1e-12 || arriving.Dot(away) < tight) {
                        continue;
                    }
                    if (edge_kinds(shape->held.shape, {other}).front() != kind) {
                        continue;
                    }
                    if (found == 0 || !next.IsSame(other)) {
                        found += 1;
                    }
                    next = other;
                }
                if (found != 1) {
                    return;
                }
                const int index = shape->held.edges.FindIndex(next) - 1;
                if (index == edge) {
                    *closed = 1;
                    return;
                }
                if (index < 0 || std::find(chain.begin(), chain.end(), index) != chain.end()) {
                    return;
                }
                if (forward) {
                    chain.push_back(index);
                } else {
                    chain.insert(chain.begin(), index);
                }
                TopoDS_Vertex a;
                TopoDS_Vertex b;
                TopExp::Vertices(next, a, b);
                v = a.IsSame(v) ? b : a;
                e = next;
            }
        };
        TopoDS_Vertex first;
        TopoDS_Vertex last;
        TopExp::Vertices(start, first, last);
        if (!first.IsNull() && !last.IsNull() && !first.IsSame(last)) {
            walk(start, last, true);
            if (*closed == 0) {
                walk(start, first, false);
            }
        }
        // The picked edge first, then the rest in chain order.
        const auto at = std::find(chain.begin(), chain.end(), edge);
        std::rotate(chain.begin(), at, chain.end());
        const int n = std::min<int>(static_cast<int>(chain.size()), capacity);
        std::copy(chain.begin(), chain.begin() + n, out);
        return n;
    } catch (...) {
        return 0;
    }
}

/// --- Print transitions, lips. The gusset under face `face` of `from`, built against `onto` (the solid so far), as a
/// solid of its own: `build_lip_gusset` in kernel.cpp says what `at`, `keep`, `build`, `depth`, `inside` and `out` are.
LimeShape* lime_tree_lip_gusset(
    const LimeShape* from,
    const LimeShape* onto,
    int face,
    const double* at,
    const double* keep,
    const double* build,
    double depth,
    const double* inside,
    double* out,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= from->held.faces.Extent()) {
            set_error(error, "That face is not on this solid");
            return nullptr;
        }
        std::string message;
        const TopoDS_Shape piece = build_lip_gusset(
            onto->held.shape,
            TopoDS::Face(from->held.faces(face + 1)),
            gp_Pnt(at[0], at[1], at[2]),
            gp_Dir(keep[0], keep[1], keep[2]),
            gp_Dir(build[0], build[1], build[2]),
            depth,
            gp_Pnt(inside[0], inside[1], inside[2]),
            out,
            message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(piece, out[0], "Open CASCADE did not build the gusset", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Print transitions. How far face `index` reaches along the unit `dir` from `origin`: `out` gets the least and the
/// most, read from points along its boundary. 0 when the face is not on the solid.
int lime_tree_face_span(LimeShape* shape, int index, const double* origin, const double* dir, double* out) {
    try {
        LIME_CATCH_FAULTS;
        if (index < 0 || index >= shape->held.faces.Extent()) {
            return 0;
        }
        const gp_Pnt at(origin[0], origin[1], origin[2]);
        const gp_Vec along(dir[0], dir[1], dir[2]);
        double least = 1e300;
        double most = -1e300;
        for (TopExp_Explorer it(shape->held.faces(index + 1), TopAbs_EDGE); it.More(); it.Next()) {
            const TopoDS_Edge edge = TopoDS::Edge(it.Current());
            if (BRep_Tool::Degenerated(edge)) {
                continue;
            }
            BRepAdaptor_Curve curve(edge);
            const double first = curve.FirstParameter();
            const double last = curve.LastParameter();
            for (int k = 0; k <= 16; ++k) {
                const double reach = gp_Vec(at, curve.Value(first + (last - first) * k / 16.0)).Dot(along);
                least = std::min(least, reach);
                most = std::max(most, reach);
            }
        }
        if (!(least <= most)) {
            return 0;
        }
        out[0] = least;
        out[1] = most;
        return 1;
    } catch (...) {
        return 0;
    }
}

/// `out` gets 15 numbers: the curve (0 line, 1 circle, 2 other), its direction (a line's) or axis (a circle's), how
/// many faces the edge bounds, then for each of the first two the face's index, its surface (0 plane, 1 cylinder,
/// 2 cone, 3 sphere, 4 torus, 5 other), and its outward normal where the edge's middle lies on it. 0 when the edge
/// is not on the solid or cannot be read.
///
/// With `flat` above 0, a curve that lies within `flat` mm of the line through its ends reads as a line along that line,
/// and a surface within `flat` mm of a plane (GeomLib_IsPlanarSurface) as a plane: a STEP file stores flat faces and
/// straight edges as B-splines too. At 0 the curve and the surfaces are read as stored, which a saved edge's signature is.
int lime_tree_edge_sig(LimeShape* shape, int index, double flat, double* out) {
    try {
        LIME_CATCH_FAULTS;
        for (int i = 0; i < 15; ++i) {
            out[i] = 0.0;
        }
        if (index < 0 || index >= shape->held.edges.Extent()) {
            return 0;
        }
        if (!shape->edge_faces_ready) {
            TopExp::MapShapesAndAncestors(shape->held.shape, TopAbs_EDGE, TopAbs_FACE, shape->edge_faces);
            shape->edge_faces_ready = true;
        }
        const TopoDS_Edge edge = TopoDS::Edge(shape->held.edges(index + 1));
        if (BRep_Tool::Degenerated(edge)) {
            return 0;
        }
        BRepAdaptor_Curve curve(edge);
        gp_Pnt mid;
        gp_Vec tangent;
        curve.D1((curve.FirstParameter() + curve.LastParameter()) / 2.0, mid, tangent);
        gp_Dir dir(0, 0, 1);
        if (curve.GetType() == GeomAbs_Line) {
            out[0] = 0.0;
            dir = curve.Line().Direction();
        } else if (curve.GetType() == GeomAbs_Circle) {
            out[0] = 1.0;
            dir = curve.Circle().Axis().Direction();
        } else if (flat > 0.0 && straight_within(curve, flat, dir)) {
            out[0] = 0.0;
        } else {
            out[0] = 2.0;
            if (tangent.Magnitude() > 1e-12) {
                dir = gp_Dir(tangent);
            }
        }
        out[1] = dir.X();
        out[2] = dir.Y();
        out[3] = dir.Z();
        const NCollection_List<TopoDS_Shape>* faces = shape->edge_faces.Seek(edge);
        if (faces == nullptr) {
            return 1;
        }
        std::vector<TopoDS_Face> unique;
        for (NCollection_List<TopoDS_Shape>::Iterator it(*faces); it.More(); it.Next()) {
            const TopoDS_Face face = TopoDS::Face(it.Value());
            if (std::none_of(unique.begin(), unique.end(), [&](const TopoDS_Face& have) { return have.IsSame(face); })) {
                unique.push_back(face);
            }
        }
        const size_t count = std::min<size_t>(unique.size(), 2);
        out[4] = static_cast<double>(count);
        for (size_t k = 0; k < count; ++k) {
            const TopoDS_Face& face = unique[k];
            double* slot = out + 5 + 5 * k;
            slot[0] = static_cast<double>(shape->held.faces.FindIndex(face) - 1);
            BRepAdaptor_Surface surface(face);
            switch (surface.GetType()) {
                case GeomAbs_Plane: slot[1] = 0.0; break;
                case GeomAbs_Cylinder: slot[1] = 1.0; break;
                case GeomAbs_Cone: slot[1] = 2.0; break;
                case GeomAbs_Sphere: slot[1] = 3.0; break;
                case GeomAbs_Torus: slot[1] = 4.0; break;
                default: slot[1] = 5.0; break;
            }
            if (flat > 0.0 && slot[1] != 0.0 && planar_within(face, flat)) {
                slot[1] = 0.0;
            }
            double first = 0.0;
            double last = 0.0;
            const Handle(Geom2d_Curve) on = BRep_Tool::CurveOnSurface(edge, face, first, last);
            if (on.IsNull()) {
                continue;
            }
            const gp_Pnt2d uv = on->Value((first + last) / 2.0);
            gp_Pnt point;
            gp_Vec du;
            gp_Vec dv;
            surface.D1(uv.X(), uv.Y(), point, du, dv);
            gp_Vec normal = du.Crossed(dv);
            if (normal.Magnitude() <= 1e-12) {
                continue;
            }
            normal.Normalize();
            if (face.Orientation() == TopAbs_REVERSED) {
                normal.Reverse();
            }
            slot[2] = normal.X();
            slot[3] = normal.Y();
            slot[4] = normal.Z();
        }
        return 1;
    } catch (...) {
        return 0;
    }
}

/// `p` is x, y, z, nx, ny, nz. The result is the negative side; `other` receives the positive side.
LimeShape* lime_tree_split(const LimeShape* from, const double* p, LimeShape** other, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        TopoDS_Shape kept;
        TopoDS_Shape rest;
        double kept_volume = 0.0;
        double rest_volume = 0.0;
        if (!build_split(
                from->held.shape, p[0], p[1], p[2], p[3], p[4], p[5], kept, rest, kept_volume, rest_volume, message)) {
            set_error(error, message);
            return nullptr;
        }
        std::unique_ptr<LimeShape> out = adopt(kept, kept_volume, "The plane did not split this solid", error, from);
        if (out == nullptr) {
            return nullptr;
        }
        std::unique_ptr<LimeShape> piece = adopt(rest, rest_volume, "The plane did not split this solid", error, nullptr);
        if (piece == nullptr) {
            return nullptr;
        }
        *other = piece.release();
        return out.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `p` is `count` planes of x, y, z, nx, ny, nz. `out` has room for 24 pieces; the pieces are in partition order, and
/// the answer is how many there are, or -1 with `error` set and no piece made.
///
/// --- Split to print, part numbers. With `digit_count` above 0, piece `i`'s number is `stroke_counts[i]` strokes of
/// u, v, length, angle from `strokes`, one piece after another; `us` is each cut's U, and `sizes` the stroke width, the
/// depth and the inset. `placed` then gets, per piece, the list of `{cut, at, normal}` where its number was cut.
///
/// --- Split to print, connectors. `joints` is `joint_count` connectors of `kJointStride` numbers each (cut, type,
/// fraction, a, b, radius, clearance, depth, end gap, teardrop, side), built after the cut and before the numbers; `up`
/// is the print's up in the solid's frame. `joined` then gets one `{status, at, teardrop}` for each, and `pins` the pins
/// of the placed dowels, or null with none. `us` holds each cut's U whenever there are digits or connectors.
int lime_tree_partition(
    const LimeShape* from,
    const double* p,
    int count,
    const double* us,
    const int* stroke_counts,
    int digit_count,
    const double* strokes,
    const double* sizes,
    const double* joints,
    int joint_count,
    const double* up,
    const double* profiles,
    int profile_count,
    const double* chains,
    int chain_count,
    LimeShape** out,
    char** placed,
    LimeShape** pins,
    char** joined,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<std::array<double, 6>> planes;
        for (int index = 0; index < count; ++index) {
            std::array<double, 6> plane;
            std::copy(p + 6 * index, p + 6 * index + 6, plane.begin());
            planes.push_back(plane);
        }
        std::string message;
        std::vector<PartitionPiece> pieces;
        std::vector<PartitionProfile> shapes;
        for (int index = 0; index < profile_count; ++index) {
            const double* at = profiles + kProfileStride * index;
            PartitionProfile one;
            one.kind = static_cast<int>(at[0]);
            one.a = at[1];
            one.b = at[2];
            one.c = at[3];
            one.d = at[4];
            one.e = at[5];
            one.f = at[6];
            one.g = at[7];
            one.h = at[8];
            one.angle = at[9];
            one.slide = static_cast<int>(at[10]);
            one.u[0] = at[11];
            one.u[1] = at[12];
            one.u[2] = at[13];
            if (one.kind == kProfileSketch) {
                const int begin = static_cast<int>(at[1]);
                const int length = kChainStride * static_cast<int>(at[2]);
                if (begin < 0 || length <= 0 || begin + length > chain_count) {
                    set_error(error, "A sketch profile's chain is missing");
                    return -1;
                }
                one.chain.assign(chains + begin, chains + begin + length);
            }
            shapes.push_back(one);
        }
        if (!build_partition(from->held.shape, planes, pieces, message, shapes) ||
            !build_tongues(pieces, planes, shapes, message)) {
            pieces.clear();
            set_error(error, message);
            return -1;
        }
        std::vector<std::array<double, 3>> cut_us;
        if (digit_count > 0 || joint_count > 0) {
            for (int index = 0; index < count; ++index) {
                cut_us.push_back({us[3 * index], us[3 * index + 1], us[3 * index + 2]});
            }
        }
        TopoDS_Shape pin_shape;
        if (joint_count > 0) {
            std::vector<JointSpec> specs;
            for (int index = 0; index < joint_count; ++index) {
                const double* at = joints + kJointStride * index;
                JointSpec spec;
                spec.cut = static_cast<int>(at[0]);
                spec.type = static_cast<int>(at[1]);
                spec.fraction = at[2] != 0.0;
                spec.a = at[3];
                spec.b = at[4];
                spec.radius = at[5];
                spec.clearance = at[6];
                spec.depth = at[7];
                spec.end_gap = at[8];
                spec.teardrop = at[9] != 0.0;
                spec.side = at[10] < 0.0 ? -1 : 1;
                spec.height = at[11];
                spec.angle = at[12];
                spec.slide = static_cast<int>(at[13]);
                spec.flat = at[14] != 0.0;
                spec.flat_u = at[15];
                spec.flat_w = at[16];
                spec.flat_tilt = at[17];
                specs.push_back(spec);
            }
            const gp_Vec lift(up[0], up[1], up[2]);
            std::vector<JointResult> results;
            build_joints(pieces, planes, cut_us, specs, lift.Magnitude() > 1e-9 ? gp_Dir(lift) : gp_Dir(0, 0, 1), results, pin_shape);
            std::ostringstream text;
            text.imbue(std::locale::classic());
            text.precision(17);
            text << '[';
            for (size_t index = 0; index < results.size(); ++index) {
                const JointResult& result = results[index];
                text << (index > 0 ? "," : "") << "{\"status\":" << result.status << ",\"at\":[" << result.at[0] << ','
                     << result.at[1] << ',' << result.at[2] << "],\"teardrop\":" << (result.teardrop ? "true" : "false")
                     << '}';
            }
            text << ']';
            if (joined != nullptr) {
                *joined = alloc(text.str());
            }
        }
        if (digit_count > 0) {
            PartitionNumbers numbers;
            numbers.width = sizes[0];
            numbers.depth = sizes[1];
            numbers.inset = sizes[2];
            numbers.us = cut_us;
            const double* at = strokes;
            for (int digit = 0; digit < digit_count; ++digit) {
                std::vector<NumberStroke> one;
                for (int stroke = 0; stroke < stroke_counts[digit]; ++stroke, at += 4) {
                    one.push_back({at[0], at[1], at[2], at[3]});
                }
                numbers.digits.push_back(one);
            }
            std::vector<std::vector<NumberPlace>> where;
            engrave_numbers(pieces, planes, numbers, where);
            std::ostringstream text;
            text.imbue(std::locale::classic());
            text.precision(17);
            text << '[';
            for (size_t index = 0; index < where.size(); ++index) {
                text << (index > 0 ? "," : "") << '[';
                for (size_t k = 0; k < where[index].size(); ++k) {
                    const NumberPlace& place = where[index][k];
                    text << (k > 0 ? "," : "") << "{\"cut\":" << place.cut << ",\"at\":[" << place.at[0] << ','
                         << place.at[1] << ',' << place.at[2] << "],\"normal\":[" << place.normal[0] << ','
                         << place.normal[1] << ',' << place.normal[2] << "]}";
                }
                text << ']';
            }
            text << ']';
            if (placed != nullptr) {
                *placed = alloc(text.str());
            }
        }
        std::vector<std::unique_ptr<LimeShape>> made;
        for (const PartitionPiece& piece : pieces) {
            std::unique_ptr<LimeShape> one = adopt(
                piece.shape, piece.volume, "The planes did not split this solid", error, made.empty() ? from : nullptr);
            if (one == nullptr) {
                return -1;
            }
            made.push_back(std::move(one));
        }
        std::unique_ptr<LimeShape> pin_held;
        if (!pin_shape.IsNull()) {
            pin_held = adopt(pin_shape, volume_of(pin_shape), "The pins did not build", error, nullptr);
            if (pin_held == nullptr) {
                return -1;
            }
        }
        for (size_t index = 0; index < made.size(); ++index) {
            out[index] = made[index].release();
        }
        if (pins != nullptr) {
            *pins = pin_held.release();
        }
        return static_cast<int>(made.size());
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return -1;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return -1;
    }
}

/// --- Split to print, the fit coupon. `size` is the plate's x, y, z; `holes` are x, z, radius, depth, teardrop for each;
/// `strokes` are the labels' u, v, length, angle in the front face's X and Z; `engrave` is the stroke width and the depth;
/// `pins` are x, y, radius, length. `plate` and `pins_out` get the solids (the pins null with none), `engraved` the volume
/// the labels took.
int lime_tree_fit_coupon(
    const double* size,
    const double* holes,
    int hole_count,
    const double* strokes,
    int stroke_count,
    const double* engrave,
    const double* pins,
    int pin_count,
    LimeShape** plate,
    LimeShape** pins_out,
    double* engraved,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        FitCoupon coupon;
        std::copy(size, size + 3, coupon.size);
        for (int index = 0; index < hole_count; ++index) {
            const double* at = holes + 5 * index;
            coupon.holes.push_back({at[0], at[1], at[2], at[3], at[4] != 0.0});
        }
        for (int index = 0; index < stroke_count; ++index) {
            const double* at = strokes + 4 * index;
            coupon.strokes.push_back({at[0], at[1], at[2], at[3]});
        }
        coupon.stroke_width = engrave[0];
        coupon.engrave_depth = engrave[1];
        for (int index = 0; index < pin_count; ++index) {
            const double* at = pins + 4 * index;
            coupon.pins.push_back({at[0], at[1], at[2], at[3]});
        }
        std::string message;
        FitCouponResult made;
        if (!build_fit_coupon(coupon, made, message)) {
            set_error(error, message);
            return -1;
        }
        std::unique_ptr<LimeShape> plate_held =
            adopt(made.plate, made.plate_volume, "The coupon did not build", error, nullptr);
        if (plate_held == nullptr) {
            return -1;
        }
        std::unique_ptr<LimeShape> pins_held;
        if (!made.pins.IsNull()) {
            pins_held = adopt(made.pins, made.pins_volume, "The coupon's pins did not build", error, nullptr);
            if (pins_held == nullptr) {
                return -1;
            }
        }
        *plate = plate_held.release();
        if (pins_out != nullptr) {
            *pins_out = pins_held.release();
        }
        if (engraved != nullptr) {
            *engraved = made.engraved;
        }
        return 0;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return -1;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return -1;
    }
}

/// --- Split to print, for tests. Each face's surface as JSON: a cylinder's radius, a point on its axis and the axis, read
/// from its `Geom_CylindricalSurface`; a plane's outward normal, centre of area and area; anything else as its kind.
char* lime_tree_surfaces(const LimeShape* shape) {
    try {
        LIME_CATCH_FAULTS;
        std::ostringstream text;
        text.imbue(std::locale::classic());
        text.precision(17);
        text << '[';
        bool first = true;
        for (TopExp_Explorer explorer(shape->held.shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
            const TopoDS_Face& face = TopoDS::Face(explorer.Current());
            text << (first ? "" : ",");
            first = false;
            TopLoc_Location where;
            const Handle(Geom_Surface) surface = BRep_Tool::Surface(face, where);
            const Handle(Geom_CylindricalSurface) cylinder = Handle(Geom_CylindricalSurface)::DownCast(surface);
            if (!cylinder.IsNull()) {
                const gp_Ax1 axis = cylinder->Axis().Transformed(where.Transformation());
                text << "{\"kind\":\"cylinder\",\"radius\":" << cylinder->Radius() << ",\"at\":[" << axis.Location().X()
                     << ',' << axis.Location().Y() << ',' << axis.Location().Z() << "],\"axis\":[" << axis.Direction().X()
                     << ',' << axis.Direction().Y() << ',' << axis.Direction().Z() << "]}";
                continue;
            }
            BRepAdaptor_Surface adaptor(face);
            if (adaptor.GetType() == GeomAbs_Plane) {
                gp_Dir normal = adaptor.Plane().Axis().Direction();
                if (face.Orientation() == TopAbs_REVERSED) {
                    normal.Reverse();
                }
                GProp_GProps area;
                BRepGProp::SurfaceProperties(face, area);
                const gp_Pnt centre = area.CentreOfMass();
                text << "{\"kind\":\"plane\",\"normal\":[" << normal.X() << ',' << normal.Y() << ',' << normal.Z()
                     << "],\"at\":[" << centre.X() << ',' << centre.Y() << ',' << centre.Z() << "],\"area\":" << area.Mass()
                     << '}';
                continue;
            }
            text << "{\"kind\":\"" << static_cast<int>(adaptor.GetType()) << "\"}";
        }
        text << ']';
        return alloc(text.str());
    } catch (...) {
        return nullptr;
    }
}

/// `out` is the solid count, the face count, 1 when `BRepCheck_Analyzer` accepts the shape, and 1 when every edge lies
/// on exactly two faces. A failure or a fault inside the analyzer reports the shape as neither valid nor closed.
void lime_tree_check(const LimeShape* shape, int* out) {
    out[0] = 0;
    out[1] = shape->held.faces.Extent();
    out[2] = 0;
    out[3] = 0;
    try {
        LIME_CATCH_FAULTS;
        const TopoDS_Shape& solid = shape->held.shape;
        NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> solids;
        TopExp::MapShapes(solid, TopAbs_SOLID, solids);
        out[0] = solids.Extent();
        out[2] = BRepCheck_Analyzer(solid, true, true).IsValid() ? 1 : 0;
        out[3] = every_edge_shared_by_two(solid) ? 1 : 0;
    } catch (...) {
        out[2] = 0;
        out[3] = 0;
    }
}

/// The solid's box, x, y, z least then greatest. 0 when it has no extent.
///
/// Without a mesh on the shape the box is the geometry's: AddOptimal, then the B-spline grid, knot-cell and edge-span
/// passes (add_bspline_extrema). With a mesh it is that box grown by the mesh's vertices, which lie on the surface. So
/// the two can differ only where the geometry passes stop short of the surface, and then by at most that shortfall:
/// the mesh box never reaches past the shape, and it recovers a miss only to within its chord. On the ellipse blend of
/// tests/patch_blend.rs (Windows) the two are the same to the last bit. The union stays as a floor for surfaces the
/// passes do not search (offset surfaces, extrusions and revolutions of a B-spline curve).
int lime_tree_bounds(const LimeShape* shape, double* out) {
    try {
        LIME_CATCH_FAULTS;
        Bnd_Box box;
        BRepBndLib::AddOptimal(shape->held.shape, box, false, false);
        add_bspline_extrema(shape->held.shape, box);
        add_mesh_vertices(shape->held.shape, box);
        if (box.IsVoid()) {
            return 0;
        }
        box.Get(out[0], out[1], out[2], out[3], out[4], out[5]);
        return 1;
    } catch (...) {
        return 0;
    }
}

/// The box of the mesh vertices alone, least corner then greatest. 0 when the shape carries no triangulation.
int lime_tree_mesh_extent(const LimeShape* shape, double* out) {
    try {
        LIME_CATCH_FAULTS;
        Bnd_Box box;
        add_mesh_vertices(shape->held.shape, box);
        if (box.IsVoid()) {
            return 0;
        }
        box.Get(out[0], out[1], out[2], out[3], out[4], out[5]);
        return 1;
    } catch (...) {
        return 0;
    }
}

LimeShape* lime_tree_scale(const LimeShape* from, double factor, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const TopoDS_Shape scaled = build_scale(from->held.shape, factor, message);
        if (scaled.IsNull()) {
            set_error(error, message);
            return nullptr;
        }
        const double volume = from->held.volume * factor * factor * factor;
        return adopt(scaled, volume, "Open CASCADE did not scale this solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Set origin (docs/plan-kicad-parts.md D7): `p` is the new origin x, y, z and the turn about X, Y and Z in degrees. The
/// shape is moved, not changed: its volume is the parent's, and each face keeps its parent's lineage.
LimeShape* lime_tree_set_origin(const LimeShape* from, const double* p, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        Handle(BRepTools_History) history = new BRepTools_History();
        const TopoDS_Shape moved = build_set_origin(from->held.shape, p, p + 3, message, history);
        if (moved.IsNull()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(moved, from->held.volume, "Open CASCADE did not move this solid", error, from, history).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Faces and edges the earlier steps left on one surface or curve become one (ShapeUpgrade_UnifySameDomain), so a fillet or
/// chamfer can cross the old seam. The face history runs through it: a merged face keeps the first parent face's node.
LimeShape* lime_tree_unify(const LimeShape* from, char** error) {
    try {
        LIME_CATCH_FAULTS;
        Handle(BRepTools_History) history = new BRepTools_History();
        const TopoDS_Shape merged = merge_same_domain(from->held.shape, &history);
        return adopt(merged, volume_of(as_solid(merged)), "The merge removed the solid", error, from, history).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `p` is the plane's origin and turn, the depth, symmetric (0 or 1), then smooth, the corner count, and the corners.
LimeShape* lime_tree_extrude(const LimeShape* from, const char* op, const double* p, const double* points, int count, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result = build_extrude(
            from->held.shape, from->held.volume, op == nullptr ? "" : op, profile_of(p, points, count, p + 8), p[6], p[7] != 0.0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- K3. A second depth, a draft angle, or a face to stop at. `p` is the same plane, depth, and symmetric
// a plain extrude reads. `flags` bit 0 is depth2, bit 1 is draft, bit 2 is up to `face` (an index on `from`). ---
LimeShape* lime_tree_extrude_extent(
    const LimeShape* from, const char* op, const double* p, const double* points, int count, double depth2, double draft_deg, int face, int flags, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        ExtrudeExtent extent;
        extent.has_depth2 = (flags & 1) != 0;
        extent.depth2 = depth2;
        extent.has_draft = (flags & 2) != 0;
        extent.draft_deg = draft_deg;
        extent.has_up_to = (flags & 4) != 0;
        if (extent.has_up_to) {
            if (face < 0 || face >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            extent.up_to = TopoDS::Face(from->held.faces(face + 1));
        }
        const TopoDS_Shape result = build_extrude_extent(
            from->held.shape,
            from->held.volume,
            op == nullptr ? "" : op,
            profile_of(p, points, count, p + 8),
            p[6],
            p[7] != 0.0,
            extent,
            volume,
            message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `p` is the plane's origin and turn, the axis's point (u, v) and direction (u, v), the angle in degrees, then smooth,
/// the corner count, and the corners.
LimeShape* lime_tree_revolve(const LimeShape* from, const char* op, const double* p, const double* points, int count, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result = build_revolve(
            from->held.shape, from->held.volume, op == nullptr ? "" : op, profile_of(p, points, count, p + 11), p + 6, p[10], volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The revolve removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- K2 feature root. An extrude, revolve, or loft built against no solid. The tool is the solid. ---

/// `p` is the plane's origin and turn, the depth, symmetric (0 or 1), then smooth, the corner count, and the corners.
LimeShape* lime_tree_feature_extrude(const char* op, const double* p, const double* points, int count, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape none;
        const TopoDS_Shape result = build_extrude(
            none, 0.0, op == nullptr ? "" : op, profile_of(p, points, count, p + 8), p[6], p[7] != 0.0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// K3 on a feature root. `p` matches lime_tree_feature_extrude. There is no solid, so a face to stop at is not on one.
LimeShape* lime_tree_feature_extrude_extent(
    const char* op, const double* p, const double* points, int count, double depth2, double draft_deg, int flags, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        ExtrudeExtent extent;
        extent.has_depth2 = (flags & 1) != 0;
        extent.depth2 = depth2;
        extent.has_draft = (flags & 2) != 0;
        extent.draft_deg = draft_deg;
        extent.has_up_to = (flags & 4) != 0;
        const TopoDS_Shape none;
        const TopoDS_Shape result = build_extrude_extent(
            none, 0.0, op == nullptr ? "" : op, profile_of(p, points, count, p + 8), p[6], p[7] != 0.0, extent, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `p` is the plane's origin and turn, the axis's point (u, v) and direction (u, v), the angle in degrees, then smooth,
/// the corner count, and the corners.
LimeShape* lime_tree_feature_revolve(const char* op, const double* p, const double* points, int count, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape none;
        const TopoDS_Shape result = build_revolve(
            none, 0.0, op == nullptr ? "" : op, profile_of(p, points, count, p + 11), p + 6, p[10], volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The revolve did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `head` is 11 numbers a section, as `lime_tree_loft`. `data` is each section's points and corners.
LimeShape* lime_tree_feature_loft(const char* op, const double* head, int count, const double* data, int ruled, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<LoftSection> sections;
        size_t at = 0;
        for (int s = 0; s < count; ++s) {
            const double* h = head + 11 * static_cast<size_t>(s);
            const int points = std::max(static_cast<int>(h[9]), 0);
            const int corners = std::max(static_cast<int>(h[10]), 0);
            LoftSection section;
            for (int i = 0; i < 3; ++i) {
                section.profile.origin[i] = h[i];
                section.profile.turn[i] = h[3 + i];
            }
            section.radius = h[6];
            section.radius_v = h[7];
            section.profile.smooth = h[8] != 0.0;
            section.profile.points.assign(data + at, data + at + 2 * static_cast<size_t>(points));
            at += 2 * static_cast<size_t>(points);
            for (int i = 0; i < corners; ++i) {
                section.profile.corners.push_back(static_cast<int>(data[at + static_cast<size_t>(i)]));
            }
            at += static_cast<size_t>(corners);
            sections.push_back(std::move(section));
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape none;
        const TopoDS_Shape result = build_loft(none, 0.0, op == nullptr ? "" : op, sections, ruled != 0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The loft did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- K1 loops on a K2 feature root. Built against no solid. The point-profile feature entry points above stay as they are. ---

/// `p` is the plane's origin and turn, the depth, and symmetric (0 or 1). `loops` is one encode_loops blob.
LimeShape* lime_tree_feature_extrude_loops(const char* op, const double* p, const double* loops, int loops_len, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<ProfileLoop> decoded;
        int used = 0;
        std::string message;
        if (!decode_profile_loops(loops, loops_len, decoded, used, message) || used != loops_len) {
            set_error(error, message.empty() ? "A loop is incomplete." : message);
            return nullptr;
        }
        double volume = 0.0;
        const TopoDS_Shape none;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_extrude_loops(
            none, 0.0, op == nullptr ? "" : op, origin, turn, decoded, p[6], p[7] != 0.0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// K3 on K1 loops as a feature root. `flags` matches lime_tree_extrude_extent; there is no solid, so no face to stop at.
LimeShape* lime_tree_feature_extrude_loops_extent(
    const char* op, const double* p, const double* loops, int loops_len, double depth2, double draft_deg, int flags, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<ProfileLoop> decoded;
        int used = 0;
        std::string message;
        if (!decode_profile_loops(loops, loops_len, decoded, used, message) || used != loops_len) {
            set_error(error, message.empty() ? "A loop is incomplete." : message);
            return nullptr;
        }
        ExtrudeExtent extent;
        extent.has_depth2 = (flags & 1) != 0;
        extent.depth2 = depth2;
        extent.has_draft = (flags & 2) != 0;
        extent.draft_deg = draft_deg;
        extent.has_up_to = (flags & 4) != 0;
        double volume = 0.0;
        const TopoDS_Shape none;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_extrude_loops_extent(
            none, 0.0, op == nullptr ? "" : op, origin, turn, decoded, p[6], p[7] != 0.0, extent, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `p` is the plane's origin and turn, the axis point (u, v) and direction (u, v), and the angle in degrees.
LimeShape* lime_tree_feature_revolve_loops(const char* op, const double* p, const double* loops, int loops_len, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<ProfileLoop> decoded;
        int used = 0;
        std::string message;
        if (!decode_profile_loops(loops, loops_len, decoded, used, message) || used != loops_len) {
            set_error(error, message.empty() ? "A loop is incomplete." : message);
            return nullptr;
        }
        double volume = 0.0;
        const TopoDS_Shape none;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_revolve_loops(
            none, 0.0, op == nullptr ? "" : op, origin, turn, decoded, p + 6, p[10], volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The revolve did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Like `lime_tree_loft_loops`, against no solid. `loop_at[s]` is the blob index, or −1 for a radius or a profile.
LimeShape* lime_tree_feature_loft_loops(
    const char* op,
    const double* head,
    int count,
    const double* data,
    int ruled,
    const int* loop_at,
    const double* loops,
    int loops_len,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<LoftSection> sections;
        size_t at = 0;
        for (int s = 0; s < count; ++s) {
            const double* h = head + 11 * static_cast<size_t>(s);
            const int points = std::max(static_cast<int>(h[9]), 0);
            const int corners = std::max(static_cast<int>(h[10]), 0);
            LoftSection section;
            for (int i = 0; i < 3; ++i) {
                section.profile.origin[i] = h[i];
                section.profile.turn[i] = h[3 + i];
            }
            section.radius = h[6];
            section.radius_v = h[7];
            section.profile.smooth = h[8] != 0.0;
            if (data != nullptr && points > 0) {
                section.profile.points.assign(data + at, data + at + 2 * static_cast<size_t>(points));
            }
            at += 2 * static_cast<size_t>(points);
            for (int i = 0; i < corners; ++i) {
                section.profile.corners.push_back(static_cast<int>(data[at + static_cast<size_t>(i)]));
            }
            at += static_cast<size_t>(corners);
            if (loop_at != nullptr && loop_at[s] >= 0) {
                const int start = loop_at[s];
                if (start >= loops_len) {
                    set_error(error, "A loop is incomplete.");
                    return nullptr;
                }
                int used = 0;
                std::string message;
                if (!decode_profile_loops(loops + start, loops_len - start, section.loops, used, message)) {
                    set_error(error, message.empty() ? "A loop is incomplete." : message);
                    return nullptr;
                }
            }
            sections.push_back(std::move(section));
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape none;
        const TopoDS_Shape result = build_loft_loops(none, 0.0, op == nullptr ? "" : op, sections, ruled != 0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The loft did not make a solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `head` is 11 numbers a section: the plane's origin and turn, the radius, the radius along V, smooth, the point
/// count, and the corner count. `data` is each section's u, v pairs and then its corners, one section after another.
LimeShape* lime_tree_loft(const LimeShape* from, const char* op, const double* head, int count, const double* data, int ruled, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<LoftSection> sections;
        size_t at = 0;
        for (int s = 0; s < count; ++s) {
            const double* h = head + 11 * static_cast<size_t>(s);
            const int points = std::max(static_cast<int>(h[9]), 0);
            const int corners = std::max(static_cast<int>(h[10]), 0);
            LoftSection section;
            for (int i = 0; i < 3; ++i) {
                section.profile.origin[i] = h[i];
                section.profile.turn[i] = h[3 + i];
            }
            section.radius = h[6];
            section.radius_v = h[7];
            section.profile.smooth = h[8] != 0.0;
            section.profile.points.assign(data + at, data + at + 2 * static_cast<size_t>(points));
            at += 2 * static_cast<size_t>(points);
            for (int i = 0; i < corners; ++i) {
                section.profile.corners.push_back(static_cast<int>(data[at + static_cast<size_t>(i)]));
            }
            at += static_cast<size_t>(corners);
            sections.push_back(std::move(section));
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result = build_loft(from->held.shape, from->held.volume, op == nullptr ? "" : op, sections, ruled != 0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The loft removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- K1 profile v2. The point-list entry points above are unchanged. ---

/// `p` is the plane's origin and turn, the depth, and symmetric (0 or 1). `loops` is one encode_loops blob.
LimeShape* lime_tree_extrude_loops(const LimeShape* from, const char* op, const double* p, const double* loops, int loops_len, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<ProfileLoop> decoded;
        int used = 0;
        std::string message;
        if (!decode_profile_loops(loops, loops_len, decoded, used, message) || used != loops_len) {
            set_error(error, message.empty() ? "A loop is incomplete." : message);
            return nullptr;
        }
        double volume = 0.0;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_extrude_loops(
            from->held.shape, from->held.volume, op == nullptr ? "" : op, origin, turn, decoded, p[6], p[7] != 0.0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Lettering on a flat face (cpp/text.cpp). `p` is the plane's origin and turn, then the depth; `data` is the laid-out letters.
/// `path` gets 1 for the direct build and 2 for the boolean build.
LimeShape* lime_tree_text(const LimeShape* from, int cut, const double* p, const double* data, int data_len, int* path, char** note_out, char** error) {
    try {
        LIME_CATCH_FAULTS;
        double volume = 0.0;
        std::string message;
        int how = 0;
        Handle(BRepTools_History) replaced;
        std::string note;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_lettering(
            from->held.shape, from->held.volume, cut != 0, origin, turn, p[6], data, data_len, volume, how, replaced, note, message);
        if (!message.empty() || result.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE did not build the text." : message);
            return nullptr;
        }
        if (path != nullptr) {
            *path = how;
        }
        if (note_out != nullptr && !note.empty()) {
            *note_out = alloc(note);
        }
        return adopt(result, volume, "The text removed the solid", error, from, replaced).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Which face a point is on, for lettering on a cylinder or a cone (cpp/text.cpp): a JSON text, freed with lime_free_text.
char* lime_tree_text_face(const LimeShape* from, const double* point, char** error) {
    try {
        LIME_CATCH_FAULTS;
        return alloc(text_face_json(from->held.shape, point));
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Lettering on a cylinder or a cone. `p` is the anchor point, the depth, and 1 to force the boolean build; `data` is the
/// letters in the surface's (u, v). `path` gets 1 for the direct build and 2 for the boolean build.
LimeShape* lime_tree_text_curved(const LimeShape* from, int cut, const double* p, const double* data, int data_len, int* path, char** note_out, char** error) {
    try {
        LIME_CATCH_FAULTS;
        double volume = 0.0;
        std::string message;
        int how = 0;
        Handle(BRepTools_History) replaced;
        std::string note;
        const double point[3] = {p[0], p[1], p[2]};
        const TopoDS_Shape result = build_lettering_curved(
            from->held.shape, from->held.volume, cut != 0, point, p[3], p[4] > 0.5, data, data_len, volume, how, replaced, note, message);
        if (!message.empty() || result.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE did not build the text." : message);
            return nullptr;
        }
        if (path != nullptr) {
            *path = how;
        }
        if (note_out != nullptr && !note.empty()) {
            *note_out = alloc(note);
        }
        return adopt(result, volume, "The text removed the solid", error, from, replaced).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- Text on a sphere, a torus or a freeform face (milestone 3), cpp/text.cpp. The face under a point, held while Rust lays the text out:
// its JSON description, its surface's point and partials, and the build.
LimeSkin* lime_tree_skin_open(const LimeShape* from, const double* point, char** info, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string described;
        const double at[3] = {point[0], point[1], point[2]};
        SkinHandle* skin = skin_open(from->held.shape, at, described);
        if (skin == nullptr) {
            return nullptr;
        }
        if (info != nullptr) {
            *info = alloc(described);
        }
        return reinterpret_cast<LimeSkin*>(skin);
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// The surface's point, then Su, then Sv at (u, v) into `out` (9 numbers). 0 outside the surface.
int lime_tree_skin_d1(const LimeSkin* skin, double u, double v, double* out) {
    return skin_d1(reinterpret_cast<const SkinHandle*>(skin), u, v, out) ? 1 : 0;
}

void lime_tree_skin_free(LimeSkin* skin) {
    skin_close(reinterpret_cast<SkinHandle*>(skin));
}

/// Lettering on a sphere, a torus or a freeform face: as lime_tree_text_curved, on the face `lime_tree_skin_open` finds.
LimeShape* lime_tree_text_skin(const LimeShape* from, int cut, const double* p, const double* data, int data_len, int* path, char** note_out, char** error) {
    try {
        LIME_CATCH_FAULTS;
        double volume = 0.0;
        std::string message;
        int how = 0;
        Handle(BRepTools_History) replaced;
        std::string note;
        const double point[3] = {p[0], p[1], p[2]};
        const TopoDS_Shape result = build_lettering_skin(
            from->held.shape, from->held.volume, cut != 0, point, p[3], p[4] > 0.5, data, data_len, volume, how, replaced, note, message);
        if (!message.empty() || result.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE did not build the text." : message);
            return nullptr;
        }
        if (path != nullptr) {
            *path = how;
        }
        if (note_out != nullptr && !note.empty()) {
            *note_out = alloc(note);
        }
        return adopt(result, volume, "The text removed the solid", error, from, replaced).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// K3 on K1 loops: a second depth, a draft, or a face to stop at, on an outline with arcs, splines, or holes. `p` and
// `loops` match lime_tree_extrude_loops; `flags` matches lime_tree_extrude_extent.
LimeShape* lime_tree_extrude_loops_extent(
    const LimeShape* from,
    const char* op,
    const double* p,
    const double* loops,
    int loops_len,
    double depth2,
    double draft_deg,
    int face,
    int flags,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<ProfileLoop> decoded;
        int used = 0;
        std::string message;
        if (!decode_profile_loops(loops, loops_len, decoded, used, message) || used != loops_len) {
            set_error(error, message.empty() ? "A loop is incomplete." : message);
            return nullptr;
        }
        ExtrudeExtent extent;
        extent.has_depth2 = (flags & 1) != 0;
        extent.depth2 = depth2;
        extent.has_draft = (flags & 2) != 0;
        extent.draft_deg = draft_deg;
        extent.has_up_to = (flags & 4) != 0;
        if (extent.has_up_to) {
            if (face < 0 || face >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            extent.up_to = TopoDS::Face(from->held.faces(face + 1));
        }
        double volume = 0.0;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_extrude_loops_extent(
            from->held.shape, from->held.volume, op == nullptr ? "" : op, origin, turn, decoded, p[6], p[7] != 0.0, extent, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// I20: cells, each outline in `loops` one cell, clipped to `clip` (an encode_loops blob, `clip_len` 0 for none), in
/// one boolean. `p` and `flags` match lime_tree_extrude_loops_extent, with `p[8]` the corner radius and `p[9]` the
/// smallest area. `from` is null for a new solid. `counts` gets cells, clipped, outside, small, failed, and corners
/// full, reduced, and sharp; `note` the first cell that failed, when one did.
LimeShape* lime_tree_extrude_cells(
    const LimeShape* from,
    const char* op,
    const double* p,
    const double* loops,
    int loops_len,
    const double* clip,
    int clip_len,
    double depth2,
    double draft_deg,
    int flags,
    double* counts,
    char** note,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<ProfileLoop> decoded;
        std::vector<ProfileLoop> region;
        int used = 0;
        std::string message;
        if (!decode_profile_loops(loops, loops_len, decoded, used, message) || used != loops_len) {
            set_error(error, message.empty() ? "A loop is incomplete." : message);
            return nullptr;
        }
        if (clip_len > 0 && (!decode_profile_loops(clip, clip_len, region, used, message) || used != clip_len)) {
            set_error(error, "The region to clip to: " + (message.empty() ? std::string("a loop is incomplete.") : message));
            return nullptr;
        }
        ExtrudeExtent extent;
        extent.has_depth2 = (flags & 1) != 0;
        extent.depth2 = depth2;
        extent.has_draft = (flags & 2) != 0;
        extent.draft_deg = draft_deg;
        extent.has_up_to = (flags & 4) != 0;
        double volume = 0.0;
        CellCounts made;
        const TopoDS_Shape none;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_extrude_cells(
            from == nullptr ? none : from->held.shape,
            from == nullptr ? 0.0 : from->held.volume,
            op == nullptr ? "" : op,
            origin,
            turn,
            decoded,
            region,
            p[6],
            p[7] != 0.0,
            extent,
            p[8],
            p[9],
            made,
            volume,
            message);
        const int numbers[8] = {made.cells, made.clipped, made.outside, made.small, made.failed, made.full, made.reduced, made.sharp};
        for (int i = 0; i < 8; ++i) {
            counts[i] = numbers[i];
        }
        if (!made.first_failure.empty()) {
            set_error(note, made.first_failure);
        }
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The extrude removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// I19: `count` tools, each a solid built on its own, meet `from` in one boolean by `op`.
LimeShape* lime_tree_combine(const LimeShape* from, const char* op, const LimeShape* const* tools, int count, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Shape> shapes;
        for (int i = 0; i < count; ++i) {
            if (tools[i] != nullptr) {
                shapes.push_back(tools[i]->held.shape);
            }
        }
        double volume = 0.0;
        std::string message;
        const TopoDS_Shape result = combine_profile_tools(
            from->held.shape, from->held.volume, op == nullptr ? "" : op, shapes, "batch", volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The batch removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// A recipe's queued tools (docs/plan-native-recipes.md 7.1), as `lime_tree_combine`, with `missed[i]` set to 1 for
/// each tool that changed nothing. `missed` has `count` slots.
LimeShape* lime_tree_combine_checked(const LimeShape* from, const char* op, const LimeShape* const* tools, int count, int merge, int* missed, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Shape> shapes;
        for (int i = 0; i < count; ++i) {
            if (tools[i] != nullptr) {
                shapes.push_back(tools[i]->held.shape);
            }
        }
        double volume = 0.0;
        std::string message;
        std::vector<int> left;
        const TopoDS_Shape result = combine_tools_checked(
            from->held.shape, from->held.volume, op == nullptr ? "" : op, shapes, merge != 0, volume, message, left);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        for (int i = 0; i < count && i < static_cast<int>(left.size()); ++i) {
            missed[i] = left[static_cast<size_t>(i)];
        }
        return adopt(result, volume, "The batch removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `p` is the plane's origin and turn, the axis point (u, v) and direction (u, v), and the angle in degrees.
LimeShape* lime_tree_revolve_loops(const LimeShape* from, const char* op, const double* p, const double* loops, int loops_len, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<ProfileLoop> decoded;
        int used = 0;
        std::string message;
        if (!decode_profile_loops(loops, loops_len, decoded, used, message) || used != loops_len) {
            set_error(error, message.empty() ? "A loop is incomplete." : message);
            return nullptr;
        }
        double volume = 0.0;
        const double origin[3] = {p[0], p[1], p[2]};
        const double turn[3] = {p[3], p[4], p[5]};
        const TopoDS_Shape result = build_revolve_loops(
            from->held.shape, from->held.volume, op == nullptr ? "" : op, origin, turn, decoded, p + 6, p[10], volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The revolve removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Like `lime_tree_loft`. `loop_at[s]` is the index in `loops` where section s's blob starts, or −1 when that section
/// uses a radius or a profile. Each blob is one encode_loops value.
LimeShape* lime_tree_loft_loops(
    const LimeShape* from,
    const char* op,
    const double* head,
    int count,
    const double* data,
    int ruled,
    const int* loop_at,
    const double* loops,
    int loops_len,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<LoftSection> sections;
        size_t at = 0;
        for (int s = 0; s < count; ++s) {
            const double* h = head + 11 * static_cast<size_t>(s);
            const int points = std::max(static_cast<int>(h[9]), 0);
            const int corners = std::max(static_cast<int>(h[10]), 0);
            LoftSection section;
            for (int i = 0; i < 3; ++i) {
                section.profile.origin[i] = h[i];
                section.profile.turn[i] = h[3 + i];
            }
            section.radius = h[6];
            section.radius_v = h[7];
            section.profile.smooth = h[8] != 0.0;
            if (data != nullptr && points > 0) {
                section.profile.points.assign(data + at, data + at + 2 * static_cast<size_t>(points));
            }
            at += 2 * static_cast<size_t>(points);
            for (int i = 0; i < corners; ++i) {
                section.profile.corners.push_back(static_cast<int>(data[at + static_cast<size_t>(i)]));
            }
            at += static_cast<size_t>(corners);
            if (loop_at != nullptr && loop_at[s] >= 0) {
                const int start = loop_at[s];
                if (start >= loops_len) {
                    set_error(error, "A loop is incomplete.");
                    return nullptr;
                }
                int used = 0;
                std::string message;
                if (!decode_profile_loops(loops + start, loops_len - start, section.loops, used, message)) {
                    set_error(error, message.empty() ? "A loop is incomplete." : message);
                    return nullptr;
                }
            }
            sections.push_back(std::move(section));
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result =
            build_loft_loops(from->held.shape, from->held.volume, op == nullptr ? "" : op, sections, ruled != 0, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "The loft removed the solid", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `piece_report` of the two shapes, for the caller to free. Null when there is nothing to report.
char* lime_tree_pieces(const LimeShape* from, const LimeShape* built) {
    try {
        LIME_CATCH_FAULTS;
        const std::string text = piece_report(from->held.shape, built->held.shape);
        return text.empty() ? nullptr : alloc(text);
    } catch (...) {
        return nullptr;
    }
}

/// Every index must be a face of `from`; the Rust side resolves picks before this.
LimeShape* lime_tree_shell(const LimeShape* from, const int* faces, int count, double thickness, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Face> open;
        for (int i = 0; i < count; ++i) {
            if (faces[i] < 0 || faces[i] >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            open.push_back(TopoDS::Face(from->held.faces(faces[i] + 1)));
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result = build_shell(from->held.shape, from->held.volume, open, thickness, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "This wall is too thick for the part's smallest feature.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// The edges the op that built `shape` made or changed, as indexes, read through `out` while the shape lives.
int lime_tree_created(const LimeShape* shape, const int** out) {
    *out = shape->created.data();
    return static_cast<int>(shape->created.size());
}

/// --- A10 face provenance. Each face's parent face, or -1 when this step made it. Read through `out` while the shape lives.
int lime_tree_face_from(const LimeShape* shape, const int** out) {
    *out = shape->from_face.data();
    return static_cast<int>(shape->from_face.size());
}

/// Replace `from_face`. A group composes lineage across its internal steps so the vector indexes the solid the group started from.
void lime_tree_set_face_from(LimeShape* shape, const int* indexes, int count) {
    if (indexes == nullptr || count < 0) {
        shape->from_face.clear();
        return;
    }
    shape->from_face.assign(indexes, indexes + count);
}

/// Each of `edges` as convex (1), concave (2), or neither (0). 0 when an index is not on this solid or Open CASCADE fails.
int lime_tree_edge_kinds(const LimeShape* shape, const int* edges, int count, int* out) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Edge> found;
        for (int i = 0; i < count; ++i) {
            if (edges[i] < 0 || edges[i] >= shape->held.edges.Extent()) {
                return 0;
            }
            found.push_back(TopoDS::Edge(shape->held.edges(edges[i] + 1)));
        }
        const std::vector<int> kinds = edge_kinds(shape->held.shape, found);
        std::copy(kinds.begin(), kinds.end(), out);
        return 1;
    } catch (...) {
        return 0;
    }
}

/// How many separate solids and closed shells the shape has: a hollow body is one solid of two shells.
void lime_tree_counts(const LimeShape* shape, int* solids, int* shells) {
    *solids = count_of(shape->held.shape, TopAbs_SOLID);
    *shells = count_of(shape->held.shape, TopAbs_SHELL);
}

/// The face's centre of area and its area. 0 when the index is not on this solid.
int lime_tree_face(LimeShape* shape, int index, double* mid, double* area) {
    if (index < 0 || static_cast<size_t>(index) >= shape->faces.size()) {
        return 0;
    }
    FaceInfo& info = shape->faces[static_cast<size_t>(index)];
    if (!info.ready) {
        try {
            LIME_CATCH_FAULTS;
            GProp_GProps props;
            BRepGProp::SurfaceProperties(shape->held.faces(index + 1), props);
            const gp_Pnt centre = props.CentreOfMass();
            info.mid[0] = centre.X();
            info.mid[1] = centre.Y();
            info.mid[2] = centre.Z();
            info.area = props.Mass();
        } catch (...) {
            info.mid[0] = info.mid[1] = info.mid[2] = std::nan("");
            info.area = std::nan("");
        }
        info.ready = true;
    }
    std::memcpy(mid, info.mid, sizeof(info.mid));
    *area = info.area;
    return 1;
}

/// Outward unit normal at the face's parameter midpoint. 0 when the face has no finite normal.
int lime_tree_face_normal(LimeShape* shape, int index, double* out) {
    if (index < 0 || index >= shape->held.faces.Extent()) {
        return 0;
    }
    try {
        LIME_CATCH_FAULTS;
        const TopoDS_Face face = TopoDS::Face(shape->held.faces(index + 1));
        BRepAdaptor_Surface surface(face);
        const double u0 = surface.FirstUParameter();
        const double u1 = surface.LastUParameter();
        const double v0 = surface.FirstVParameter();
        const double v1 = surface.LastVParameter();
        if (!std::isfinite(u0) || !std::isfinite(u1) || !std::isfinite(v0) || !std::isfinite(v1)) {
            return 0;
        }
        gp_Pnt point;
        gp_Vec du;
        gp_Vec dv;
        surface.D1((u0 + u1) * 0.5, (v0 + v1) * 0.5, point, du, dv);
        gp_Vec normal = du.Crossed(dv);
        if (!(normal.SquareMagnitude() > 1e-18)) {
            return 0;
        }
        if (face.Orientation() == TopAbs_REVERSED) {
            normal.Reverse();
        }
        normal.Normalize();
        out[0] = normal.X();
        out[1] = normal.Y();
        out[2] = normal.Z();
        return 1;
    } catch (...) {
        return 0;
    }
}

/// 1 when the shape can be edited, else 0 and the refusal every edit answers.
int lime_tree_editable(const LimeShape* shape, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        if (editable(shape->held.shape, message)) {
            return 1;
        }
        set_error(error, message);
        return 0;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

void lime_tree_fingerprint(const LimeShape* shape, double* volume, int* faces, int* edges) {
    // The quick measure, not exact_volume_gk. An apply that has not meshed answers with this, and the step guard
    // reads that answer. The exact volume is a separate read, lime_tree_exact_volume.
    *volume = shape->held.volume;
    *faces = shape->held.faces.Extent();
    *edges = shape->held.edges.Extent();
}

/// 1 when this solid is a face move that took a round along.
int lime_tree_slid(const LimeShape* shape) {
    return shape->slid ? 1 : 0;
}

/// The node's exact volume as six-decimal text, cached on the held solid. 0 when it cannot be written.
int lime_tree_exact_volume(LimeShape* shape, char* out, int cap) {
    try {
        LIME_CATCH_FAULTS;
        const std::string text = exact_volume_text(shape->held);
        if (cap < 1 || static_cast<int>(text.size()) + 1 > cap) {
            return 0;
        }
        std::memcpy(out, text.c_str(), text.size() + 1);
        return 1;
    } catch (const Standard_Failure&) {
        return 0;
    } catch (...) {
        return 0;
    }
}

/// The point at the middle of the edge's parameter range, and its length. 0 when the index is not on this solid.
int lime_tree_edge(LimeShape* shape, int index, double* mid, double* length) {
    if (index < 0 || static_cast<size_t>(index) >= shape->edges.size()) {
        return 0;
    }
    EdgeInfo& info = shape->edges[static_cast<size_t>(index)];
    if (!info.ready) {
        try {
            LIME_CATCH_FAULTS;
            const TopoDS_Edge edge = TopoDS::Edge(shape->held.edges(index + 1));
            BRepAdaptor_Curve curve(edge);
            const gp_Pnt point = curve.Value((curve.FirstParameter() + curve.LastParameter()) * 0.5);
            GProp_GProps props;
            BRepGProp::LinearProperties(edge, props);
            info.mid[0] = point.X();
            info.mid[1] = point.Y();
            info.mid[2] = point.Z();
            info.length = props.Mass();
        } catch (...) {
            info.mid[0] = info.mid[1] = info.mid[2] = std::nan("");
            info.length = std::nan("");
        }
        info.ready = true;
    }
    std::memcpy(mid, info.mid, sizeof(info.mid));
    *length = info.length;
    return 1;
}

/// The tessellation for the Model reply, read through `view` until lime_tree_mesh_free, and the
/// shape's description, which lives as long as the shape. Null, and `error` set, when Open CASCADE fails.
/// `display` 1: the Model view's finer mesh with normals; 0: the mesh that is committed, sliced and exported; 2: that
/// same mesh, with the analytic normals at its corners as well.
Mesh* lime_tree_mesh(LimeShape* shape, double chord, int display, LimeMeshView* view, char** error) {
    try {
        LIME_CATCH_FAULTS;
        auto mesh = std::make_unique<Mesh>(tessellate(shape->held, chord, display == 1, display == 2));
        if (shape->held.about.empty()) {
            shape->held.about = describe(shape->held);
        }
        view->positions = reinterpret_cast<const unsigned char*>(mesh->positions.data());
        view->positions_bytes = mesh->positions.size() * sizeof(float);
        view->normals = reinterpret_cast<const unsigned char*>(mesh->normals.data());
        view->normals_bytes = mesh->normals.size() * sizeof(float);
        view->triangles = reinterpret_cast<const unsigned char*>(mesh->triangles.data());
        view->triangles_bytes = mesh->triangles.size() * sizeof(uint32_t);
        view->edge_points = reinterpret_cast<const unsigned char*>(mesh->edge_points.data());
        view->edge_points_bytes = mesh->edge_points.size() * sizeof(float);
        view->edge_offsets = reinterpret_cast<const unsigned char*>(mesh->edge_offsets.data());
        view->edge_offsets_bytes = mesh->edge_offsets.size() * sizeof(uint32_t);
        view->meta = shape->held.about.c_str();
        return mesh.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

void lime_tree_mesh_free(Mesh* mesh) { delete mesh; }

/// --- Organic surfaces S1: lazy surface inspection (per-vertex curvature buffers, UV isoparms,
/// shared-edge G0/G1/G2 continuity, and NURBS surface health).
SurfaceInspect* lime_tree_surface_inspect(
    LimeShape* shape,
    double chord,
    int want_curvature,
    int want_isoparms,
    int iso_count,
    int display,
    LimeSurfaceInspectView* view,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        auto data = std::make_unique<SurfaceInspect>(
            surface_inspect(shape->held, chord, want_curvature != 0, want_isoparms != 0, iso_count, display != 0));
        view->min_radius_mm = reinterpret_cast<const unsigned char*>(data->min_radius_mm.data());
        view->min_radius_bytes = data->min_radius_mm.size() * sizeof(float);
        view->gaussian = reinterpret_cast<const unsigned char*>(data->gaussian.data());
        view->gaussian_bytes = data->gaussian.size() * sizeof(float);
        view->mean = reinterpret_cast<const unsigned char*>(data->mean.data());
        view->mean_bytes = data->mean.size() * sizeof(float);
        view->iso_points = reinterpret_cast<const unsigned char*>(data->iso_points.data());
        view->iso_points_bytes = data->iso_points.size() * sizeof(float);
        view->meta = data->meta.c_str();
        return data.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

void lime_tree_surface_inspect_free(SurfaceInspect* data) { delete data; }

namespace {

bool decode_sweep_sections(
    const double* head,
    int count,
    const double* data,
    const double* loop_blob,
    int loop_count,
    const int* loop_at,
    std::vector<LoftSection>& sections,
    std::string& error) {
    // `build_sweep` has the lower limit of a sweep along a spine.
    if (count < 1 || count > 200) {
        error = count < 1 ? "A sweep needs at least one section." : "A sweep takes at most 200 sections.";
        return false;
    }
    sections.clear();
    sections.reserve(static_cast<size_t>(count));
    size_t pos = 0;
    for (int i = 0; i < count; ++i) {
        const double* h = head + i * 11;
        LoftSection section;
        for (int k = 0; k < 3; ++k) {
            section.profile.origin[k] = h[k];
            section.profile.turn[k] = h[k + 3];
        }
        section.radius = h[6];
        section.radius_v = h[7];
        section.profile.smooth = h[8] != 0.0;
        const int npts = static_cast<int>(std::llround(h[9]));
        const int ncorners = static_cast<int>(std::llround(h[10]));
        if (loop_at != nullptr && loop_at[i] >= 0) {
            int used = 0;
            if (!decode_profile_loops(loop_blob + loop_at[i], loop_count - loop_at[i], section.loops, used, error)) {
                return false;
            }
        } else {
            if (npts > 0) {
                section.profile.points.assign(data + pos, data + pos + static_cast<size_t>(npts) * 2);
                pos += static_cast<size_t>(npts) * 2;
            }
            if (ncorners > 0) {
                section.profile.corners.reserve(static_cast<size_t>(ncorners));
                for (int c = 0; c < ncorners; ++c) {
                    section.profile.corners.push_back(static_cast<int>(std::llround(data[pos++])));
                }
            }
        }
        sections.push_back(std::move(section));
    }
    return true;
}

}  // namespace

/// --- Organic surfaces S2: real kernel sweep (`BRepOffsetAPI_MakePipeShell`), optionally combined with `from` (null = feature root).
LimeShape* lime_tree_sweep(
    const LimeShape* from,
    const char* op,
    const double* head,
    int section_count,
    const double* data,
    const double* loop_blob,
    int loop_count,
    const int* loop_at,
    const double* spine_blob,
    int spine_count,
    const double* aux_blob,
    int aux_count,
    int mode,
    const double* binormal,
    int transition,
    const double* scale_stations,
    int scale_count,
    double twist_deg,
    int cap_start,
    int cap_end,
    double cap_length,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        SweepSpec spec;
        std::string message;
        if (!decode_sweep_sections(head, section_count, data, loop_blob, loop_count, loop_at, spec.sections, message)) {
            set_error(error, message);
            return nullptr;
        }
        int used = 0;
        if (!decode_curve3d(spine_blob, spine_count, spec.spine, used, message)) {
            set_error(error, message);
            return nullptr;
        }
        if (aux_blob != nullptr && aux_count > 0) {
            int aux_used = 0;
            if (!decode_curve3d(aux_blob, aux_count, spec.aux_spine, aux_used, message)) {
                set_error(error, message);
                return nullptr;
            }
            spec.has_aux_spine = true;
        }
        spec.mode = mode;
        if (binormal != nullptr) {
            spec.binormal[0] = binormal[0];
            spec.binormal[1] = binormal[1];
            spec.binormal[2] = binormal[2];
        }
        spec.transition = transition;
        if (scale_stations != nullptr && scale_count >= 4) {
            spec.scale_stations.assign(scale_stations, scale_stations + scale_count);
        }
        spec.twist_deg = twist_deg;
        spec.cap_start = cap_start;
        spec.cap_end = cap_end;
        spec.cap_length = cap_length;

        double volume = 0.0;
        const TopoDS_Shape base = from != nullptr ? from->held.shape : TopoDS_Shape();
        const double before = from != nullptr ? from->held.volume : 0.0;
        const Held* held_edges = from != nullptr ? &from->held : nullptr;
        const TopoDS_Shape shape = build_sweep(base, before, op != nullptr ? op : "fuse", spec, held_edges, volume, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not build the sweep" : message);
            return nullptr;
        }
        auto made = hold(shape, volume);
        if (from != nullptr) {
            inherit_about(made->held, from->held);
        }
        return made.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Organic surfaces S3: Controlled Loft v2 (apex caps, guide rails, boundary tangency/curvature, closed periodic, degree cap).
/// `apex_flags[s] != 0` marks section `s` as a punctual apex at `head[11*s .. 11*s+3]`.
/// `guides_blob` holds `guide_count` packed `Curve3DSpec` records in sequence.
/// `conds` is 10 doubles: `[start_kind, start_has_dir, sdx, sdy, sdz, start_tension, end_kind, end_has_dir, edx, edy, edz, end_tension]` (12 doubles).
LimeShape* lime_tree_loft_v2(
    const LimeShape* from,
    const char* op,
    const double* head,
    int section_count,
    const double* data,
    const double* loop_blob,
    int loop_count,
    const int* loop_at,
    const int* apex_flags,
    int ruled,
    int closed,
    int smoothing,
    int max_degree,
    const double* conds,
    const double* guides_blob,
    int guides_len,
    int guide_count,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        LoftV2Spec spec;
        spec.ruled = ruled != 0;
        spec.closed = closed != 0;
        spec.smoothing = smoothing != 0;
        spec.max_degree = max_degree;
        std::string message;
        if (!decode_sweep_sections(head, section_count, data, loop_blob, loop_count, loop_at, spec.sections, message)) {
            set_error(error, message);
            return nullptr;
        }
        if (apex_flags != nullptr) {
            for (int s = 0; s < section_count; ++s) {
                if (apex_flags[s] != 0) {
                    const double* h = head + 11 * static_cast<size_t>(s);
                    spec.sections[static_cast<size_t>(s)].has_apex = true;
                    spec.sections[static_cast<size_t>(s)].apex[0] = h[0];
                    spec.sections[static_cast<size_t>(s)].apex[1] = h[1];
                    spec.sections[static_cast<size_t>(s)].apex[2] = h[2];
                }
            }
        }
        if (conds != nullptr) {
            spec.start_cond.kind = static_cast<int>(std::llround(conds[0]));
            spec.start_cond.has_dir = conds[1] != 0.0;
            spec.start_cond.dir[0] = conds[2];
            spec.start_cond.dir[1] = conds[3];
            spec.start_cond.dir[2] = conds[4];
            spec.start_cond.tension = conds[5];
            spec.end_cond.kind = static_cast<int>(std::llround(conds[6]));
            spec.end_cond.has_dir = conds[7] != 0.0;
            spec.end_cond.dir[0] = conds[8];
            spec.end_cond.dir[1] = conds[9];
            spec.end_cond.dir[2] = conds[10];
            spec.end_cond.tension = conds[11];
        }
        if (guides_blob != nullptr && guides_len > 0 && guide_count > 0) {
            int offset = 0;
            for (int g = 0; g < guide_count; ++g) {
                if (offset >= guides_len) {
                    set_error(error, "Guide curve data is incomplete.");
                    return nullptr;
                }
                Curve3DSpec guide;
                int used = 0;
                if (!decode_curve3d(guides_blob + offset, guides_len - offset, guide, used, message)) {
                    set_error(error, message);
                    return nullptr;
                }
                offset += used;
                spec.guides.push_back(std::move(guide));
            }
        }
        double volume = 0.0;
        const TopoDS_Shape base = from != nullptr ? from->held.shape : TopoDS_Shape();
        const double before = from != nullptr ? from->held.volume : 0.0;
        const Held* held_edges = from != nullptr ? &from->held : nullptr;
        const TopoDS_Shape shape = build_loft_v2(base, before, op != nullptr ? op : "fuse", spec, held_edges, volume, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not build the loft" : message);
            return nullptr;
        }
        auto made = hold(shape, volume);
        if (from != nullptr) {
            inherit_about(made->held, from->held);
        }
        return made.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- Organic surfaces S4: Open Sheets & Surface-to-Solid Workflow ---

static bool decode_sheet_spec(
    int mode,
    const double* params,
    const double* curves_blob,
    int curves_len,
    int curve_count,
    SheetSpec& spec,
    std::string& message) {
    spec.mode = mode;
    if (params != nullptr) {
        spec.dir[0] = params[0];
        spec.dir[1] = params[1];
        spec.dir[2] = params[2];
        spec.distance = params[3];
        spec.axis_origin[0] = params[4];
        spec.axis_origin[1] = params[5];
        spec.axis_origin[2] = params[6];
        spec.angle_deg = params[7];
        spec.ruled = params[8] != 0.0;
        spec.symmetric = params[9] != 0.0;
    }
    if (curves_blob == nullptr || curves_len <= 0 || curve_count <= 0) {
        message = "A sheet needs at least one 3D curve.";
        return false;
    }
    int offset = 0;
    for (int i = 0; i < curve_count; ++i) {
        if (offset >= curves_len) {
            message = "Sheet curve data is incomplete.";
            return false;
        }
        Curve3DSpec curve;
        int used = 0;
        if (!decode_curve3d(curves_blob + offset, curves_len - offset, curve, used, message)) {
            return false;
        }
        offset += used;
        spec.curves.push_back(std::move(curve));
    }
    return true;
}

LimeShape* lime_tree_sheet(
    const LimeShape* from,
    int mode,
    const double* params,
    const double* curves_blob,
    int curves_len,
    int curve_count,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        SheetSpec spec;
        if (!decode_sheet_spec(mode, params, curves_blob, curves_len, curve_count, spec, message)) {
            set_error(error, message);
            return nullptr;
        }
        const TopoDS_Shape base = from != nullptr ? from->held.shape : TopoDS_Shape();
        const Held* held_edges = from != nullptr ? &from->held : nullptr;
        const TopoDS_Shape shape = build_sheet(base, held_edges, spec, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not build the sheet." : message);
            return nullptr;
        }
        auto made = hold(shape, 0.0);
        if (from != nullptr) inherit_about(made->held, from->held);
        return made.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_sew(
    const LimeShape* from,
    const LimeShape* const* extra_tools,
    const double* places,
    int extra_count,
    double tolerance,
    int make_solid,
    int cap_planar,
    int* out_promoted,
    int* out_naked,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<const TopoDS_Shape*> tools;
        std::vector<std::array<double, 12>> tool_places;
        for (int i = 0; i < extra_count; ++i) {
            if (extra_tools != nullptr && extra_tools[i] != nullptr) {
                tools.push_back(&extra_tools[i]->held.shape);
                std::array<double, 12> p = {1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0};
                if (places != nullptr) {
                    std::memcpy(p.data(), places + i * 12, 12 * sizeof(double));
                }
                tool_places.push_back(p);
            }
        }
        std::string message;
        double volume = 0.0;
        bool promoted = false;
        int naked = 0;
        const TopoDS_Shape shape = build_sew(
            from->held.shape, tools, tool_places, tolerance, make_solid != 0, cap_planar != 0,
            volume, promoted, naked, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not sew these surfaces." : message);
            return nullptr;
        }
        if (out_promoted != nullptr) *out_promoted = promoted ? 1 : 0;
        if (out_naked != nullptr) *out_naked = naked;
        return hold(shape, volume).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Open in Model: a mesh's flat faces sewn as drawn (`build_sewn_flat_faces`). `report` takes 13 numbers: faces built,
/// faces refused, faces sewn, shells, free edges, closed free loops, open free chains, solids, whether a closed result
/// was not a valid solid, volume, and the build, sew and solid milliseconds.
LimeShape* lime_tree_sew_flat_faces(
    const double* points,
    int point_count,
    const int* loop_points,
    const int* loop_sizes,
    int loop_count,
    const int* face_loops,
    const double* normals,
    int face_count,
    double tolerance,
    double* report,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        FlatFacesInput in;
        in.points = points;
        in.point_count = point_count;
        in.loop_points = loop_points;
        in.loop_sizes = loop_sizes;
        in.loop_count = loop_count;
        in.face_loops = face_loops;
        in.normals = normals;
        in.face_count = face_count;
        SewnFacesReport made;
        std::string message;
        const TopoDS_Shape shape = build_sewn_flat_faces(in, tolerance, made, message);
        if (report != nullptr) {
            const double values[13] = {
                double(made.faces_built), double(made.faces_refused), double(made.faces), double(made.shells),
                double(made.free_edges), double(made.free_loops), double(made.free_chains), double(made.solids),
                double(made.invalid_solid), made.volume, made.build_ms, made.sew_ms, made.solid_ms};
            std::memcpy(report, values, sizeof(values));
        }
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not sew these faces." : message);
            return nullptr;
        }
        return hold(shape, made.volume).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_thicken(
    const LimeShape* from,
    double thickness,
    int direction,
    double tolerance,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape shape = build_thicken(from->held.shape, thickness, direction, tolerance, volume, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not thicken this surface." : message);
            return nullptr;
        }
        return hold(shape, volume).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_trim_split(
    const LimeShape* from,
    const LimeShape* tool_shape,
    const double* place,
    int sheet_mode,
    const double* sheet_params,
    const double* curves_blob,
    int curves_len,
    int curve_count,
    int keep_mode,
    LimeShape** other_out,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        TopoDS_Shape cutter;
        if (tool_shape != nullptr) {
            cutter = tool_shape->held.shape;
            if (place != nullptr) {
                gp_Trsf trsf;
                trsf.SetValues(
                    place[0], place[1], place[2], place[9],
                    place[3], place[4], place[5], place[10],
                    place[6], place[7], place[8], place[11]);
                cutter = BRepBuilderAPI_Transform(cutter, trsf, true).Shape();
            }
        } else {
            SheetSpec spec;
            if (!decode_sheet_spec(sheet_mode, sheet_params, curves_blob, curves_len, curve_count, spec, message)) {
                set_error(error, message);
                return nullptr;
            }
            cutter = build_sheet(TopoDS_Shape(), &from->held, spec, message);
            if (cutter.IsNull()) {
                set_error(error, message.empty() ? "Open CASCADE could not build the cutting surface." : message);
                return nullptr;
            }
        }
        TopoDS_Shape other_shape;
        double volume = 0.0;
        const TopoDS_Shape kept = build_trim_split(
            from->held.shape, cutter, keep_mode, other_out != nullptr ? &other_shape : nullptr, volume, message);
        if (kept.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not split with this surface." : message);
            return nullptr;
        }
        // A split of a sheet is the face the cutter left. It has no solid volume,
        // so adopting it would throw the piece away.
        std::unique_ptr<LimeShape> kept_out = has_solid(kept)
            ? adopt(kept, volume, "Open CASCADE could not split with this surface.", error, from)
            : hold(kept, 0.0);
        if (!kept_out) {
            return nullptr;
        }
        // Only once the kept piece is held: a refusal hands back no other piece to free.
        if (other_out != nullptr && !other_shape.IsNull()) {
            double other_vol = has_solid(other_shape) ? volume_of(other_shape) : 0.0;
            *other_out = hold(other_shape, other_vol).release();
        }
        return kept_out.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_replace_face(
    const LimeShape* from,
    int face_index,
    const LimeShape* tool_shape,
    const double* place,
    int sheet_mode,
    const double* sheet_params,
    const double* curves_blob,
    int curves_len,
    int curve_count,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (face_index < 0 || face_index >= from->held.faces.Extent()) {
            set_error(error, "That face is not on this solid.");
            return nullptr;
        }
        std::string message;
        TopoDS_Shape replacement;
        if (tool_shape != nullptr) {
            replacement = tool_shape->held.shape;
            if (place != nullptr) {
                gp_Trsf trsf;
                trsf.SetValues(
                    place[0], place[1], place[2], place[9],
                    place[3], place[4], place[5], place[10],
                    place[6], place[7], place[8], place[11]);
                replacement = BRepBuilderAPI_Transform(replacement, trsf, true).Shape();
            }
        } else {
            SheetSpec spec;
            if (!decode_sheet_spec(sheet_mode, sheet_params, curves_blob, curves_len, curve_count, spec, message)) {
                set_error(error, message);
                return nullptr;
            }
            replacement = build_sheet(TopoDS_Shape(), &from->held, spec, message);
            if (replacement.IsNull()) {
                set_error(error, message.empty() ? "Open CASCADE could not build the replacement surface." : message);
                return nullptr;
            }
        }
        const TopoDS_Face target = TopoDS::Face(from->held.faces(face_index + 1));
        double volume = 0.0;
        const TopoDS_Shape out = build_replace_face(from->held.shape, target, replacement, volume, message);
        if (out.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not replace this face." : message);
            return nullptr;
        }
        return adopt(out, volume, "Open CASCADE could not replace this face.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_split_face(
    const LimeShape* from,
    const int* face_indexes,
    int face_count,
    const double* curve_blob,
    int curve_len,
    int has_dir,
    const double* dir,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (face_indexes == nullptr || face_count <= 0) {
            set_error(error, "Pick at least one face to split.");
            return nullptr;
        }
        std::vector<TopoDS_Face> targets;
        targets.reserve(static_cast<size_t>(face_count));
        for (int i = 0; i < face_count; ++i) {
            const int idx = face_indexes[i];
            if (idx < 0 || idx >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this shape.");
                return nullptr;
            }
            targets.push_back(TopoDS::Face(from->held.faces(idx + 1)));
        }
        std::string message;
        Curve3DSpec curve;
        int used = 0;
        if (curve_blob == nullptr || curve_len <= 0 || !decode_curve3d(curve_blob, curve_len, curve, used, message)) {
            set_error(error, message.empty() ? "SplitFace needs a valid 3D curve." : message);
            return nullptr;
        }
        const double d[3] = {
            dir != nullptr ? dir[0] : 0.0,
            dir != nullptr ? dir[1] : 0.0,
            dir != nullptr ? dir[2] : 1.0,
        };
        double volume = 0.0;
        const TopoDS_Shape out = build_split_face(from->held.shape, &from->held, targets, curve, has_dir != 0, d, volume, message);
        if (out.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not split this face." : message);
            return nullptr;
        }
        // A sheet split stays a sheet: it has no solid volume to adopt.
        if (!has_solid(from->held.shape)) {
            return hold(out, 0.0).release();
        }
        return adopt(out, volume, "Open CASCADE could not split this face.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- Organic surfaces S5: Patch and BlendSurface. The blob is the one Rust `encode_surface_blob` writes.

static bool decode_bound(const double* data, int len, int& at, PatchBoundSpec& bound, std::string& message) {
    if (data == nullptr || at + 3 > len) {
        message = "A patch side needs a curve or an edge of the sheet.";
        return false;
    }
    bound.continuity = static_cast<int>(std::llround(data[at++]));
    bound.face = static_cast<int>(std::llround(data[at++]));
    const int n_edges = static_cast<int>(std::llround(data[at++]));
    if (n_edges < 0 || n_edges > 64 || at + n_edges >= len) {
        message = "A patch side needs a curve or an edge of the sheet.";
        return false;
    }
    bound.edges.reserve(static_cast<size_t>(n_edges));
    for (int i = 0; i < n_edges; ++i) bound.edges.push_back(static_cast<int>(std::llround(data[at++])));
    if (at >= len) {
        message = "A patch side needs a curve or an edge of the sheet.";
        return false;
    }
    const int has_curve = static_cast<int>(std::llround(data[at++]));
    if (has_curve != 0) {
        int used = 0;
        if (!decode_curve3d(data + at, len - at, bound.curve, used, message)) return false;
        at += used;
        bound.has_curve = true;
    }
    return true;
}

static bool decode_surface_blob(const double* data, int len, PatchBuildSpec& patch, BlendBuildSpec& blend, bool as_blend, std::string& message) {
    if (data == nullptr || len < 7) {
        message = as_blend
            ? "A blend needs two open edges or chains. Pick one chain on each sheet."
            : "A patch needs between 2 and 20 boundary curves or edges.";
        return false;
    }
    int at = 0;
    const int n_bounds = static_cast<int>(std::llround(data[at++]));
    const int n_guides = static_cast<int>(std::llround(data[at++]));
    const int n_points = static_cast<int>(std::llround(data[at++]));
    const double tolerance = data[at++];
    const double tension_a = data[at++];
    const double tension_b = data[at++];
    const int op_continuity = static_cast<int>(std::llround(data[at++]));
    if (n_bounds < 0 || n_bounds > 20 || n_guides < 0 || n_guides > 20 || n_points < 0 || n_points > 50) {
        message = "A patch needs between 2 and 20 boundary curves or edges.";
        return false;
    }
    std::vector<PatchBoundSpec> bounds;
    bounds.reserve(static_cast<size_t>(n_bounds));
    for (int i = 0; i < n_bounds; ++i) {
        PatchBoundSpec bound;
        if (!decode_bound(data, len, at, bound, message)) return false;
        bounds.push_back(std::move(bound));
    }
    std::vector<Curve3DSpec> guides;
    guides.reserve(static_cast<size_t>(n_guides));
    for (int i = 0; i < n_guides; ++i) {
        Curve3DSpec curve;
        int used = 0;
        if (at >= len || !decode_curve3d(data + at, len - at, curve, used, message)) return false;
        at += used;
        guides.push_back(std::move(curve));
    }
    if (at + n_points * 3 > len) {
        message = "A patch side needs a curve or an edge of the sheet.";
        return false;
    }
    std::vector<std::array<double, 3>> points;
    points.reserve(static_cast<size_t>(n_points));
    for (int i = 0; i < n_points; ++i) {
        points.push_back({data[at], data[at + 1], data[at + 2]});
        at += 3;
    }
    if (as_blend) {
        if (bounds.size() != 2) {
            message = "A blend needs two open edges or chains. Pick one chain on each sheet.";
            return false;
        }
        blend.a = std::move(bounds[0]);
        blend.b = std::move(bounds[1]);
        blend.continuity = op_continuity;
        blend.tension_a = tension_a;
        blend.tension_b = tension_b;
        blend.tolerance = tolerance;
        return true;
    }
    patch.bounds = std::move(bounds);
    patch.guides = std::move(guides);
    patch.points = std::move(points);
    patch.tolerance = tolerance;
    return true;
}

LimeShape* lime_tree_patch(const LimeShape* from, const double* blob, int len, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        PatchBuildSpec spec;
        BlendBuildSpec unused;
        if (!decode_surface_blob(blob, len, spec, unused, false, message)) {
            set_error(error, message);
            return nullptr;
        }
        const TopoDS_Shape base = from != nullptr ? from->held.shape : TopoDS_Shape();
        const Held* held = from != nullptr ? &from->held : nullptr;
        const TopoDS_Shape shape = build_patch(base, held, spec, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not fill this opening. Use G1 on a smoother boundary, or split the opening into fewer sides." : message);
            return nullptr;
        }
        auto made = hold(shape, 0.0);
        if (from != nullptr) inherit_about(made->held, from->held);
        return made.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_blend_surface(const LimeShape* from, const double* blob, int len, char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (from == nullptr) {
            set_error(error, "A blend needs two open edges or chains. Pick one chain on each sheet.");
            return nullptr;
        }
        std::string message;
        PatchBuildSpec unused;
        BlendBuildSpec spec;
        if (!decode_surface_blob(blob, len, unused, spec, true, message)) {
            set_error(error, message);
            return nullptr;
        }
        const TopoDS_Shape shape = build_blend(from->held.shape, &from->held, spec, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "Open CASCADE could not bridge these edges. Move them closer, or lower the tension." : message);
            return nullptr;
        }
        auto made = hold(shape, 0.0);
        inherit_about(made->held, from->held);
        return made.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

LimeShape* lime_tree_nurbs_surface(const LimeShape* from, const double* blob, int len, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const TopoDS_Shape base = from != nullptr ? from->held.shape : TopoDS_Shape();
        const TopoDS_Shape shape = build_nurbs_surface(base, blob, len, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "This NURBS surface could not be built." : message);
            return nullptr;
        }
        auto made = hold(shape, 0.0);
        if (from != nullptr) inherit_about(made->held, from->held);
        return made.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// 1 and `out` set, or 0 and `error` set.
int lime_tree_distance(
    const LimeShape* shape,
    const char* a_kind,
    int a_index,
    const char* b_kind,
    int b_index,
    double* out,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        if (!measure_distance(shape->held, a_kind, a_index, b_kind, b_index, *out, message)) {
            set_error(error, message);
            return 0;
        }
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// Exact BRepExtrema minimum distance between two shapes. Returns 1 with `out` set, or 0 with `error` set.
int lime_tree_shape_distance(
    const LimeShape* a,
    const LimeShape* b,
    double* out,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        BRepExtrema_DistShapeShape dist(a->held.shape, b->held.shape);
        if (!dist.IsDone()) {
            dist.Perform();
        }
        if (!dist.IsDone() || dist.NbSolution() < 1) {
            set_error(error, "Open CASCADE could not measure shape distance");
            return 0;
        }
        *out = dist.Value();
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

// --- K4: faceExtrude, moveFaces, faceLoops. Keep this block together. ---

/// `up_to` below 0 is no stop face. Every index is a face of `from`; the Rust side resolves picks first.
LimeShape* lime_tree_face_extrude(
    const LimeShape* from,
    int face,
    double distance,
    double draft_deg,
    int up_to,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= from->held.faces.Extent()) {
            set_error(error, "That face is not on this solid.");
            return nullptr;
        }
        const TopoDS_Face picked = TopoDS::Face(from->held.faces(face + 1));
        TopoDS_Face until_face;
        const TopoDS_Face* until = nullptr;
        if (up_to >= 0) {
            if (up_to >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            until_face = TopoDS::Face(from->held.faces(up_to + 1));
            until = &until_face;
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result = build_face_extrude(
            from->held.shape, from->held.volume, picked, distance, draft_deg, until, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "Open CASCADE could not extrude this face.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `indexes` and `distances` are `count` faces of `from` and how far each moves along its outward normal. `settle` 1 goes
/// as far as works where they cannot go all the way, each the same share of its distance: `placed`.
LimeShape* lime_tree_move_faces(
    const LimeShape* from,
    const int* indexes,
    const double* distances,
    int count,
    int settle,
    double* placed,
    char** error) {
    *placed = 1.0;
    try {
        LIME_CATCH_FAULTS;
        std::vector<FaceOffset> rows;
        rows.reserve(static_cast<size_t>(std::max(count, 0)));
        for (int i = 0; i < count; ++i) {
            if (indexes[i] < 0 || indexes[i] >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            FaceOffset row;
            row.face = TopoDS::Face(from->held.faces(indexes[i] + 1));
            row.distance = distances[i];
            rows.push_back(row);
        }
        std::string message;
        double volume = 0.0;
        bool slid = false;
        TopoDS_Shape result = build_move_faces(from->held.shape, from->held.volume, rows, volume, message, slid);
        double most = 0.0;
        for (const FaceOffset& row : rows) {
            most = std::abs(row.distance) > std::abs(most) ? row.distance : most;
        }
        if (!message.empty() && settle != 0 && most != 0.0) {
            const Settled found = settle_along(
                [&](double spot) {
                    std::vector<FaceOffset> part = rows;
                    for (FaceOffset& row : part) {
                        row.distance *= spot / most;
                    }
                    std::string why;
                    double less = 0.0;
                    bool slides = false;
                    const TopoDS_Shape made = build_move_faces(from->held.shape, from->held.volume, part, less, why, slides);
                    if (!why.empty() || made.IsNull()) {
                        return TopoDS_Shape();
                    }
                    volume = less;
                    slid = slides;
                    return made;
                },
                most);
            if (!found.shape.IsNull()) {
                message.clear();
                result = found.shape;
                *placed = found.a / most;
            }
        }
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        auto made = adopt(result, volume, "This face cannot move with its neighbours here. Push or pull adds material instead: hold Alt.", error, from);
        if (made) {
            made->slid = slid;
        }
        return made.release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// The flat `face` of `from` turned by `degrees` about the line through `point` along `axis`. `settle`, `placed` and
/// `nearest` are as for `lime_tree_move_edges`.
LimeShape* lime_tree_turn_face(
    const LimeShape* from, int face, const double* point, const double* axis, double degrees, int settle, double* placed, int* nearest, char** error) {
    *nearest = 0;
    *placed = 0.0;
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= from->held.faces.Extent()) {
            set_error(error, "That face is not on this solid.");
            return nullptr;
        }
        const gp_Vec along(axis[0], axis[1], axis[2]);
        if (along.Magnitude() < 1.0e-9) {
            set_error(error, "The line a face turns about needs a direction.");
            return nullptr;
        }
        std::string message;
        double volume = 0.0;
        bool elsewhere = false;
        const TopoDS_Shape result = build_turn_face(
            from->held.shape, TopoDS::Face(from->held.faces(face + 1)), gp_Pnt(point[0], point[1], point[2]), gp_Dir(along), degrees, settle != 0, *placed,
            elsewhere, volume, message);
        *nearest = elsewhere ? 1 : 0;
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "Open CASCADE could not turn this face.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// The hole, pocket or boss `face` is part of, moved by `offset`. `what` gets its name, at most 15 letters.
LimeShape* lime_tree_move_feature(
    const LimeShape* from, int face, const double* offset, int settle, double* placed, int* nearest, char* what, char** error) {
    *nearest = 0;
    what[0] = 0;
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= from->held.faces.Extent()) {
            set_error(error, "That face is not on this solid.");
            return nullptr;
        }
        std::string message;
        std::string name;
        double volume = 0.0;
        gp_Vec used;
        bool elsewhere = false;
        const TopoDS_Shape result = build_move_feature(
            from->held.shape, TopoDS::Face(from->held.faces(face + 1)), gp_Vec(offset[0], offset[1], offset[2]), settle != 0, used, elsewhere, name, volume,
            message);
        placed[0] = used.X();
        placed[1] = used.Y();
        placed[2] = used.Z();
        *nearest = elsewhere ? 1 : 0;
        const size_t length = std::min<size_t>(name.size(), 15);
        std::copy_n(name.begin(), length, what);
        what[length] = 0;
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "Open CASCADE could not move this.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// What `face` is part of, as JSON: `{faces, along, what}`. An error, the reason, when it is no hole, pocket or boss.
char* lime_tree_feature(const LimeShape* shape, int face, char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= shape->held.faces.Extent()) {
            set_error(error, "That face is not on this solid.");
            return nullptr;
        }
        Feature feature;
        std::string message;
        if (!read_feature(as_solid(shape->held.shape), TopoDS::Face(shape->held.faces(face + 1)), feature, message)) {
            set_error(error, message);
            return nullptr;
        }
        std::ostringstream out;
        out.imbue(std::locale::classic());
        out.precision(17);
        out << "{\"what\":\"" << feature.what << "\",\"faces\":[";
        for (size_t i = 0; i < feature.faces.size(); ++i) {
            out << (i > 0 ? "," : "") << shape->held.faces.FindIndex(feature.faces[i]) - 1;
        }
        out << "],\"along\":[";
        for (size_t i = 0; i < feature.along.size(); ++i) {
            out << (i > 0 ? "," : "") << "[" << feature.along[i].X() << "," << feature.along[i].Y() << "," << feature.along[i].Z() << "]";
        }
        out << "]}";
        return alloc(out.str());
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

int lime_tree_face_total(const LimeShape* shape) { return shape->held.faces.Extent(); }

/// `indexes` are `count` faces of `from`, taken off. `gone` has room for every face of `from`, and gets the ones that went:
/// the picked ones, or with them the rest of what they belong to. `gone_count` is how many.
LimeShape* lime_tree_delete_faces(const LimeShape* from, const int* indexes, int count, int* gone, int* gone_count, char** error) {
    *gone_count = 0;
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Face> picked;
        for (int i = 0; i < count; ++i) {
            if (indexes[i] < 0 || indexes[i] >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            picked.push_back(TopoDS::Face(from->held.faces(indexes[i] + 1)));
        }
        std::vector<TopoDS_Face> went;
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result = build_delete_faces(from->held.shape, picked, went, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        for (const TopoDS_Face& face : went) {
            const int at = from->held.faces.FindIndex(face);
            if (at > 0) {
                gone[(*gone_count)++] = at - 1;
            }
        }
        return adopt(result, volume, "Open CASCADE could not delete this face.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `indexes` are `count` edges of `from`, moved together by `offset`, three numbers. `stay` is three numbers, the end of
/// the one edge that stays, or null. `settle` 1 takes the nearest place
/// that works. `placed` gets the offset used; `nearest` 1 when the move is refused and `placed` is where it could go.
LimeShape* lime_tree_move_edges(
    const LimeShape* from,
    const int* indexes,
    int count,
    const double* offset,
    const double* stay,
    int settle,
    double* placed,
    int* nearest,
    char** error) {
    *nearest = 0;
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Edge> edges;
        edges.reserve(static_cast<size_t>(std::max(count, 0)));
        for (int i = 0; i < count; ++i) {
            if (indexes[i] < 0 || indexes[i] >= from->held.edges.Extent()) {
                set_error(error, "That edge is not on this solid.");
                return nullptr;
            }
            edges.push_back(TopoDS::Edge(from->held.edges(indexes[i] + 1)));
        }
        std::string message;
        double volume = 0.0;
        gp_Vec used;
        bool elsewhere = false;
        const gp_Pnt end = stay != nullptr ? gp_Pnt(stay[0], stay[1], stay[2]) : gp_Pnt();
        const TopoDS_Shape result = build_move_edges(
            from->held.shape, edges, gp_Vec(offset[0], offset[1], offset[2]), stay != nullptr ? &end : nullptr, settle != 0, used, elsewhere, volume,
            message);
        placed[0] = used.X();
        placed[1] = used.Y();
        placed[2] = used.Z();
        *nearest = elsewhere ? 1 : 0;
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "Open CASCADE could not move this edge.", error, from).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// `faces` are `count` faces of `from`. `pull` is three numbers. `neutral_face` below 0 is no face.
/// `plane` is six numbers, origin then normal, or null. A face Open CASCADE cannot draft refuses the whole op.
LimeShape* lime_tree_draft(
    const LimeShape* from,
    const int* faces,
    int count,
    double angle_deg,
    const double* pull,
    int neutral_face,
    const double* plane,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (count < 1) {
            set_error(error, "Pick a face to draft.");
            return nullptr;
        }
        std::vector<TopoDS_Face> picked;
        std::vector<int> names;
        picked.reserve(static_cast<size_t>(count));
        names.reserve(static_cast<size_t>(count));
        for (int i = 0; i < count; ++i) {
            if (faces[i] < 0 || faces[i] >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            picked.push_back(TopoDS::Face(from->held.faces(faces[i] + 1)));
            names.push_back(faces[i]);
        }
        gp_Dir direction;
        if (pull == nullptr) {
            direction = gp_Dir(0, 0, 1);
        } else {
            const gp_Vec along(pull[0], pull[1], pull[2]);
            if (!(along.Magnitude() > 1e-12)) {
                set_error(error, "The pull direction must be a direction.");
                return nullptr;
            }
            direction = gp_Dir(along);
        }
        TopoDS_Face neutral_held;
        const TopoDS_Face* neutral = nullptr;
        if (neutral_face >= 0) {
            if (neutral_face >= from->held.faces.Extent()) {
                set_error(error, "That face is not on this solid.");
                return nullptr;
            }
            neutral_held = TopoDS::Face(from->held.faces(neutral_face + 1));
            neutral = &neutral_held;
        }
        gp_Pnt origin;
        gp_Dir normal;
        const gp_Pnt* plane_origin = nullptr;
        const gp_Dir* plane_normal = nullptr;
        if (neutral == nullptr && plane != nullptr) {
            const gp_Vec along(plane[3], plane[4], plane[5]);
            if (!(along.Magnitude() > 1e-12) || !std::isfinite(plane[0]) || !std::isfinite(plane[1]) || !std::isfinite(plane[2])) {
                set_error(error, "The neutral plane needs an origin and a normal.");
                return nullptr;
            }
            origin = gp_Pnt(plane[0], plane[1], plane[2]);
            normal = gp_Dir(along);
            plane_origin = &origin;
            plane_normal = &normal;
        }
        std::string message;
        double volume = 0.0;
        const TopoDS_Shape result = build_draft(
            from->held.shape, from->held.volume, picked, names, angle_deg, direction, neutral, plane_origin, plane_normal, volume, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return adopt(result, volume, "Open CASCADE could not build this draft.", error, from).release();
    } catch (const Standard_Failure&) {
        set_error(error, "Open CASCADE could not build this draft.");
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// The face's outline in its plane, as JSON `{origin, turn, loops}`, for the caller to free.
char* lime_tree_face_loops(const LimeShape* shape, int face, char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= shape->held.faces.Extent()) {
            set_error(error, "That face is not on this solid.");
            return nullptr;
        }
        std::string message;
        const std::string text = face_loops_json(TopoDS::Face(shape->held.faces(face + 1)), message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return alloc(text);
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

// --- Recipe reads (I5–I7). Keep this block together. ---
/// I5: `face`'s outline inset `inset` mm, sampled to `chord` mm, in the frame `frame` (origin, U, V), or the face's
/// own when `frame` is null.
char* lime_tree_face_region(const LimeShape* shape, int face, const double* frame, double inset, double chord, char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (face < 0 || face >= shape->held.faces.Extent()) {
            set_error(error, "That face is not on this solid.");
            return nullptr;
        }
        std::string message;
        const std::string text = face_region_json(TopoDS::Face(shape->held.faces(face + 1)), frame, inset, chord, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return alloc(text);
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Exact ray hits on the solid already held. `rays` is origin and direction, six doubles a ray.
char* lime_tree_surface_at(const LimeShape* shape, const double* rays, int count, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const std::string text = surface_at_json(shape->held, rays, count, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return alloc(text);
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// I6: the solid cut by `plane` (origin, normal), in the frame `frame` (origin, U, V) on that plane.
char* lime_tree_section(const LimeShape* shape, const double* plane, const double* frame, double chord, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const std::string text = section_json(shape->held.shape, plane, frame, chord, message);
        if (!message.empty()) {
            set_error(error, message);
            return nullptr;
        }
        return alloc(text);
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}
// --- end recipe reads ---

int lime_tree_write_step(const LimeShape* shape, const char* path, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        if (!write_step(shape->held.shape, path, message)) {
            set_error(error, message);
            return 0;
        }
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// --- Split to print (D12). `count` solids written as one STEP file of free shapes, each a product named by the
/// matching entry of `names` (UTF-8), through the XCAF document writer.
/// --- Assemblies M9. With `places`, twelve numbers a solid (a turn row by row, times one uniform scale, then a move),
/// each solid is written where its numbers put it: a copy of its geometry, moved.
/// --- Part colour (docs/plan-kicad-parts.md, section 3). With `has_colors` and `colors`, three numbers a solid (sRGB,
/// 0 to 1), a solid whose `has_colors` entry is non-zero is written in that colour.
int lime_tree_write_step_many(const LimeShape* const* shapes, const char* const* names, const double* places, const int* has_colors, const double* colors, int count, const char* path, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Shape> solids;
        std::vector<std::string> product_names;
        std::vector<StepColor> solid_colors;
        if (has_colors != nullptr && colors != nullptr) {
            solid_colors.resize(static_cast<size_t>(count));
            for (int index = 0; index < count; ++index) {
                if (has_colors[index] == 0) continue;
                solid_colors[index].set = true;
                solid_colors[index].rgb[0] = colors[3 * index];
                solid_colors[index].rgb[1] = colors[3 * index + 1];
                solid_colors[index].rgb[2] = colors[3 * index + 2];
            }
        }
        for (int index = 0; index < count; ++index) {
            TopoDS_Shape solid = shapes[index]->held.shape;
            if (places != nullptr) {
                const double* p = places + 12 * index;
                const double scale = std::sqrt(p[0] * p[0] + p[3] * p[3] + p[6] * p[6]);
                gp_Quaternion turn(gp_Mat(p[0] / scale, p[1] / scale, p[2] / scale, p[3] / scale, p[4] / scale, p[5] / scale, p[6] / scale, p[7] / scale, p[8] / scale));
                turn.Normalize();
                gp_Trsf trsf;
                trsf.SetRotation(turn);
                if (std::abs(scale - 1.0) > 1e-12) {
                    trsf.SetScaleFactor(scale);
                }
                trsf.SetTranslationPart(gp_Vec(p[9], p[10], p[11]));
                BRepBuilderAPI_Transform moved(solid, trsf, true);
                if (!moved.IsDone() || moved.Shape().IsNull()) {
                    set_error(error, "Open CASCADE did not place these solids");
                    return 0;
                }
                solid = moved.Shape();
            }
            solids.push_back(solid);
            product_names.emplace_back(names[index]);
        }
        std::string message;
        if (!write_step_named(solids, product_names, solid_colors, path, message)) {
            set_error(error, message);
            return 0;
        }
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// --- Pose export E1. Writes a STEP AP242 assembly tree via XCAF: `part_count` distinct parts and `member_count`
/// placed instances, nested by `parents` (-1 for root), each referencing `part_ids[i]` and optionally coloured by
/// `colors` (3 doubles per member when `has_colors[i]` is non-zero).
int lime_tree_write_step_assembly(
    const char* assembly_name,
    const LimeShape* const* parts,
    const char* const* part_names,
    int part_count,
    const char* const* member_names,
    const int* parents,
    const int* part_ids,
    const double* places,
    const int* has_colors,
    const double* colors,
    int member_count,
    const char* path,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<TopoDS_Shape> part_shapes;
        std::vector<std::string> pnames;
        part_shapes.reserve(part_count);
        pnames.reserve(part_count);
        for (int i = 0; i < part_count; ++i) {
            part_shapes.push_back(parts[i]->held.shape);
            pnames.emplace_back(part_names[i]);
        }
        std::vector<StepAssemblyMember> members;
        members.reserve(member_count);
        for (int i = 0; i < member_count; ++i) {
            StepAssemblyMember m;
            m.name = member_names[i];
            m.parent = parents[i];
            m.part_index = part_ids[i];
            std::memcpy(m.place, places + 12 * i, 12 * sizeof(double));
            if (has_colors != nullptr && colors != nullptr && has_colors[i] != 0) {
                m.has_color = true;
                m.color[0] = colors[3 * i];
                m.color[1] = colors[3 * i + 1];
                m.color[2] = colors[3 * i + 2];
            }
            members.push_back(std::move(m));
        }
        std::string message;
        if (!write_step_assembly(assembly_name ? assembly_name : "Assembly", part_shapes, pnames, members, path, message)) {
            set_error(error, message);
            return 0;
        }
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// --- Pose export E1. Reads a STEP assembly tree back via XCAF as JSON for kernel round-trip tests.
char* lime_tree_read_step_assembly(const char* path, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        std::string json = read_step_assembly_json(path, message);
        if (json.empty()) {
            set_error(error, message.empty() ? "Open CASCADE could not read this STEP file" : message);
            return nullptr;
        }
        return alloc(json);
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// --- Split to print (D12). The free shapes of a STEP file, up to `max`, each held on its own in `out`, and
/// their product names, one per line, in `names`. The answer is how many there are, or -1 with `error`.
int lime_tree_read_step_named(const char* path, LimeShape** out, int max, char** names, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<std::pair<std::string, TopoDS_Shape>> read;
        std::string message;
        if (!read_step_named(path, read, message)) {
            set_error(error, message);
            return -1;
        }
        if (static_cast<int>(read.size()) > max) {
            set_error(error, "This STEP file has more solids than were asked for");
            return -1;
        }
        std::string lines;
        for (size_t index = 0; index < read.size(); ++index) {
            out[index] = hold(read[index].second, volume_of(read[index].second)).release();
            lines += read[index].first;
            lines += '\n';
        }
        *names = alloc(lines);
        return static_cast<int>(read.size());
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return -1;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return -1;
    }
}

/// --- Split to print. Each solid of `shape` held on its own, up to `max` of them, in the order the shape lists them;
/// the answer is how many there are, or -1 when there are more.
int lime_tree_solids(const LimeShape* shape, LimeShape** out, int max) {
    try {
        LIME_CATCH_FAULTS;
        std::vector<std::unique_ptr<LimeShape>> made;
        for (TopExp_Explorer explorer(shape->held.shape, TopAbs_SOLID); explorer.More(); explorer.Next()) {
            if (static_cast<int>(made.size()) >= max) {
                return -1;
            }
            made.push_back(hold(explorer.Current(), volume_of(explorer.Current())));
        }
        for (size_t index = 0; index < made.size(); ++index) {
            out[index] = made[index].release();
        }
        return static_cast<int>(made.size());
    } catch (...) {
        return -1;
    }
}

#ifdef LIME_OCCT_TEST_HOOKS
/// Debug builds only, for tests: the shape with every surface and curve converted to NURBS, as a STEP file may store a
/// flat face or a straight edge.
/// Debug builds only, for tests: step's shape mirrored in the plane x = 0 (`mirror`, geometry rebuilt, so every plane
/// has an indirect placement), or moved by `offset` as a TopLoc_Location on the shape (geometry untouched).
LimeShape* lime_tree_test_place(const LimeShape* shape, int mirror, const double* offset, char** error) {
    try {
        LIME_CATCH_FAULTS;
        TopoDS_Shape made;
        if (mirror != 0) {
            gp_Trsf trsf;
            trsf.SetMirror(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)));
            BRepBuilderAPI_Transform transform(shape->held.shape, trsf, true);
            made = transform.Shape();
        } else {
            gp_Trsf trsf;
            trsf.SetTranslation(gp_Vec(offset[0], offset[1], offset[2]));
            made = shape->held.shape.Moved(TopLoc_Location(trsf));
        }
        if (!has_solid(made)) {
            return hold(made, 0.0).release();
        }
        return adopt(made, volume_of(as_solid(made)), "Open CASCADE did not place the shape", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Debug builds only, for tests: the last Hermite patch or blend's own measure, as JSON (kernel.cpp note_last_fill).
char* lime_tree_test_last_fill() {
    return alloc(last_fill_report());
}

/// Debug builds only. Both volume paths on the solid the step holds, as JSON.
char* lime_tree_test_volume_paths(const LimeShape* shape) {
    try {
        LIME_CATCH_FAULTS;
        if (shape == nullptr || shape->held.shape.IsNull()) {
            return alloc("{\"error\":\"no shape\"}");
        }
        return alloc(volume_paths_json(shape->held.shape, shape->held.volume));
    } catch (const Standard_Failure&) {
        return alloc("{\"error\":\"volume paths failed\"}");
    } catch (...) {
        return alloc("{\"error\":\"volume paths failed\"}");
    }
}

/// Debug builds only. The gaps from the step's largest solid to the others, both ways, as JSON. Null when that fails.
char* lime_tree_test_gaps(const LimeShape* shape) {
    try {
        LIME_CATCH_FAULTS;
        return alloc(gap_paths_json(shape->held.shape));
    } catch (...) {
        return nullptr;
    }
}

LimeShape* lime_tree_test_nurbs(const LimeShape* shape, char** error) {
    try {
        LIME_CATCH_FAULTS;
        BRepBuilderAPI_NurbsConvert convert(shape->held.shape, true);
        if (!convert.IsDone()) {
            set_error(error, "Open CASCADE did not convert the solid");
            return nullptr;
        }
        const TopoDS_Shape made = convert.Shape();
        return adopt(made, volume_of(as_solid(made)), "Open CASCADE did not convert the solid", error, nullptr).release();
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Debug builds only, for tests: how good the solid's mesh at `chord` is, as JSON text. `triangles`; `maxDeviationMm`,
/// the farthest a triangle lies from its face's surface, measured at each triangle's middle and at the middle of each
/// of its sides (the flat point against the nearest point of the surface, looked for from the mean of the corners'
/// parameters, and at a tip or a pole, where one parameter is free, from the other corners' alone); `minAngleDeg`, the
/// sharpest corner of any triangle; `areaOffPct`, the most the triangles of one face of 1 mm² or more differ in area
/// from the face itself, in percent (triangles folded over each other, or missing, show here); `slivers`, the triangles with a corner under 5 degrees; `flat`, the triangles of
/// no area; and `unmeshed`, the faces with no triangles.
char* lime_tree_test_mesh(LimeShape* shape, double chord, char** error) {
    try {
        LIME_CATCH_FAULTS;
        tessellate(shape->held, chord);
        long triangles = 0;
        double worst_area = 0.0;
        long slivers = 0;
        long flat = 0;
        int unmeshed = 0;
        double deviation = 0.0;
        double sharpest = 180.0;
        for (int index = 1; index <= shape->held.faces.Extent(); ++index) {
            const TopoDS_Face face = TopoDS::Face(shape->held.faces(index));
            TopLoc_Location location;
            const Handle(Poly_Triangulation)& mesh = BRep_Tool::Triangulation(face, location);
            if (mesh.IsNull() || mesh->NbTriangles() == 0) {
                unmeshed += 1;
                continue;
            }
            const Handle(Geom_Surface) surface = BRep_Tool::Surface(face);
            Handle(ShapeAnalysis_Surface) nearest;
            if (!surface.IsNull()) {
                nearest = new ShapeAnalysis_Surface(surface);
            }
            const gp_Trsf place = location.Transformation();
            // The points of an edge that is one point in space, and whether u is the parameter that is free there.
            std::map<int, bool> tips;
            for (TopExp_Explorer edges(face, TopAbs_EDGE); edges.More(); edges.Next()) {
                const TopoDS_Edge edge = TopoDS::Edge(edges.Current());
                const Handle(Poly_PolygonOnTriangulation)& line = BRep_Tool::PolygonOnTriangulation(edge, mesh, location);
                if (line.IsNull() || !BRep_Tool::Degenerated(edge) || !mesh->HasUVNodes()) {
                    continue;
                }
                const gp_XY across = mesh->UVNode(line->Node(line->NbNodes())).XY() - mesh->UVNode(line->Node(1)).XY();
                for (int n = 1; n <= line->NbNodes(); ++n) {
                    tips[line->Node(n)] = std::abs(across.X()) > std::abs(across.Y());
                }
            }
            double covered = 0.0;
            for (int t = 1; t <= mesh->NbTriangles(); ++t) {
                int n[3] = {0, 0, 0};
                mesh->Triangle(t).Get(n[0], n[1], n[2]);
                gp_Pnt p[3];
                for (int k = 0; k < 3; ++k) {
                    p[k] = mesh->Node(n[k]).Transformed(place);
                }
                triangles += 1;
                covered += 0.5 * gp_Vec(p[0], p[1]).Crossed(gp_Vec(p[0], p[2])).Magnitude();
                double least = 180.0;
                bool area = true;
                for (int k = 0; k < 3; ++k) {
                    const gp_Vec a(p[k], p[(k + 1) % 3]);
                    const gp_Vec b(p[k], p[(k + 2) % 3]);
                    if (a.Magnitude() < 1e-12 || b.Magnitude() < 1e-12) {
                        area = false;
                        break;
                    }
                    least = std::min(least, a.Angle(b) * 180.0 / 3.14159265358979323846);
                }
                if (!area || least < 1e-6) {
                    flat += 1;
                    continue;
                }
                sharpest = std::min(sharpest, least);
                if (least < 5.0) {
                    slivers += 1;
                }
                if (surface.IsNull() || !mesh->HasUVNodes()) {
                    continue;
                }
                const gp_Pnt2d uv[3] = {mesh->UVNode(n[0]), mesh->UVNode(n[1]), mesh->UVNode(n[2])};
                const double weights[4][3] = {{1.0 / 3, 1.0 / 3, 1.0 / 3}, {0.5, 0.5, 0.0}, {0.0, 0.5, 0.5}, {0.5, 0.0, 0.5}};
                for (const auto& w : weights) {
                    double u = 0.0, v = 0.0, of_u = 0.0, of_v = 0.0;
                    for (int k = 0; k < 3; ++k) {
                        const auto tip = tips.find(n[k]);
                        const bool free_u = tip != tips.end() && tip->second, free_v = tip != tips.end() && !tip->second;
                        u += free_u ? 0.0 : w[k] * uv[k].X();
                        of_u += free_u ? 0.0 : w[k];
                        v += free_v ? 0.0 : w[k] * uv[k].Y();
                        of_v += free_v ? 0.0 : w[k];
                    }
                    if (of_u <= 0.0 || of_v <= 0.0) {
                        continue;
                    }
                    u /= of_u;
                    v /= of_v;
                    const gp_XYZ flat_point = w[0] * p[0].XYZ() + w[1] * p[1].XYZ() + w[2] * p[2].XYZ();
                    const gp_Pnt at(flat_point);
                    double away = surface->Value(u, v).Distance(at);
                    if (away > 1e-9) {
                        const gp_Pnt2d found = nearest->NextValueOfUV(gp_Pnt2d(u, v), at, 1e-7);
                        away = std::min(away, nearest->Value(found).Distance(at));
                    }
                    deviation = std::max(deviation, away);
                }
            }
            GProp_GProps props;
            BRepGProp::SurfaceProperties(face, props);
            if (props.Mass() >= 1.0) {
                worst_area = std::max(worst_area, 100.0 * std::abs(covered - props.Mass()) / props.Mass());
            }
        }
        std::ostringstream out;
        out.precision(9);
        out << "{\"areaOffPct\":" << worst_area << ",\"triangles\":" << triangles << ",\"maxDeviationMm\":" << deviation << ",\"minAngleDeg\":" << sharpest
            << ",\"slivers\":" << slivers << ",\"flat\":" << flat << ",\"unmeshed\":" << unmeshed << "}";
        return alloc(out.str());
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Debug builds only, for tests: the cheap checks of a text build against the exact ones, on the face nearest `point`, as JSON text.
char* lime_tree_test_text(const LimeShape* shape, const double* point, char** error) {
    try {
        LIME_CATCH_FAULTS;
        const double at[3] = {point[0], point[1], point[2]};
        return alloc(text_checks_json(shape->held.shape, at));
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return nullptr;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return nullptr;
    }
}

/// Debug builds only. `Geom_BSplineCurve::D0` at each parameter of the curve a profile NURBS edge is built from.
int lime_tree_eval_nurbs_curve(
    const double* poles,
    int npoles,
    const double* weights,
    int degree,
    const double* knots,
    const int* mults,
    int nknots,
    int periodic,
    const double* params,
    int nparams,
    double* out,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        if (!lime_occt::eval_nurbs_curve(
                poles, npoles, weights, degree, knots, mults, nknots, periodic != 0, params, nparams, out, message)) {
            set_error(error, message.empty() ? "Open CASCADE did not evaluate the NURBS curve." : message);
            return 0;
        }
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// Debug builds only. `Geom_BSplineSurface::D0` at each (u, v).
int lime_tree_eval_nurbs_surface(
    const double* poles,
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
    const double* params,
    int nparams,
    double* out,
    char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        if (!lime_occt::eval_nurbs_surface(
                poles,
                nu,
                nv,
                weights,
                degree_u,
                degree_v,
                knots_u,
                mults_u,
                nknots_u,
                knots_v,
                mults_v,
                nknots_v,
                params,
                nparams,
                out,
                message)) {
            set_error(error, message.empty() ? "Open CASCADE did not evaluate the NURBS surface." : message);
            return 0;
        }
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// Debug builds only, for tests: points on the surface `nurbsSurface` commits for `blob` (k1.rs encode_nurbs_blob), at
/// each `(u, v)` of `params`, into `out` (three numbers a point). 0, and `error` set, when the op would refuse.
int lime_tree_eval_built_nurbs_surface(const double* blob, int len, const double* params, int nparams, double* out, char** error) {
    try {
        LIME_CATCH_FAULTS;
        std::string message;
        const TopoDS_Shape shape = build_nurbs_surface(TopoDS_Shape(), blob, len, message);
        if (shape.IsNull()) {
            set_error(error, message.empty() ? "This NURBS surface could not be built." : message);
            return 0;
        }
        TopExp_Explorer faces(shape, TopAbs_FACE);
        if (!faces.More()) {
            set_error(error, "This NURBS surface could not be built.");
            return 0;
        }
        const Handle(Geom_Surface) surface = BRep_Tool::Surface(TopoDS::Face(faces.Current()));
        for (int i = 0; i < nparams; ++i) {
            const gp_Pnt point = surface->Value(params[i * 2], params[i * 2 + 1]);
            out[i * 3] = point.X();
            out[i * 3 + 1] = point.Y();
            out[i * 3 + 2] = point.Z();
        }
        return 1;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// Debug builds only: the solid's edges. `sameParameter` is how many are flagged same-parameter. `maxPcurveGapMm` is the
/// farthest a point on an edge's pcurve sits from the 3D curve, sampled at nine stations. A gap past the commit's
/// crack tolerance is where two faces can mesh the same edge apart.
char* lime_tree_test_seams(const LimeShape* shape) {
    try {
        LIME_CATCH_FAULTS;
        int edges = 0;
        int same = 0;
        int degenerate = 0;
        double max_tol = 0.0;
        double max_gap = 0.0;
        NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> seen;
        for (TopExp_Explorer face_it(shape->held.shape, TopAbs_FACE); face_it.More(); face_it.Next()) {
            const TopoDS_Face face = TopoDS::Face(face_it.Current());
            const Handle(Geom_Surface) surface = BRep_Tool::Surface(face);
            for (TopExp_Explorer edge_it(face, TopAbs_EDGE); edge_it.More(); edge_it.Next()) {
                const TopoDS_Edge edge = TopoDS::Edge(edge_it.Current());
                const int before = seen.Extent();
                seen.Add(edge);
                const bool added = seen.Extent() != before;
                if (BRep_Tool::Degenerated(edge)) {
                    if (added) {
                        degenerate += 1;
                    }
                    continue;
                }
                if (added) {
                    edges += 1;
                    if (BRep_Tool::SameParameter(edge)) {
                        same += 1;
                    }
                    max_tol = std::max(max_tol, BRep_Tool::Tolerance(edge));
                }
                if (surface.IsNull()) {
                    continue;
                }
                double first = 0.0;
                double last = 0.0;
                const Handle(Geom2d_Curve) pcurve = BRep_Tool::CurveOnSurface(edge, face, first, last);
                if (pcurve.IsNull() || !(last > first)) {
                    continue;
                }
                const BRepAdaptor_Curve curve(edge);
                const double t0 = curve.FirstParameter();
                const double t1 = curve.LastParameter();
                if (!(t1 > t0) || !std::isfinite(t0) || !std::isfinite(t1)) {
                    continue;
                }
                for (int station = 0; station <= 8; ++station) {
                    const double at = static_cast<double>(station) / 8.0;
                    const gp_Pnt on_curve = curve.Value(t0 + (t1 - t0) * at);
                    const gp_Pnt2d uv = pcurve->Value(first + (last - first) * at);
                    max_gap = std::max(max_gap, on_curve.Distance(surface->Value(uv.X(), uv.Y())));
                }
            }
        }
        std::ostringstream out;
        out.setf(std::ios::fixed);
        out.precision(9);
        out << "{\"edges\":" << edges << ",\"sameParameter\":" << same << ",\"degenerate\":" << degenerate
            << ",\"maxEdgeTolMm\":" << max_tol << ",\"maxPcurveGapMm\":" << max_gap << '}';
        return alloc(out.str());
    } catch (const Standard_Failure&) {
        return alloc("{\"error\":\"seam check failed\"}");
    } catch (...) {
        return alloc("{\"error\":\"seam check failed\"}");
    }
}

/// Debug builds only, for tests: a curve read off a null edge on the shape's first face. That is the access violation
/// inside TKBRep (BRep_Tool::CurveOnSurface) a wall push beside raised lettering hit, so a test can prove the guard.
/// With `nested`, the same fault with two phase timers open (`fault_in_nested_timers`).
int lime_tree_test_fault(const LimeShape* shape, int nested, char** error) {
    try {
        LIME_CATCH_FAULTS;
        if (nested != 0) {
            fault_in_nested_timers(TopoDS::Face(shape->held.faces(1)));
        } else {
            const BRepAdaptor_Curve curve(TopoDS_Edge(), TopoDS::Face(shape->held.faces(1)));
        }
        set_error(error, "The null edge did not fault");
        return 0;
    } catch (const Standard_Failure& failure) {
        set_failure(error, failure);
        return 0;
    } catch (...) {
        set_error(error, "Open CASCADE failed");
        return 0;
    }
}

/// Debug builds only, for tests: `timing_open` at a bridge entry point, outside any timer.
int lime_tree_test_timing() { return timing_open(); }
#endif

}  // extern "C"
