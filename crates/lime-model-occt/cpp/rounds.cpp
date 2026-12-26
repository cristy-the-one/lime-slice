// --- DE2c (docs/plan-direct-edit.md): a part without some of its rounds, and the way back. ---
// A flat face that runs into a round cannot turn or slide on its own: the round would have to change with it. So the
// rounds that touch it are taken off, the sharp part is changed, and the same edges are rounded again with the same
// radii. The way back is tried first on the unchanged part and has to give it back exactly; else nothing is done.
// A bevel that runs over a round (a chamfer all round a plate with round corners) is one smooth band, and comes off and
// goes on again with it, at the two distances it has.

#include "kernel.h"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GProp_GProps.hxx>
#include <Geom2d_Curve.hxx>
#include <Message_ProgressIndicator.hxx>
#include <Standard_Failure.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

#include <algorithm>
#include <cmath>
#include <functional>
#include <map>
#include <memory>
#include <numeric>
#include <set>

namespace lime_occt {

/// One edge to round, or to bevel: the corner between two faces, by the numbers they had on the part before.
struct RoundMark {
    int a = 0;
    int b = 0;
    /// The round's radius, or how far the bevel reaches on `a`.
    double radius = 0.0;
    /// How far a bevel reaches on `b`. 0 for a round.
    double other = 0.0;
    /// The round face it makes, by its number.
    int makes = 0;
    /// Two faces can meet at several edges: how many, which one this is along `sorted`, counted from 0.
    int among = 1;
    int which = 0;
    gp_Vec sorted;
};

struct RoundsPlan {
    std::vector<std::vector<RoundMark>> steps;
    /// How many faces have a number on the part with its rounds. A corner between rounds has none.
    size_t numbers = 0;
};

namespace {

/// Rounded again, the part may be this far off over the rounds' own surface, in mm: a round between slanted faces is a
/// B-spline, laid out a little differently when it begins at another edge.
constexpr double kSameRound = 1.0e-3;

/// A round's radius read at several places may differ by this part of itself: a rolling ball laid out as a B-spline.
constexpr double kSameRadius = 1.0e-3;

/// How sharply `face` bends across `edge`, 1/mm, at `part` of the edge's own length. Below 0 when it cannot be told.
double bend_across(const TopoDS_Edge& edge, const TopoDS_Face& face, double part) {
    double first = 0.0;
    double last = 0.0;
    const occ::handle<Geom2d_Curve> on = BRep_Tool::CurveOnSurface(edge, face, first, last);
    if (on.IsNull()) {
        return -1.0;
    }
    const double here = first + part * (last - first);
    const gp_Pnt2d at = on->Value(here);
    const BRepAdaptor_Surface surface(face);
    BRepLProp_SLProps props(surface, at.X(), at.Y(), 2, 1.0e-6);
    if (!props.IsNormalDefined() || !props.IsCurvatureDefined()) {
        return -1.0;
    }
    if (props.IsUmbilic()) {
        return std::abs(props.MaxCurvature());
    }
    gp_Pnt point;
    gp_Vec along;
    BRepAdaptor_Curve(edge).D1(here, point, along);
    if (along.Magnitude() < 1.0e-9) {
        return -1.0;
    }
    const gp_Dir across = props.Normal().Crossed(gp_Dir(along));
    gp_Dir most;
    gp_Dir least;
    props.CurvatureDirections(most, least);
    const double c = across.Dot(most);
    const double d = across.Dot(least);
    return std::abs(props.MaxCurvature() * c * c + props.MinCurvature() * d * d);
}

/// The two faces at `edge`: `face`, and the other one. Null when there is no other.
TopoDS_Face other_side(const FaceOwners& owners, const TopoDS_Edge& edge, const TopoDS_Face& face) {
    const int at = owners.FindIndex(edge);
    if (at <= 0) {
        return {};
    }
    for (const TopoDS_Shape& one : owners.FindFromIndex(at)) {
        if (!one.IsSame(face)) {
            return TopoDS::Face(one);
        }
    }
    return {};
}

/// One round face of the part, and what it rounds.
struct Round {
    TopoDS_Face face;
    double radius = 0.0;
    /// The faces it runs into along its length, each with a point on the way over.
    std::vector<std::pair<TopoDS_Face, gp_Pnt>> over;
    /// The rounds of one radius that were made together have one group, and so has a bevel's whole band.
    int group = -1;
    /// One face of a bevel: `over` is the face its whole band shares, then the one under this part of it. How far it
    /// reaches on each is `radius` and `other`, known once it is off.
    bool bevel = false;
    double other = 0.0;
};

/// Reads `face` as the way of a rolling ball. Over an edge along that way the face bends as the ball does, the same all
/// along, and the face beyond bends less: so a hole's wall is no round of its rounded rim, though the two run into each
/// other. Where the ball's way ends, at another round, the bend is the way's own and says nothing.
/// No `over` when it is no round. A radius of 0 when it is one of no single radius.
Round read_round(const FaceOwners& owners, const TopoDS_Face& face) {
    Round round;
    round.face = face;
    const BRepAdaptor_Surface form(face);
    if (form.GetType() == GeomAbs_Plane) {
        return round;
    }
    struct Contact {
        TopoDS_Face beyond;
        gp_Pnt at;
        double radius;
    };
    std::vector<Contact> contacts;
    for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
        if (BRep_Tool::Degenerated(edge)) {
            continue;
        }
        const TopoDS_Face beyond = other_side(owners, edge, face);
        if (beyond.IsNull() || !run_smoothly(edge, face, beyond)) {
            continue;
        }
        double least = 1.0e100;
        double most = 0.0;
        double other = 0.0;
        for (const double part : {0.1, 0.5, 0.9}) {
            const double own = bend_across(edge, face, part);
            least = std::min(least, own);
            most = std::max(most, own);
            other = std::max(other, bend_across(edge, beyond, part));
        }
        if (!(least > 1.0e-6) || most - least > kSameRadius * most || other >= 0.5 * least) {
            continue;
        }
        const BRepAdaptor_Curve curve(edge);
        contacts.push_back({beyond, curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter())), 2.0 / (least + most)});
    }
    if (contacts.empty()) {
        return round;
    }
    const auto same = [](double a, double b) { return std::abs(a - b) <= 2.0 * kSameRadius * std::max(a, b); };
    // A cylinder, a torus and a ball say their radius exactly. For the rest it is the one most of its edges name, and a
    // hair off a thousandth of a mm is that thousandth.
    double radius = 0.0;
    if (form.GetType() == GeomAbs_Cylinder) {
        radius = form.Cylinder().Radius();
    } else if (form.GetType() == GeomAbs_Sphere) {
        radius = form.Sphere().Radius();
    } else if (form.GetType() == GeomAbs_Torus) {
        radius = form.Torus().MinorRadius();
    } else {
        long best = 0;
        for (const Contact& one : contacts) {
            const long votes = std::count_if(contacts.begin(), contacts.end(), [&](const Contact& other) { return same(one.radius, other.radius); });
            if (votes > best) {
                best = votes;
                radius = one.radius;
            }
        }
        const double tidy = std::round(radius * 1000.0) / 1000.0;
        radius = same(tidy, radius) ? tidy : radius;
    }
    for (const Contact& one : contacts) {
        if (same(one.radius, radius)) {
            round.over.emplace_back(one.beyond, one.at);
        }
    }
    round.radius = round.over.empty() ? 0.0 : radius;
    return round;
}

