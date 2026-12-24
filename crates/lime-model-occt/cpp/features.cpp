// --- DE4 and DE3 (docs/plan-direct-edit.md): what a face belongs to, and taking it off the part. ---
// A hole, a pocket or a boss stands on the faces around it by closed loops inside their outlines. So from one of its
// faces the rest is found by walking over its edges, up to the ones that lie on such an inner loop. A slot, a notch or a
// step is open at a side and has no such loop: its faces are the ones that meet in inner corners.

#include "kernel.h"

#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <ChFi3d.hxx>
#include <Geom_Surface.hxx>
#include <Standard_Failure.hxx>
#include <TopLoc_Location.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Wire.hxx>

#include <algorithm>
#include <cmath>

namespace lime_occt {

namespace {

const char* kNoMeet = "The faces around this one cannot meet to close the gap, so nothing was deleted.";
const char* kNoMeetMany = "The faces around these cannot meet to close the gap, so nothing was deleted.";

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
    return false;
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
    if (count_of(out, TopAbs_SOLID) != 1 || count_of(out, TopAbs_FACE) > before - gone.Extent() || !BRepCheck_Analyzer(out).IsValid()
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

} // namespace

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
