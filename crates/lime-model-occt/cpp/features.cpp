// --- DE4 and DE3 (docs/plan-direct-edit.md): what a face belongs to, and taking it off the part. ---
// A hole, a pocket or a boss stands on the faces around it by closed loops inside their outlines. So from one of its
// faces the rest is found by walking over its edges, up to the ones that lie on such an inner loop. A slot, a notch or a
// step is open at a side and has no such loop: its faces are the ones that meet in inner corners.

#include "kernel.h"

#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <ChFi3d.hxx>
#include <GProp_GProps.hxx>
#include <Geom2d_Curve.hxx>
#include <Geom_Surface.hxx>
#include <Standard_Failure.hxx>
#include <TopLoc_Location.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Pln.hxx>
#include <gp_Trsf.hxx>

#include <algorithm>
#include <cmath>
#include <optional>

namespace lime_occt {

namespace {

const char* kNoMeet = "The faces around this one cannot meet to close the gap, so nothing was deleted.";
const char* kNoMeetMany = "The faces around these cannot meet to close the gap, so nothing was deleted.";

/// A round face has a seam from end to end, and a hole over the seam is part of its one outline. Such a hole is still a
/// loop of its own: without the seam its edges close, and going along them does not lead around the face.
bool on_loop_over_seam(const TopoDS_Face& face, const TopoDS_Wire& outline, const TopoDS_Edge& edge) {
    std::vector<TopoDS_Edge> rest;
    bool seamed = false;
    for (TopExp_Explorer exp(outline, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge one = TopoDS::Edge(exp.Current());
        if (BRep_Tool::IsClosed(one, face)) {
            seamed = true;
        } else if (!BRep_Tool::Degenerated(one)) {
            rest.push_back(one);
        }
    }
    if (!seamed) {
        return false;
    }
    std::vector<TopoDS_Edge> loop;
    ShapeNumbers ends;
    const auto take = [&](size_t index) {
        TopoDS_Vertex a;
        TopoDS_Vertex b;
        TopExp::Vertices(rest[index], a, b);
        ends.Add(a);
        ends.Add(b);
        loop.push_back(rest[index]);
        rest.erase(rest.begin() + static_cast<std::ptrdiff_t>(index));
    };
    const auto start = std::find_if(rest.begin(), rest.end(), [&](const TopoDS_Edge& one) { return one.IsSame(edge); });
    if (start == rest.end()) {
        return false;
    }
    take(static_cast<size_t>(start - rest.begin()));
    for (size_t i = 0; i < rest.size();) {
        TopoDS_Vertex a;
        TopoDS_Vertex b;
        TopExp::Vertices(rest[i], a, b);
        if (ends.Contains(a) || ends.Contains(b)) {
            take(i);
            i = 0;
        } else {
            ++i;
        }
    }
    gp_XY gone(0.0, 0.0);
    for (const TopoDS_Edge& one : loop) {
        double first = 0.0;
        double last = 0.0;
        const Handle(Geom2d_Curve) curve = BRep_Tool::CurveOnSurface(one, face, first, last);
        if (curve.IsNull()) {
            return false;
        }
        const gp_XY step = curve->Value(last).XY() - curve->Value(first).XY();
        gone += one.Orientation() == TopAbs_REVERSED ? -step : step;
    }
    return gone.Modulus() < 1.0e-3;
}

/// `edge` lies on a loop inside the outline of `face`, as the rim of a hole does.
bool on_inner_loop(const TopoDS_Face& face, const TopoDS_Edge& edge) {
    const TopoDS_Wire outline = BRepTools::OuterWire(face);
    for (TopExp_Explorer wire(face, TopAbs_WIRE); wire.More(); wire.Next()) {
        if (wire.Current().IsSame(outline)) {
            continue;
        }
        for (TopExp_Explorer exp(wire.Current(), TopAbs_EDGE); exp.More(); exp.Next()) {
            if (exp.Current().IsSame(edge)) {
                return true;
            }
        }
    }
    return on_loop_over_seam(face, outline, edge);
}

/// `face` as it stands on `solid`: a builder's history does not say which side of it the material is on.
TopoDS_Face as_on(const TopoDS_Shape& solid, const TopoDS_Shape& face) {
    for (TopExp_Explorer exp(solid, TopAbs_FACE); exp.More(); exp.Next()) {
        if (exp.Current().IsSame(face)) {
            return TopoDS::Face(exp.Current());
        }
    }
    return {};
}

/// Both faces look the same way: a floor that has become a ceiling closes a gap too, and is not what anyone asked for.
/// Two on different surfaces are not compared.
bool look_the_same_way(const TopoDS_Face& before, const TopoDS_Face& after) {
    if (after.IsNull()) {
        return false;
    }
    if (BRepAdaptor_Surface(before).GetType() == GeomAbs_Plane) {
        gp_Dir a;
        gp_Dir b;
        return outward_normal(before, a) && outward_normal(after, b) && a.Dot(b) > 0.0;
    }
    TopLoc_Location here;
    TopLoc_Location there;
    return BRep_Tool::Surface(before, here) != BRep_Tool::Surface(after, there) || before.Orientation() == after.Orientation();
}

/// `solid` without `gone`, the faces around closing the gap. Null when they do not, or when others went or changed too.
TopoDS_Shape without(const TopoDS_Shape& solid, const ShapeNumbers& gone) {
    BRepAlgoAPI_Defeaturing tool;
    tool.SetShape(solid);
    for (int i = 1; i <= gone.Extent(); ++i) {
        tool.AddFaceToRemove(gone(i));
    }
    tool.Build();
    if (!tool.IsDone() || tool.HasErrors() || tool.Shape().IsNull() || !has_solid(tool.Shape())) {
        return {};
    }
    const TopoDS_Shape out = as_solid(tool.Shape());
    // It can report success with a face left on, or with a notch filled that nobody named: every face is looked at.
    // And only the faces next to the ones that go may change: without its floor a blind hole would come out at the
    // other side of the part.
    ShapeNumbers corners;
    for (int i = 1; i <= gone.Extent(); ++i) {
        TopExp::MapShapes(gone(i), TopAbs_VERTEX, corners);
    }
    const auto next_to = [&](const TopoDS_Shape& face) {
        for (TopExp_Explorer exp(face, TopAbs_VERTEX); exp.More(); exp.Next()) {
            if (corners.Contains(exp.Current())) {
                return true;
            }
        }
        return false;
    };
    int before = 0;
    for (TopExp_Explorer exp(solid, TopAbs_FACE); exp.More(); exp.Next()) {
        before += 1;
        if (tool.IsDeleted(exp.Current()) != gone.Contains(exp.Current())) {
            return {};
        }
        const NCollection_List<TopoDS_Shape>& after = tool.Modified(exp.Current());
        if (!after.IsEmpty() && !gone.Contains(exp.Current()) && !next_to(exp.Current())) {
            double area = 0.0;
            for (const TopoDS_Shape& now : after) {
                area += area_of(now);
            }
            const double was = area_of(exp.Current());
            if (std::abs(area - was) > 1.0e-6 * std::max(1.0, was)) {
                return {};
            }
        }
        for (const TopoDS_Shape& now : after) {
            if (now.ShapeType() == TopAbs_FACE && !look_the_same_way(TopoDS::Face(exp.Current()), as_on(out, now))) {
                return {};
            }
        }
    }
    if (count_of(out, TopAbs_SOLID) != 1 || count_of(out, TopAbs_FACE) > before - gone.Extent() || !BRepCheck_Analyzer(out, true, true).IsValid()
        || !(volume_of(out) > 1.0e-6) || damaged_solid(out)) {
        return {};
    }
    return out;
}

/// The faces that meet `face` in inner corners, and those these meet so: the walls and the floor of a slot or a step.
/// None for a face something stands on, which would take in all that stands there.
std::vector<TopoDS_Face> inner_corner_of(const TopoDS_Shape& solid, const TopoDS_Face& face) {
    FaceOwners owners;
    TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, owners);
    ShapeNumbers own;
    own.Add(face);
    for (int i = 1; i <= own.Extent(); ++i) {
        const TopoDS_Face one = TopoDS::Face(own(i));
        int outlines = 0;
        for (TopExp_Explorer wire(one, TopAbs_WIRE); wire.More(); wire.Next()) {
            outlines += 1;
        }
        if (outlines > 1) {
            return {};
        }
        for (TopExp_Explorer exp(one, TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
            const int at = owners.FindIndex(edge);
            if (at <= 0 || BRep_Tool::Degenerated(edge)) {
                continue;
            }
            for (const TopoDS_Shape& next : owners.FindFromIndex(at)) {
                if (!own.Contains(next) && ChFi3d::DefineConnectType(edge, one, TopoDS::Face(next), 1.0e-4, false) == ChFiDS_Concave) {
                    own.Add(next);
                }
            }
        }
    }
    std::vector<TopoDS_Face> out;
    for (int i = 1; i <= own.Extent(); ++i) {
        out.push_back(TopoDS::Face(own(i)));
    }
    return out;
}

void add_all(ShapeNumbers& to, const std::vector<TopoDS_Face>& faces) {
    for (const TopoDS_Face& face : faces) {
        to.Add(face);
    }
}

/// Two unit vectors square to `normal`: world axes where it is one, so the numbers are the ones a person reads; on a slope
/// the level way and the way up.
void across(const gp_Dir& normal, gp_Dir& u, gp_Dir& v) {
    const gp_Dir axes[3] = {gp_Dir(1, 0, 0), gp_Dir(0, 1, 0), gp_Dir(0, 0, 1)};
    for (int i = 0; i < 3; ++i) {
        if (normal.IsParallel(axes[i], 1.0e-9)) {
            u = axes[i == 0 ? 1 : 0];
            v = axes[i == 2 ? 1 : 2];
            return;
        }
    }
    u = gp_Dir(0, 0, 1).Crossed(normal);
    v = normal.Crossed(u);
    // The level way counts along the axis it runs nearest to, and up is up.
    if ((std::abs(u.X()) >= std::abs(u.Y()) ? u.X() : u.Y()) < 0.0) {
        u.Reverse();
    }
    if (v.Z() < 0.0) {
        v.Reverse();
    }
}

/// The directions that slide every one of `hosts` along itself: across a flat one, along a cylinder's axis. Two, one, or
/// none.
std::vector<gp_Dir> slides_of(const std::vector<TopoDS_Face>& hosts) {
    std::vector<gp_Dir> normals;
    std::optional<gp_Dir> line;
    for (const TopoDS_Face& host : hosts) {
        const BRepAdaptor_Surface form(host);
        if (form.GetType() == GeomAbs_Plane) {
            const gp_Dir normal = form.Plane().Axis().Direction();
            if (std::none_of(normals.begin(), normals.end(), [&](const gp_Dir& have) { return have.IsParallel(normal, 1.0e-7); })) {
                normals.push_back(normal);
            }
        } else if (form.GetType() == GeomAbs_Cylinder) {
            const gp_Dir axis = form.Cylinder().Axis().Direction();
            if (line && !line->IsParallel(axis, 1.0e-7)) {
                return {};
            }
            line = axis;
        } else {
            return {};
        }
    }
    if (!line && normals.size() == 1) {
        gp_Dir u;
        gp_Dir v;
        across(normals.front(), u, v);
        return {u, v};
    }
    if (!line && normals.size() >= 2) {
        line = normals[0].Crossed(normals[1]);
    }
    if (!line || std::any_of(normals.begin(), normals.end(), [&](const gp_Dir& normal) { return std::abs(normal.Dot(*line)) > 1.0e-7; })) {
        return {};
    }
    return {*line};
}

gp_Pnt middle_of(const std::vector<TopoDS_Face>& faces) {
    GProp_GProps all;
    for (const TopoDS_Face& face : faces) {
        GProp_GProps one;
        BRepGProp::SurfaceProperties(face, one);
        all.Add(one);
    }
    return all.CentreOfMass();
}

/// How far `point` is over `face` where `edge` runs on it, measured out of the part. 0 when it does not.
double over_at(const TopoDS_Face& face, const TopoDS_Edge& edge, const gp_Pnt& point) {
    double first = 0.0;
    double last = 0.0;
    const Handle(Geom2d_Curve) curve = BRep_Tool::CurveOnSurface(edge, face, first, last);
    if (curve.IsNull()) {
        return 0.0;
    }
    bool on = false;
    for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More() && !on; exp.Next()) {
        on = exp.Current().IsSame(edge);
    }
    if (!on) {
        return 0.0;
    }
    const gp_Pnt2d at = curve->Value(0.5 * (first + last));
    gp_Pnt here;
    gp_Vec du;
    gp_Vec dv;
    BRepAdaptor_Surface(face).D1(at.X(), at.Y(), here, du, dv);
    const gp_Vec out = du.Crossed(dv);
    if (out.Magnitude() < 1.0e-12) {
        return 0.0;
    }
    return gp_Vec(here, point).Dot(out.Normalized()) * (face.Orientation() == TopAbs_REVERSED ? -1.0 : 1.0);
}

/// `a` with `b` added or taken away. Null when Open CASCADE gives up.
TopoDS_Shape combined(const TopoDS_Shape& a, const TopoDS_Shape& b, bool add) {
    TopoDS_Shape out;
    if (add) {
        BRepAlgoAPI_Fuse tool(a, b);
        out = tool.IsDone() && !tool.HasErrors() ? tool.Shape() : TopoDS_Shape();
    } else {
        BRepAlgoAPI_Cut tool(a, b);
        out = tool.IsDone() && !tool.HasErrors() ? tool.Shape() : TopoDS_Shape();
    }
    return out;
}

const char* kNoFeature = "This face is not part of a hole, a pocket or a boss that stands clear of the part's sides.";

} // namespace

bool read_feature(const TopoDS_Shape& solid, const TopoDS_Face& face, Feature& feature, std::string& error) {
    std::vector<TopoDS_Face> hosts;
    feature.faces = feature_of(solid, face, &hosts);
    if (feature.faces.empty()) {
        error = kNoFeature;
        return false;
    }
    // Over the face it stands on it is a boss, under it it is cut in. Round walls only make a hole.
    const gp_Pnt middle = middle_of(feature.faces);
    double height = 0.0;
    for (const TopoDS_Face& one : feature.faces) {
        for (TopExp_Explorer exp(one, TopAbs_EDGE); exp.More(); exp.Next()) {
            height += over_at(hosts.front(), TopoDS::Edge(exp.Current()), middle);
        }
    }
    const bool over = height > 0.0;
    const bool bent = std::all_of(feature.faces.begin(), feature.faces.end(), [&](const TopoDS_Face& one) {
        return BRepAdaptor_Surface(one).GetType() != GeomAbs_Plane || count_of(one, TopAbs_EDGE) <= 2;
    });
    feature.what = over ? "boss" : bent ? "hole" : "pocket";
    feature.along = slides_of(hosts);
    if (feature.along.empty()) {
        error = "This " + feature.what + " stands on faces it cannot slide along.";
        return false;
    }
    return true;
}

TopoDS_Shape build_move_feature(
    const TopoDS_Shape& current,
    const TopoDS_Face& face,
    const gp_Vec& offset,
    bool may_settle,
    gp_Vec& placed,
    bool& nearest,
    std::string& what,
    double& volume,
    std::string& error) {
    nearest = false;
    placed = gp_Vec(0, 0, 0);
    if (count_of(current, TopAbs_SOLID) != 1) {
        error = "Moving a hole, a pocket or a boss works on a part of one body.";
        return {};
    }
    const TopoDS_Shape solid = as_solid(current);
    Feature feature;
    if (!read_feature(solid, face, feature, error)) {
        return {};
    }
    what = feature.what;
    const double a = offset.Dot(gp_Vec(feature.along[0]));
    const double b = feature.along.size() > 1 ? offset.Dot(gp_Vec(feature.along[1])) : 0.0;
    if (!std::isfinite(a) || !std::isfinite(b) || std::hypot(a, b) <= 1.0e-6) {
        error = "A " + what + " moves along the face it stands on: the offset needs a part along that.";
        return {};
    }
    note_build();
    try {
        // The part without it, and what it adds to that and takes from it.
        ShapeNumbers own;
        add_all(own, feature.faces);
        const TopoDS_Shape plain = without(solid, own);
        if (plain.IsNull()) {
            error = "This " + what + " cannot be taken off the part and put back here.";
            return {};
        }
        const TopoDS_Shape added = combined(solid, plain, false);
        const TopoDS_Shape taken = combined(plain, solid, false);
        const bool adds = !added.IsNull() && has_solid(added) && volume_of(added) > 1.0e-9;
        const bool takes = !taken.IsNull() && has_solid(taken) && volume_of(taken) > 1.0e-9;
        const double wanted = volume_of(solid);
        const double surface = area_of(solid);
        const int faces = count_of(solid, TopAbs_FACE);
        const auto at = [&](double x, double y) -> TopoDS_Shape {
            try {
                gp_Trsf there;
                there.SetTranslation(gp_Vec(feature.along[0]) * x + (feature.along.size() > 1 ? gp_Vec(feature.along[1]) * y : gp_Vec(0, 0, 0)));
                TopoDS_Shape out = plain;
                if (adds) {
                    out = combined(out, added.Moved(TopLoc_Location(there)), true);
                }
                if (takes && !out.IsNull()) {
                    out = combined(out, taken.Moved(TopLoc_Location(there)), false);
                }
                if (out.IsNull() || !has_solid(out)) {
                    return {};
                }
                out = as_solid(out);
                if (count_of(out, TopAbs_FACE) != faces) {
                    out = as_solid(merge_same_domain(out, nullptr));
                }
                // It has only gone elsewhere, so nothing about the part's measure may be different.
                if (count_of(out, TopAbs_SOLID) != 1 || count_of(out, TopAbs_FACE) != faces || std::abs(volume_of(out) - wanted) > 1.0e-6 * wanted
                    || std::abs(area_of(out) - surface) > 1.0e-6 * surface || !BRepCheck_Analyzer(out, true, true).IsValid() || damaged_solid(out)) {
                    return {};
                }
                return out;
            } catch (const Standard_Failure&) {
                return {};
            }
        };
        Settled found{at(a, b), a, b};
        const bool there = !found.shape.IsNull();
        if (!there) {
            found = feature.along.size() > 1 ? settle_near(at, a, b) : settle_along([&](double x) { return at(x, 0.0); }, a);
        }
        if (found.shape.IsNull()) {
            error = "This " + what + " has nowhere to go that way: it would run out of the face it stands on, or into something.";
            return {};
        }
        placed = gp_Vec(feature.along[0]) * found.a + (feature.along.size() > 1 ? gp_Vec(feature.along[1]) * found.b : gp_Vec(0, 0, 0));
        if (!there && !may_settle) {
            nearest = true;
            error = "This " + what + " cannot go there: it would run out of the face it stands on, or into something.";
            return {};
        }
        volume = volume_of(found.shape);
        return found.shape;
    } catch (const Standard_Failure&) {
        error = "This " + what + " cannot be taken off the part and put back here.";
        return {};
    }
}

std::vector<TopoDS_Face> feature_of(const TopoDS_Shape& solid, const TopoDS_Face& face, std::vector<TopoDS_Face>* hosts) {
    FaceOwners owners;
    TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, owners);
    ShapeNumbers own;
    ShapeNumbers around;
    own.Add(face);
    for (int i = 1; i <= own.Extent(); ++i) {
        for (TopExp_Explorer exp(own(i), TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
            const int at = owners.FindIndex(edge);
            if (at <= 0 || BRep_Tool::Degenerated(edge)) {
                continue;
            }
            for (const TopoDS_Shape& next : owners.FindFromIndex(at)) {
                if (own.Contains(next)) {
                    continue;
                }
                (on_inner_loop(TopoDS::Face(next), edge) ? around : own).Add(next);
            }
        }
    }
    std::vector<TopoDS_Face> out;
    // The walk that comes to no such loop went over the whole part; one that takes in what it stands on is no feature.
    bool apart = around.Extent() > 0;
    for (int i = 1; i <= around.Extent(); ++i) {
        apart = apart && !own.Contains(around(i));
    }
    if (!apart) {
        return out;
    }
    for (int i = 1; i <= own.Extent(); ++i) {
        out.push_back(TopoDS::Face(own(i)));
    }
    if (hosts != nullptr) {
        hosts->clear();
        for (int i = 1; i <= around.Extent(); ++i) {
            hosts->push_back(TopoDS::Face(around(i)));
        }
    }
    return out;
}

TopoDS_Shape build_delete_faces(const TopoDS_Shape& current, const std::vector<TopoDS_Face>& picked, std::vector<TopoDS_Face>& gone, double& volume, std::string& error) {
    gone.clear();
    if (picked.empty()) {
        error = "Pick a face to delete.";
        return {};
    }
    if (count_of(current, TopAbs_SOLID) != 1) {
        error = "Deleting a face works on a part of one body.";
        return {};
    }
    const TopoDS_Shape solid = as_solid(current);
    note_build();
    // Just these; then the rounds they were made with; then every round those touch; then the hole, pocket or boss; then
    // the slot or step.
    std::vector<ShapeNumbers> tries;
    const auto add_try = [&](const auto& more_of) {
        ShapeNumbers set;
        for (const TopoDS_Face& face : picked) {
            set.Add(face);
            add_all(set, more_of(face));
        }
        if (std::none_of(tries.begin(), tries.end(), [&](const ShapeNumbers& have) {
                bool same = have.Extent() == set.Extent();
                for (int i = 1; i <= set.Extent() && same; ++i) {
                    same = have.Contains(set(i));
                }
                return same;
            })) {
            tries.push_back(set);
        }
    };
    add_try([](const TopoDS_Face&) { return std::vector<TopoDS_Face>(); });
    add_try([&](const TopoDS_Face& face) { return rounds_with(solid, face, true); });
    add_try([&](const TopoDS_Face& face) { return rounds_with(solid, face, false); });
    add_try([&](const TopoDS_Face& face) { return feature_of(solid, face, nullptr); });
    add_try([&](const TopoDS_Face& face) { return inner_corner_of(solid, face); });
    const int all = count_of(solid, TopAbs_FACE);
    for (const ShapeNumbers& set : tries) {
        if (set.Extent() >= all) {
            continue;
        }
        TopoDS_Shape out;
        try {
            out = without(solid, set);
        } catch (const Standard_Failure&) {
            out.Nullify();
        }
        if (!out.IsNull()) {
            for (int i = 1; i <= set.Extent(); ++i) {
                gone.push_back(TopoDS::Face(set(i)));
            }
            volume = volume_of(out);
            return out;
        }
    }
    error = picked.size() > 1 ? kNoMeetMany : kNoMeet;
    return {};
}

} // namespace lime_occt