/// How long `face` runs along `other`, and the middle of the longest edge between them.
double shared_edge(const FaceOwners& owners, const TopoDS_Face& face, const TopoDS_Face& other, gp_Pnt& middle) {
    double sum = 0.0;
    double longest = 0.0;
    for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
        if (BRep_Tool::Degenerated(edge) || !other_side(owners, edge, face).IsSame(other)) {
            continue;
        }
        const BRepAdaptor_Curve curve(edge);
        const double length = GCPnts_AbscissaPoint::Length(curve);
        sum += length;
        if (length > longest) {
            longest = length;
            middle = curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter()));
        }
    }
    return sum;
}

/// The face under a bevel's `face`: the one it runs along farthest, but for the `shared` one. Null when there is none.
std::pair<TopoDS_Face, gp_Pnt> under_bevel(const FaceOwners& owners, const TopoDS_Face& face, const TopoDS_Face& shared) {
    std::pair<TopoDS_Face, gp_Pnt> under;
    double most = 0.0;
    for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
        const TopoDS_Face next = BRep_Tool::Degenerated(edge) ? TopoDS_Face() : other_side(owners, edge, face);
        if (next.IsNull() || next.IsSame(shared) || run_smoothly(edge, face, next)) {
            continue;
        }
        gp_Pnt at;
        const double along = shared_edge(owners, face, next, at);
        if (along > most) {
            most = along;
            under = {next, at};
        }
    }
    return under;
}

/// A flat strip along `shared` and one more flat face, its two long edges parallel: the same bevel past a sharp corner.
bool goes_on_as_bevel(const FaceOwners& owners, const TopoDS_Face& face, const TopoDS_Face& shared) {
    const auto normal = [](const TopoDS_Face& one) { return BRepAdaptor_Surface(one).Plane().Axis().Direction(); };
    const auto flat = [](const TopoDS_Face& one) { return BRepAdaptor_Surface(one).GetType() == GeomAbs_Plane; };
    gp_Pnt at;
    if (!flat(face) || !flat(shared) || !(shared_edge(owners, face, shared, at) > 0.0)) {
        return false;
    }
    const TopoDS_Face under = under_bevel(owners, face, shared).first;
    if (under.IsNull() || !flat(under)) {
        return false;
    }
    const gp_Vec along = gp_Vec(normal(shared)).Crossed(gp_Vec(normal(face)));
    const gp_Vec below = gp_Vec(normal(under)).Crossed(gp_Vec(normal(face)));
    return along.Magnitude() > 1.0e-3 && below.Magnitude() > 1.0e-3 && along.Crossed(below).Magnitude() <= 1.0e-6 * along.Magnitude() * below.Magnitude()
        && !normal(shared).IsParallel(normal(under), 1.0e-3);
}

/// The band of a bevel `face` is part of: the faces it runs on into without a corner, no round among them, each with a
/// corner to one face they all share and to another of its own. `smooth` is how many; after these come the parts of the
/// same bevel past sharp corners. Empty when it is no such band, or a single flat face.
std::vector<Round> read_bevel(const FaceOwners& owners, const TopoDS_Face& face, size_t& smooth) {
    std::vector<TopoDS_Face> band{face};
    ShapeNumbers taken;
    taken.Add(face);
    ShapeNumbers shared;
    bool curved = false;
    for (size_t i = 0; i < band.size(); ++i) {
        if (band.size() > 200 || !read_round(owners, band[i]).over.empty()) {
            return {};
        }
        curved = curved || BRepAdaptor_Surface(band[i]).GetType() != GeomAbs_Plane;
        ShapeNumbers corners;
        for (TopExp_Explorer exp(band[i], TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
            const TopoDS_Face next = BRep_Tool::Degenerated(edge) ? TopoDS_Face() : other_side(owners, edge, band[i]);
            if (next.IsNull()) {
                continue;
            }
            if (!run_smoothly(edge, band[i], next)) {
                corners.Add(next);
            } else if (!taken.Contains(next)) {
                taken.Add(next);
                band.push_back(next);
            }
        }
        ShapeNumbers both;
        for (int k = 1; k <= corners.Extent(); ++k) {
            if (i == 0 || shared.Contains(corners(k))) {
                both.Add(corners(k));
            }
        }
        shared = both;
    }
    if (!curved || band.size() < 2 || shared.Extent() != 1) {
        return {};
    }
    const TopoDS_Face top = TopoDS::Face(shared(1));
    smooth = band.size();
    for (size_t i = 0; i < band.size() && band.size() <= 200; ++i) {
        for (TopExp_Explorer exp(band[i], TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
            const TopoDS_Face next = BRep_Tool::Degenerated(edge) ? TopoDS_Face() : other_side(owners, edge, band[i]);
            if (!next.IsNull() && !taken.Contains(next) && !next.IsSame(top)
                && (run_smoothly(edge, band[i], next) ? read_round(owners, next).over.empty() : goes_on_as_bevel(owners, next, top))) {
                taken.Add(next);
                band.push_back(next);
            }
        }
    }
    std::vector<Round> out;
    for (const TopoDS_Face& part : band) {
        Round one;
        one.face = part;
        one.bevel = true;
        gp_Pnt at;
        const auto under = under_bevel(owners, part, top);
        if (!(shared_edge(owners, part, top, at) > 0.0) || under.first.IsNull()) {
            return {};
        }
        one.over.emplace_back(top, at);
        one.over.push_back(under);
        out.push_back(one);
    }
    return out;
}

/// Faces by the number they had on the part before.
using Faces = std::map<int, TopoDS_Face>;

/// Which faces of `solid` meet, by the numbers in `now`, one entry an edge. 0 is a face without a number.
std::vector<std::pair<int, int>> who_meets(const TopoDS_Shape& solid, const Faces& now) {
    ShapeNumbers faces;
    std::vector<int> numbers;
    for (const auto& [number, face] : now) {
        if (!face.IsNull() && faces.Add(face) > static_cast<int>(numbers.size())) {
            numbers.push_back(number);
        }
    }
    FaceOwners owners;
    TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, owners);
    std::vector<std::pair<int, int>> out;
    for (int i = 1; i <= owners.Extent(); ++i) {
        std::vector<int> at;
        for (const TopoDS_Shape& face : owners.FindFromIndex(i)) {
            const int index = faces.FindIndex(face);
            at.push_back(index > 0 ? numbers[static_cast<size_t>(index - 1)] : 0);
        }
        std::sort(at.begin(), at.end());
        out.emplace_back(at.empty() ? 0 : at.front(), at.empty() ? 0 : at.back());
    }
    std::sort(out.begin(), out.end());
    return out;
}

/// The edges between two faces of `solid`, where they meet with a corner.
std::vector<TopoDS_Edge> corners_between(const FaceOwners& owners, const TopoDS_Face& a, const TopoDS_Face& b) {
    std::vector<TopoDS_Edge> out;
    for (TopExp_Explorer exp(a, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
        if (BRep_Tool::Degenerated(edge) || !other_side(owners, edge, a).IsSame(b) || run_smoothly(edge, a, b)) {
            continue;
        }
        if (std::none_of(out.begin(), out.end(), [&](const TopoDS_Edge& have) { return have.IsSame(edge); })) {
            out.push_back(edge);
        }
    }
    return out;
}

double distance_to(const gp_Pnt& at, const TopoDS_Shape& shape) {
    BRepExtrema_DistShapeShape reach(BRepBuilderAPI_MakeVertex(at).Vertex(), shape);
    return reach.IsDone() && reach.NbSolution() > 0 ? reach.Value() : 1.0e100;
}

/// The faces of `solid`, found by what they were before `tool` ran. Null where one has gone or fell apart.
template <class Tool>
TopoDS_Face carried(Tool& tool, const TopoDS_Face& face) {
    if (tool.IsDeleted(face)) {
        return {};
    }
    const NCollection_List<TopoDS_Shape>& now = tool.Modified(face);
    if (now.IsEmpty()) {
        return face;
    }
    return now.Extent() == 1 && now.First().ShapeType() == TopAbs_FACE ? TopoDS::Face(now.First()) : TopoDS_Face();
}

gp_Pnt middle_of(const TopoDS_Edge& edge) {
    const BRepAdaptor_Curve curve(edge);
    return curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter()));
}

/// The corners between two faces in their order along `sorted`.
std::vector<TopoDS_Edge> in_order(std::vector<TopoDS_Edge> edges, const gp_Vec& sorted) {
    std::stable_sort(edges.begin(), edges.end(), [&](const TopoDS_Edge& a, const TopoDS_Edge& b) { return gp_Vec(middle_of(b), middle_of(a)).Dot(sorted) < 0.0; });
    return edges;
}

TopoDS_Face at_number(const Faces& now, int number) {
    const auto found = now.find(number);
    return found == now.end() ? TopoDS_Face() : found->second;
}

/// How long `face` runs along `other`.
double along_with(const FaceOwners& owners, const TopoDS_Face& face, const TopoDS_Face& other) {
    double sum = 0.0;
    for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More() && !other.IsNull(); exp.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
        if (!BRep_Tool::Degenerated(edge) && other_side(owners, edge, face).IsSame(other)) {
            sum += GCPnts_AbscissaPoint::Length(BRepAdaptor_Curve(edge));
        }
    }
    return sum;
}

/// Every numbered face is on `solid`, each its own, and every round runs along the two faces it joins. Where rounds meet
/// at a corner the kernel may lay a small face or edge of its own, one way or another as the corner is square or not.
bool all_there(const TopoDS_Shape& solid, const Faces& now, const std::vector<std::vector<RoundMark>>& steps, size_t numbers) {
    ShapeNumbers there;
    TopExp::MapShapes(solid, TopAbs_FACE, there);
    ShapeNumbers own;
    for (const auto& [number, face] : now) {
        if (face.IsNull() || !there.Contains(face) || own.Contains(face)) {
            return false;
        }
        own.Add(face);
    }
    FaceOwners owners;
    TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, owners);
    return now.size() == numbers && std::all_of(steps.begin(), steps.end(), [&](const std::vector<RoundMark>& step) {
        return std::all_of(step.begin(), step.end(), [&](const RoundMark& mark) {
            const TopoDS_Face round = at_number(now, mark.makes);
            return along_with(owners, round, at_number(now, mark.a)) > 0.0 && along_with(owners, round, at_number(now, mark.b)) > 0.0;
        });
    });
}

/// Builds what `builder` was handed, one edge of `made` a mark of `step`, and leaves `now` on the result. Null when it
/// cannot be.
template <class Builder>
TopoDS_Shape finish_step(Builder& builder, const std::vector<RoundMark>& step, const std::vector<TopoDS_Edge>& made, Faces& now) {
    Handle(Message_ProgressIndicator) watch;
    builder.Build(kernel_deadline(watch));
    if (!builder.IsDone() || builder.Shape().IsNull() || !has_solid(builder.Shape())) {
        return {};
    }
    const TopoDS_Shape out = as_solid(builder.Shape());
    if (count_of(out, TopAbs_SOLID) != 1) {
        return {};
    }
    for (auto& [number, face] : now) {
        if (!face.IsNull()) {
            face = carried(builder, face);
        }
    }
    // An edge in a chain can name the next one's round, as well as its own or instead of it: its own is the face along
    // both of its faces, among those it names, else among those no other edge took.
    FaceOwners after;
    TopExp::MapShapesAndAncestors(out, TopAbs_EDGE, TopAbs_FACE, after);
    const auto take = [&](const RoundMark& mark, const auto& faces, const ShapeNumbers& taken) {
        double most = 0.0;
        for (const TopoDS_Shape& one : faces) {
            if (one.ShapeType() != TopAbs_FACE || taken.Contains(one)) {
                continue;
            }
            const TopoDS_Face face = TopoDS::Face(one);
            const double along = std::min(along_with(after, face, at_number(now, mark.a)), along_with(after, face, at_number(now, mark.b)));
            if (along > most) {
                most = along;
                now[mark.makes] = face;
            }
        }
    };
    for (size_t i = 0; i < step.size(); ++i) {
        take(step[i], builder.Generated(made[i]), ShapeNumbers());
    }
    for (const RoundMark& mark : step) {
        if (at_number(now, mark.makes).IsNull()) {
            ShapeNumbers taken;
            for (const auto& [number, face] : now) {
                if (!face.IsNull()) {
                    taken.Add(face);
                }
            }
            ShapeNumbers all;
            TopExp::MapShapes(out, TopAbs_FACE, all);
            take(mark, all, taken);
        }
    }
    return out;
}

/// Rounds or bevels `made`, one edge a mark of `step`, handed over in `order`. Null when they cannot be.
TopoDS_Shape round_in_order(const TopoDS_Shape& current, const std::vector<RoundMark>& step, const std::vector<TopoDS_Edge>& made, const std::vector<size_t>& order, Faces& now) {
    // An edge the first one runs into has come along already.
    if (step.front().other > 0.0) {
        BRepFilletAPI_MakeChamfer builder(current);
        for (const size_t i : order) {
            if (builder.Contour(made[i]) == 0) {
                builder.Add(step[i].radius, step[i].other, made[i], at_number(now, step[i].a));
            }
        }
        return finish_step(builder, step, made, now);
    }
    BRepFilletAPI_MakeFillet builder(current);
    for (const size_t i : order) {
        if (builder.Contour(made[i]) == 0) {
            builder.Add(step[i].radius, made[i]);
        }
    }
    return finish_step(builder, step, made, now);
}

/// Rounds the edges of one step, and leaves `now` on the result. Null where they cannot be rounded.
TopoDS_Shape round_step(const TopoDS_Shape& current, const std::vector<RoundMark>& step, Faces& now) {
    FaceOwners owners;
    TopExp::MapShapesAndAncestors(current, TopAbs_EDGE, TopAbs_FACE, owners);
    std::vector<TopoDS_Edge> made;
    for (const RoundMark& mark : step) {
        const TopoDS_Face a = at_number(now, mark.a);
        const TopoDS_Face b = at_number(now, mark.b);
        if (a.IsNull() || b.IsNull()) {
            return {};
        }
        const std::vector<TopoDS_Edge> between = in_order(corners_between(owners, a, b), mark.sorted);
        if (static_cast<int>(between.size()) != mark.among) {
            return {};
        }
        made.push_back(between[static_cast<size_t>(mark.which)]);
    }
    // Where a chain of edges begins decides whether Open CASCADE can close it. The part's own order is what a fillet made
    // in the app has; then the longest edge first.
    ShapeNumbers numbers;
    TopExp::MapShapes(current, TopAbs_EDGE, numbers);
    std::vector<size_t> order(step.size());
    std::iota(order.begin(), order.end(), size_t{0});
    for (const bool longest : {false, true}) {
        const auto rank = [&](size_t i) { return longest ? -GCPnts_AbscissaPoint::Length(BRepAdaptor_Curve(made[i])) : static_cast<double>(numbers.FindIndex(made[i])); };
        std::stable_sort(order.begin(), order.end(), [&](size_t i, size_t j) { return rank(i) < rank(j); });
        try {
            Faces next = now;
            const TopoDS_Shape out = round_in_order(current, step, made, order, next);
            if (!out.IsNull()) {
                now = next;
                return out;
            }
        } catch (const Standard_Failure&) {
            // The other order may still go.
        }
    }
    return {};
}

/// The rounds that touch `around`, and those that touch these: they come off together.
bool find_rounds(const FaceOwners& owners, const std::vector<TopoDS_Face>& around, std::vector<Round>& rounds) {
    ShapeNumbers taken;
    const auto take = [&](const TopoDS_Face& face) {
        if (taken.Contains(face)) {
            return true;
        }
        const Round round = read_round(owners, face);
        if (round.over.empty()) {
            return true;
        }
        taken.Add(face);
        rounds.push_back(round);
        return true;
    };
    for (const TopoDS_Face& face : around) {
        // A round itself is not something to move beside its own rounds.
        if (!read_round(owners, face).over.empty()) {
            return false;
        }
        for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
            const TopoDS_Face next = other_side(owners, edge, face);
            if (!next.IsNull() && !BRep_Tool::Degenerated(edge) && run_smoothly(edge, face, next) && !take(next)) {
                return false;
            }
        }
    }
    for (size_t i = 0; i < rounds.size(); ++i) {
        const TopoDS_Face face = rounds[i].face;
        for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Face next = other_side(owners, TopoDS::Edge(exp.Current()), face);
            if (!next.IsNull() && !take(next)) {
                return false;
            }
        }
    }
    return !rounds.empty();
}

/// The bevels that run over `rounds`, and every other round under such a bevel, added to them: a band goes on again as a
/// whole, so all of its corners have to be there.
void add_bevels(const FaceOwners& owners, std::vector<Round>& rounds) {
    ShapeNumbers taken;
    for (const Round& round : rounds) {
        taken.Add(round.face);
    }
    const auto take = [&](const Round& one) {
        if (!one.over.empty() && !taken.Contains(one.face)) {
            taken.Add(one.face);
            rounds.push_back(one);
        }
    };
    for (size_t i = 0; i < rounds.size(); ++i) {
        if (rounds[i].bevel) {
            const TopoDS_Face under = rounds[i].over[1].first;
            take(read_round(owners, under));
            continue;
        }
        const TopoDS_Face face = rounds[i].face;
        for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
            const TopoDS_Face next = BRep_Tool::Degenerated(edge) ? TopoDS_Face() : other_side(owners, edge, face);
            if (next.IsNull() || taken.Contains(next)) {
                continue;
            }
            const Round beside = read_round(owners, next);
            if (!beside.over.empty()) {
                take(beside);
            } else if (!run_smoothly(edge, face, next) && BRepAdaptor_Surface(next).GetType() != GeomAbs_Plane) {
                size_t smooth = 0;
                for (const Round& one : read_bevel(owners, next, smooth)) {
                    take(one);
                }
            }
        }
    }
}

/// The bevels that run over one of `faces`, where that has no round beside it: they run over rounds farther along.
std::vector<Round> bevels_over(const FaceOwners& owners, const std::vector<TopoDS_Face>& faces) {
    ShapeNumbers seen;
    for (int i = 1; i <= owners.Extent(); ++i) {
        for (const TopoDS_Shape& one : owners(i)) {
            const TopoDS_Face face = TopoDS::Face(one);
            if (seen.Contains(face)) {
                continue;
            }
            seen.Add(face);
            if (BRepAdaptor_Surface(face).GetType() == GeomAbs_Plane) {
                continue;
            }
            size_t smooth = 0;
            const std::vector<Round> band = read_bevel(owners, face, smooth);
            for (const Round& part : band) {
                seen.Add(part.face);
            }
            if (std::any_of(band.begin(), band.end(), [&](const Round& part) {
                    return std::any_of(faces.begin(), faces.end(), [&](const TopoDS_Face& under) { return under.IsSame(part.over[1].first); });
                })) {
                return band;
            }
        }
    }
    return {};
}

/// The groups of `rounds` in the order they were made: one that rounds another comes after it. Empty when they go in a ring.
std::vector<std::vector<int>> order_of(const FaceOwners& owners, std::vector<Round>& rounds) {
    ShapeNumbers numbers;
    for (const Round& round : rounds) {
        numbers.Add(round.face);
    }
    int groups = 0;
    for (size_t i = 0; i < rounds.size(); ++i) {
        if (rounds[i].group >= 0) {
            continue;
        }
        std::vector<int> open{static_cast<int>(i)};
        rounds[i].group = groups;
        while (!open.empty()) {
            const TopoDS_Face face = rounds[static_cast<size_t>(open.back())].face;
            const double radius = rounds[static_cast<size_t>(open.back())].radius;
            open.pop_back();
            for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
                const TopoDS_Face next = other_side(owners, TopoDS::Edge(exp.Current()), face);
                const int at = next.IsNull() ? 0 : numbers.FindIndex(next);
                if (at > 0 && rounds[static_cast<size_t>(at - 1)].group < 0 && rounds[static_cast<size_t>(at - 1)].bevel == rounds[i].bevel
                    && std::abs(rounds[static_cast<size_t>(at - 1)].radius - radius) <= kSameRadius * radius) {
                    rounds[static_cast<size_t>(at - 1)].group = groups;
                    open.push_back(at - 1);
                }
            }
        }
        groups += 1;
    }
    std::vector<std::set<int>> after(static_cast<size_t>(groups));
    for (const Round& round : rounds) {
        for (const auto& [face, at] : round.over) {
            const int other = numbers.FindIndex(face);
            if (other > 0 && rounds[static_cast<size_t>(other - 1)].group != round.group) {
                after[static_cast<size_t>(round.group)].insert(rounds[static_cast<size_t>(other - 1)].group);
            }
        }
    }
    std::vector<std::vector<int>> steps;
    std::vector<bool> done(static_cast<size_t>(groups), false);
    for (int left = groups; left > 0;) {
        std::vector<int> now;
        for (int group = 0; group < groups; ++group) {
            const std::set<int>& needs = after[static_cast<size_t>(group)];
            if (!done[static_cast<size_t>(group)] && std::all_of(needs.begin(), needs.end(), [&](int need) { return done[static_cast<size_t>(need)]; })) {
                now.push_back(group);
            }
        }
        if (now.empty()) {
            return {};
        }
        for (const int group : now) {
            done[static_cast<size_t>(group)] = true;
        }
        left -= static_cast<int>(now.size());
        // Open CASCADE rounds and bevels with a tool each.
        for (const bool bevel : {false, true}) {
            std::vector<int> alike;
            for (const int group : now) {
                const auto one = std::find_if(rounds.begin(), rounds.end(), [&](const Round& round) { return round.group == group; });
                if (one->bevel == bevel) {
                    alike.push_back(group);
                }
            }
            if (!alike.empty()) {
                steps.push_back(alike);
            }
        }
    }
    return steps;
}

/// Works out the way back on the unchanged part: which edges to round at each step. Null when it does not lead there.
TopoDS_Shape learn_way_back(const TopoDS_Shape& sharp, const std::vector<Round>& rounds, const std::vector<std::vector<int>>& steps, const ShapeNumbers& before, Faces now, RoundsPlan& plan) {
    TopoDS_Shape current = sharp;
    ShapeNumbers round_numbers;
    for (const Round& round : rounds) {
        round_numbers.Add(round.face);
    }
    for (const std::vector<int>& groups : steps) {
        FaceOwners owners;
        TopExp::MapShapesAndAncestors(current, TopAbs_EDGE, TopAbs_FACE, owners);
        std::vector<RoundMark> marks;
        for (const Round& round : rounds) {
            if (std::find(groups.begin(), groups.end(), round.group) == groups.end()) {
                continue;
            }
            // What it rounds, and not the rounds made with it: a corner where three of those meet has no edge of its own.
            std::vector<std::pair<int, gp_Pnt>> over;
            for (const auto& [face, at] : round.over) {
                const int other = round_numbers.FindIndex(face);
                if (other == 0 || rounds[static_cast<size_t>(other - 1)].group != round.group) {
                    over.emplace_back(before.FindIndex(face), at);
                }
            }
            for (size_t i = 0; i < over.size(); ++i) {
                for (size_t j = i + 1; j < over.size(); ++j) {
                    const TopoDS_Face a = at_number(now, over[i].first);
                    const TopoDS_Face b = at_number(now, over[j].first);
                    if (a.IsNull() || b.IsNull()) {
                        return {};
                    }
                    std::vector<TopoDS_Edge> between = a.IsSame(b) ? std::vector<TopoDS_Edge>() : corners_between(owners, a, b);
                    if (between.empty()) {
                        continue;
                    }
                    RoundMark mark;
                    mark.a = over[i].first;
                    mark.b = over[j].first;
                    mark.radius = round.radius;
                    mark.other = round.other;
                    mark.makes = before.FindIndex(round.face);
                    mark.among = static_cast<int>(between.size());
                    for (const TopoDS_Edge& one : between) {
                        const gp_Vec apart(middle_of(between.front()), middle_of(one));
                        mark.sorted = apart.SquareMagnitude() > mark.sorted.SquareMagnitude() ? apart : mark.sorted;
                    }
                    between = in_order(between, mark.sorted);
                    double least = 1.0e100;
                    for (size_t k = 0; k < between.size(); ++k) {
                        const double far = std::max(distance_to(over[i].second, between[k]), distance_to(over[j].second, between[k]));
                        if (far < least) {
                            least = far;
                            mark.which = static_cast<int>(k);
                        }
                    }
                    marks.push_back(mark);
                }
            }
        }
        if (marks.empty()) {
            return {};
        }
        current = round_step(current, marks, now);
        if (current.IsNull()) {
            return {};
        }
        plan.steps.push_back(marks);
    }
    plan.numbers = now.size();
    return all_there(current, now, plan.steps, plan.numbers) ? current : TopoDS_Shape();
}

/// Reads on `sharp` how far each bevel among `rounds` reached: from the corner it took to its two edges. Those over a
/// round that is off as well reach as far as the rest of their band. False when a band has no one answer.
bool measure_bevels(const TopoDS_Shape& sharp, std::vector<Round>& rounds, const ShapeNumbers& before, const Faces& now) {
    FaceOwners owners;
    TopExp::MapShapesAndAncestors(sharp, TopAbs_EDGE, TopAbs_FACE, owners);
    std::map<int, std::pair<double, double>> reach;
    for (const Round& round : rounds) {
        if (!round.bevel) {
            continue;
        }
        const TopoDS_Face a = at_number(now, before.FindIndex(round.over[0].first));
        const TopoDS_Face b = at_number(now, before.FindIndex(round.over[1].first));
        if (a.IsNull()) {
            return false;
        }
        if (b.IsNull()) {
            continue;
        }
        double on_a = 1.0e100;
        double on_b = 1.0e100;
        for (const TopoDS_Edge& corner : corners_between(owners, a, b)) {
            const double far = distance_to(round.over[0].second, corner);
            if (far < on_a) {
                on_a = far;
                on_b = distance_to(round.over[1].second, corner);
            }
        }
        const auto tidy = [](double value) {
            const double near = std::round(value * 1000.0) / 1000.0;
            return std::abs(near - value) <= 1.0e-5 ? near : value;
        };
        const std::pair<double, double> found(tidy(on_a), tidy(on_b));
        const auto [have, first] = reach.emplace(round.group, found);
        if (!(on_a > 1.0e-4) || !(on_b > 1.0e-4) || on_a > 1.0e6
            || (!first && (std::abs(have->second.first - found.first) > 1.0e-4 || std::abs(have->second.second - found.second) > 1.0e-4))) {
            return false;
        }
    }
    for (Round& round : rounds) {
        if (!round.bevel) {
            continue;
        }
        const auto found = reach.find(round.group);
        if (found == reach.end()) {
            return false;
        }
        round.radius = found->second.first;
        round.other = found->second.second;
    }
    return true;
}

/// Both faces lie on one surface, of those a part can be told apart by.
bool same_surface(const TopoDS_Face& a, const TopoDS_Face& b) {
    const BRepAdaptor_Surface p(a);
    const BRepAdaptor_Surface q(b);
    if (p.GetType() != q.GetType()) {
        return false;
    }
    switch (p.GetType()) {
    case GeomAbs_Plane: return p.Plane().Axis().IsParallel(q.Plane().Axis(), 1.0e-6) && p.Plane().Distance(q.Plane().Location()) <= 1.0e-5;
    case GeomAbs_Cylinder:
        return std::abs(p.Cylinder().Radius() - q.Cylinder().Radius()) <= 1.0e-5 && p.Cylinder().Axis().IsParallel(q.Cylinder().Axis(), 1.0e-6)
            && gp_Lin(p.Cylinder().Axis()).Distance(q.Cylinder().Location()) <= 1.0e-5;
    case GeomAbs_Cone:
        return p.Cone().Apex().Distance(q.Cone().Apex()) <= 1.0e-4 && p.Cone().Axis().IsParallel(q.Cone().Axis(), 1.0e-6)
            && std::abs(std::abs(p.Cone().SemiAngle()) - std::abs(q.Cone().SemiAngle())) <= 1.0e-6;
    default: return true;
    }
}

gp_Pnt centre_of(const TopoDS_Face& face) {
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face, props);
    return props.CentreOfMass();
}

/// `faces` of `sharp` on `changed`, the same part with a few faces elsewhere. Empty when they cannot be told.
Faces follow(const TopoDS_Shape& sharp, const Faces& faces, const TopoDS_Shape& changed) {
    ShapeNumbers was;
    ShapeNumbers is;
    TopExp::MapShapes(sharp, TopAbs_FACE, was);
    TopExp::MapShapes(changed, TopAbs_FACE, is);
    if (was.Extent() != is.Extent()) {
        return {};
    }
    const auto numbered = [](const ShapeNumbers& set) {
        Faces out;
        for (int i = 1; i <= set.Extent(); ++i) {
            out[i] = TopoDS::Face(set(i));
        }
        return out;
    };
    const std::vector<std::pair<int, int>> wanted = who_meets(sharp, numbered(was));
    // A turn of faces keeps their order. A slide builds them anew: then each is known by its surface, and the few that
    // moved are what is left over.
    Faces to = numbered(is);
    if (who_meets(changed, to) != wanted) {
        to.clear();
        std::vector<bool> used(static_cast<size_t>(is.Extent()) + 1, false);
        for (const bool moved : {false, true}) {
            for (int i = 1; i <= was.Extent(); ++i) {
                if (to.count(i) != 0) {
                    continue;
                }
                const TopoDS_Face face = TopoDS::Face(was(i));
                const gp_Pnt centre = centre_of(face);
                int best = 0;
                double least = 1.0e100;
                for (int j = 1; j <= is.Extent(); ++j) {
                    const TopoDS_Face other = TopoDS::Face(is(j));
                    if (used[static_cast<size_t>(j)] || (!moved && !same_surface(face, other))) {
                        continue;
                    }
                    const double far = centre.Distance(centre_of(other));
                    if (far < least) {
                        least = far;
                        best = j;
                    }
                }
                if (best > 0) {
                    used[static_cast<size_t>(best)] = true;
                    to[i] = TopoDS::Face(is(best));
                }
            }
        }
        if (who_meets(changed, to) != wanted) {
            return {};
        }
    }
    Faces out;
    for (const auto& [number, face] : faces) {
        out[number] = at_number(to, was.FindIndex(face));
    }
    return out;
}

} // namespace

double area_of(const TopoDS_Shape& shape) {
    GProp_GProps props;
    BRepGProp::SurfaceProperties(shape, props);
    return props.Mass();
}

std::vector<TopoDS_Face> rounds_with(const TopoDS_Shape& solid, const TopoDS_Face& face, bool alone) {
    std::vector<TopoDS_Face> out;
    try {
        FaceOwners owners;
        TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, owners);
        const Round first = read_round(owners, face);
        if (first.over.empty()) {
            return out;
        }
        out.push_back(face);
        for (size_t i = 0; i < out.size(); ++i) {
            for (TopExp_Explorer exp(out[i], TopAbs_EDGE); exp.More(); exp.Next()) {
                const TopoDS_Face next = other_side(owners, TopoDS::Edge(exp.Current()), out[i]);
                if (next.IsNull() || std::any_of(out.begin(), out.end(), [&](const TopoDS_Face& have) { return have.IsSame(next); })) {
                    continue;
                }
                const Round round = read_round(owners, next);
                if (!round.over.empty() && (!alone || std::abs(round.radius - first.radius) <= kSameRadius * first.radius)) {
                    out.push_back(next);
                }
            }
        }
    } catch (const Standard_Failure&) {
        out.clear();
    }
    return out;
}

namespace {

/// Takes the faces of `batches` off `solid`, one batch after another. False when one does not come off clean. `now` is every
/// other face by its number in `before`.
bool strip(const TopoDS_Shape& solid, const ShapeNumbers& before, const std::vector<std::vector<int>>& batches, TopoDS_Shape& sharp, Faces& now) {
    now.clear();
    for (int i = 1; i <= before.Extent(); ++i) {
        now[i] = TopoDS::Face(before(i));
    }
    sharp = solid;
    for (const std::vector<int>& batch : batches) {
        BRepAlgoAPI_Defeaturing tool;
        tool.SetShape(sharp);
        std::vector<TopoDS_Face> off;
        for (const int number : batch) {
            off.push_back(now[number]);
            now.erase(number);
            tool.AddFaceToRemove(off.back());
        }
        tool.Build();
        if (!tool.IsDone() || tool.HasErrors() || tool.Shape().IsNull() || !has_solid(tool.Shape())) {
            return false;
        }
        // It can report success with a face left on, or with a notch filled that nobody named: every face is looked at.
        if (std::any_of(off.begin(), off.end(), [&](const TopoDS_Face& face) { return !tool.IsDeleted(face); })) {
            return false;
        }
        for (auto& [number, face] : now) {
            face = carried(tool, face);
            if (face.IsNull()) {
                return false;
            }
        }
        sharp = as_solid(tool.Shape());
        if (count_of(sharp, TopAbs_SOLID) != 1 || count_of(sharp, TopAbs_FACE) != static_cast<int>(now.size()) || !BRepCheck_Analyzer(sharp, true, true).IsValid() || damaged_solid(sharp)) {
            return false;
        }
    }
    return true;
}

/// Takes `rounds` off `solid`, and finds the way back. False when either cannot be done exactly.
bool take_off(const TopoDS_Shape& solid, const FaceOwners& owners, std::vector<Round>& rounds, WithoutRounds& out) {
    try {
        const std::vector<std::vector<int>> steps = order_of(owners, rounds);
        if (steps.empty()) {
            return false;
        }
        note_build();
        TopExp::MapShapes(solid, TopAbs_FACE, out.before);
        std::vector<int> all;
        std::vector<std::vector<int>> last_first(steps.size());
        for (const Round& round : rounds) {
            all.push_back(out.before.FindIndex(round.face));
            for (size_t i = 0; i < steps.size(); ++i) {
                if (std::find(steps[i].begin(), steps[i].end(), round.group) != steps[i].end()) {
                    last_first[steps.size() - 1 - i].push_back(all.back());
                }
            }
        }
        // Together, a pocket's corners and its beveled rim can take the pocket with them: then the last made comes off first.
        if (!strip(solid, out.before, {all}, out.sharp, out.faces) && (steps.size() < 2 || !strip(solid, out.before, last_first, out.sharp, out.faces))) {
            return false;
        }
        if (!measure_bevels(out.sharp, rounds, out.before, out.faces)) {
            return false;
        }
        const auto plan = std::make_shared<RoundsPlan>();
        out.whole = learn_way_back(out.sharp, rounds, steps, out.before, out.faces, *plan);
        out.plan = plan;
        if (out.whole.IsNull()) {
            return false;
        }
        double rounded = 0.0;
        for (const Round& round : rounds) {
            rounded += area_of(round.face);
        }
        const double area = area_of(solid);
        return count_of(out.whole, TopAbs_FACE) == out.before.Extent() && std::abs(volume_of(out.whole) - volume_of(solid)) <= kSameRound * rounded
            && std::abs(area_of(out.whole) - area) <= 1.0e-5 * area;
    } catch (const Standard_Failure&) {
        return false;
    }
}

} // namespace

bool take_rounds_off(const TopoDS_Shape& solid, const std::vector<TopoDS_Face>& around, WithoutRounds& out) {
    try {
        FaceOwners owners;
        TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, owners);
        std::vector<Round> rounds;
        const bool beside = find_rounds(owners, around, rounds);
        std::vector<Round> with_bevels = beside ? rounds : bevels_over(owners, around);
        add_bevels(owners, with_bevels);
        if (with_bevels.size() > rounds.size() && take_off(solid, owners, with_bevels, out)) {
            return true;
        }
        // Without the rounds the bevel may still stand, its corners run on to the sharp ones.
        out = WithoutRounds();
        return beside && take_off(solid, owners, rounds, out);
    } catch (const Standard_Failure&) {
        return false;
    }
}

bool BevelBand::read(const TopoDS_Shape& solid, const TopoDS_Face& face) {
    try {
        FaceOwners owners;
        TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, owners);
        size_t smooth = 0;
        std::vector<Round> band = read_bevel(owners, face, smooth);
        if (band.empty() || !take_off(solid, owners, band, without_)) {
            return false;
        }
        shared = band.front().over.front().first;
        on_shared = band.front().radius;
        on_other = band.front().other;
        for (size_t i = 0; i < smooth; ++i) {
            band_.insert(without_.before.FindIndex(band[i].face));
        }
        return true;
    } catch (const Standard_Failure&) {
        return false;
    }
}

bool BevelBand::holds(const TopoDS_Face& face) const { return without_.now(face).IsNull(); }

gp_Pnt BevelBand::corner(const gp_Pnt& near) const {
    FaceOwners owners;
    TopExp::MapShapesAndAncestors(without_.sharp, TopAbs_EDGE, TopAbs_FACE, owners);
    double least = 1.0e100;
    gp_Pnt at = near;
    for (const RoundMark& mark : without_.plan->steps.front()) {
        for (const TopoDS_Edge& edge : corners_between(owners, at_number(without_.faces, mark.a), at_number(without_.faces, mark.b))) {
            BRepExtrema_DistShapeShape reach(BRepBuilderAPI_MakeVertex(near).Vertex(), edge);
            if (reach.IsDone() && reach.NbSolution() > 0 && reach.Value() < least) {
                least = reach.Value();
                at = reach.PointOnShape2(1);
            }
        }
    }
    return at;
}

TopoDS_Shape BevelBand::at(double shared_reach, double other_reach) const {
    try {
        std::vector<RoundMark> marks = without_.plan->steps.front();
        for (RoundMark& mark : marks) {
            if (band_.count(mark.makes) != 0) {
                mark.radius = shared_reach;
                mark.other = other_reach;
            }
        }
        Faces now = without_.faces;
        const TopoDS_Shape out = round_step(without_.sharp, marks, now);
        return !out.IsNull() && all_there(out, now, {marks}, without_.plan->numbers) && BRepCheck_Analyzer(out, true, true).IsValid() && !damaged_solid(out) ? out : TopoDS_Shape();
    } catch (const Standard_Failure&) {
        return {};
    }
}

TopoDS_Face WithoutRounds::now(const TopoDS_Face& face) const { return at_number(faces, before.FindIndex(face)); }

TopoDS_Shape round_again(const TopoDS_Shape& changed, const WithoutRounds& how) {
    try {
        Faces now = follow(how.sharp, how.faces, changed);
        if (now.empty()) {
            return {};
        }
        TopoDS_Shape current = changed;
        for (const std::vector<RoundMark>& step : how.plan->steps) {
            current = round_step(current, step, now);
            if (current.IsNull()) {
                return {};
            }
        }
        return all_there(current, now, how.plan->steps, how.plan->numbers) ? current : TopoDS_Shape();
    } catch (const Standard_Failure&) {
        return {};
    }
}

} // namespace lime_occt
