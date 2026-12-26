// --- DE2a (docs/plan-direct-edit.md): an edge moved by hand. ---
// The edge stays parallel to itself. Each flat face beside it turns about the line through its far side that runs along
// the edge, until it holds the edge at its new place. A round rim splits its offset: along the axis the flat face moves,
// and outward the round wall becomes a cone about its other end. Both are drafts, which Open CASCADE builds exactly.
// Tilted (DE2d), one end of the edge stays and the other goes: each flat face beside it turns about its side at the end
// that stays, so it stays flat, and its far side goes with it.
// Beside rounds (DE2c) the rounds come off first, the edge of the sharp part moves, and the same rounds go on again
// (rounds.cpp).
// A place where the solid breaks is refused, or the edge settles at the nearest place that works.

#include "kernel.h"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRep_Tool.hxx>
#include <Draft_Modification.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <Standard_Failure.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Vertex.hxx>
#include <gp_Circ.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <map>
#include <optional>
#include <utility>

namespace lime_occt {

namespace {

/// Two surfaces this close are the same one.
constexpr double kSame = 1.0e-5;
/// The settle search tries places on this grid, so the numbers it stores can be read and typed.
constexpr double kGrid = 0.01;
/// It stops this close to the place where the solid breaks.
constexpr double kNear = 0.05;
/// A place that leaves an edge shorter than this is no good, unless the part already had one: it could not be printed,
/// and the next step would trip on it.
constexpr double kLeastEdge = 0.05;
/// A heavy part keeps the best place found by then, in seconds.
constexpr double kBudget = 1.0;

const char* kNotMovable =
    "Only a straight edge between two flat faces, or a round rim between a flat face and a round wall, can be moved.";
const char* kBandGoesAlong = "This edge belongs to a bevel that runs round the corners in one piece. It moves only in the face beside the bevel, across the edge, and takes the bevel along all the way round.";
const char* kBandTilts = "This edge belongs to a bevel that runs round the corners in one piece, so one end of it cannot stay. Move the whole edge in the face beside the bevel: the bevel goes along all the way round.";
const char* kBesideRound = "A face beside this edge runs into a round that cannot be taken off and put back here. Change the round in its own step first.";
const char* kShareFace = "Two of these edges are on one face. Move them one at a time.";
const char* kNotParallel = "Edges that move together must be straight and parallel. Move these one at a time.";
const char* kNoOffset = "An edge move needs an offset across the edge.";
const char* kTiltOne = "Tilt one edge at a time.";
const char* kTiltRim = "A round rim has no ends. Only a straight edge between two flat faces can be tilted.";
const char* kBreaks = "This edge cannot go there: the part would break or cross itself.";
const char* kNowhere = "This edge has nowhere to go that way: the part would break or cross itself.";

/// The end of an edge that stays while the other is moved.
struct Tilt {
    gp_Pnt stays;
    gp_Pnt goes;
    /// From the end that stays to the other.
    gp_Dir along;
    /// The flat face at the end that goes. That end slides on it, so the face keeps its place.
    std::optional<gp_Pln> slides;

    /// Where the end that goes lands. Only the part of `offset` across the edge is asked for.
    gp_Pnt landed(const gp_Vec& offset) const {
        const gp_Pnt to = goes.Translated(offset);
        if (!slides) {
            return to;
        }
        const gp_Vec normal(slides->Axis().Direction());
        return to.Translated(gp_Vec(along) * (gp_Vec(to, slides->Location()).Dot(normal) / gp_Vec(along).Dot(normal)));
    }
};

/// A flat face beside a moved edge. It turns about the line `reach` into the face, which stays.
struct Side {
    TopoDS_Face face;
    /// A point of the edge, and the edge's direction.
    gp_Pnt at;
    gp_Dir along;
    /// Out of the part, and from the edge into the face.
    gp_Dir out;
    gp_Dir in;
    double reach = 0.0;
    /// Tilted: the face turns about a line through the end that stays, and this is square to that line in the face,
    /// towards the end that goes.
    gp_Dir away;
};

/// A round rim: the flat face it bounds, and the cylinder or cone below or above that.
struct Rim {
    TopoDS_Face flat;
    TopoDS_Face wall;
    gp_Pnt centre;
    /// Out of the part through the flat face, and from the rim along the wall.
    gp_Dir out;
    gp_Dir down;
    double radius = 0.0;
    /// How far the wall goes along `down`, and its radius there.
    double reach = 0.0;
    double far_radius = 0.0;
    /// The wall is the outside of a post, not the inside of a hole.
    bool post = true;
};

/// A flat face turned about a line in it.
struct Turn {
    TopoDS_Face face;
    gp_Pnt at;
    gp_Dir out;
    /// In the face, square to the line: this side comes out for a positive angle.
    gp_Dir pull;
};

struct Move {
    std::optional<Turn> turn;
    std::vector<Side> sides;
    std::optional<Rim> rim;
    std::optional<Tilt> tilt;
    /// The plane square to the edge. For a rim: outward at the edge's middle, and out through the flat face.
    gp_Vec u;
    gp_Vec v;
};

/// The largest value of (point - from) . dir on the outline of `face`.
double farthest(const TopoDS_Face& face, const gp_Pnt& from, const gp_Dir& dir) {
    double best = -1.0e100;
    for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
        if (BRep_Tool::Degenerated(edge)) {
            continue;
        }
        const BRepAdaptor_Curve curve(edge);
        const auto value = [&](double t) { return gp_Vec(from, curve.Value(t)).Dot(gp_Vec(dir)); };
        const double first = curve.FirstParameter();
        const double last = curve.LastParameter();
        if (curve.GetType() == GeomAbs_Line) {
            best = std::max({best, value(first), value(last)});
            continue;
        }
        constexpr int kSamples = 64;
        const double step = (last - first) / kSamples;
        int top = 0;
        for (int i = 1; i <= kSamples; ++i) {
            top = value(first + i * step) > value(first + top * step) ? i : top;
        }
        double low = std::max(first, first + (top - 1) * step);
        double high = std::min(last, first + (top + 1) * step);
        for (int i = 0; i < 60; ++i) {
            const double a = low + (high - low) / 3.0;
            const double b = high - (high - low) / 3.0;
            if (value(a) < value(b)) {
                low = a;
            } else {
                high = b;
            }
        }
        best = std::max(best, value(0.5 * (low + high)));
    }
    return best;
}

/// The flat face `face` beside the straight `edge`. False when the edge is not once on its outline.
bool read_side(const TopoDS_Edge& edge, const TopoDS_Face& face, const gp_Lin& line, Side& side) {
    int uses = 0;
    TopAbs_Orientation turned = TopAbs_FORWARD;
    for (TopExp_Explorer exp(face, TopAbs_EDGE); exp.More(); exp.Next()) {
        if (exp.Current().IsSame(edge)) {
            uses += 1;
            turned = exp.Current().Orientation();
        }
    }
    gp_Dir out;
    if (uses != 1 || !outward_normal(face, out)) {
        return false;
    }
    // Seen from outside, a face lies left of its outline.
    gp_Dir run = line.Direction();
    if (turned == TopAbs_REVERSED) {
        run.Reverse();
    }
    side.face = face;
    side.at = line.Location();
    side.along = line.Direction();
    side.out = out;
    side.in = out.Crossed(run);
    side.reach = farthest(face, side.at, side.in);
    return side.reach > kLeastEdge;
}

/// The radius of a cylinder or a cone about `axis` where it crosses the plane through `at`. Below 0 for any other surface.
double radius_at(const TopoDS_Face& face, const gp_Ax1& axis, const gp_Pnt& at) {
    const BRepAdaptor_Surface form(face);
    if (form.GetType() == GeomAbs_Cylinder) {
        const gp_Cylinder cylinder = form.Cylinder();
        return cylinder.Axis().IsCoaxial(axis, 1.0e-7, kSame) || cylinder.Axis().IsCoaxial(axis.Reversed(), 1.0e-7, kSame) ? cylinder.Radius() : -1.0;
    }
    if (form.GetType() == GeomAbs_Cone) {
        const gp_Cone cone = form.Cone();
        if (!cone.Axis().IsCoaxial(axis, 1.0e-7, kSame) && !cone.Axis().IsCoaxial(axis.Reversed(), 1.0e-7, kSame)) {
            return -1.0;
        }
        const double along = gp_Vec(cone.Location(), at).Dot(gp_Vec(cone.Axis().Direction()));
        return std::abs(cone.RefRadius() + along * std::tan(cone.SemiAngle()));
    }
    return -1.0;
}

bool is_flat(const TopoDS_Face& face) {
    return BRepAdaptor_Surface(face).GetType() == GeomAbs_Plane;
}

bool read_rim(const TopoDS_Face& flat, const TopoDS_Face& wall, const gp_Circ& circle, Rim& rim) {
    gp_Dir out;
    if (!outward_normal(flat, out) || !circle.Axis().Direction().IsParallel(out, 1.0e-7)) {
        return false;
    }
    rim.flat = flat;
    rim.wall = wall;
    rim.centre = circle.Location();
    rim.out = out;
    rim.radius = circle.Radius();
    const double above = farthest(wall, rim.centre, out);
    const double below = farthest(wall, rim.centre, out.Reversed());
    // A wall on both sides of its rim is no wall of this rim alone.
    if (std::min(above, below) > kSame || std::max(above, below) <= kLeastEdge) {
        return false;
    }
    rim.down = above > below ? out : out.Reversed();
    rim.reach = std::max(above, below);
    const gp_Ax1 axis(rim.centre, out);
    if (std::abs(radius_at(wall, axis, rim.centre) - rim.radius) > kSame) {
        return false;
    }
    rim.far_radius = radius_at(wall, axis, rim.centre.Translated(gp_Vec(rim.down) * rim.reach));
    // Which way the wall looks, at any point of it off the axis.
    const BRepAdaptor_Surface form(wall);
    gp_Pnt at;
    gp_Vec du;
    gp_Vec dv;
    form.D1(form.FirstUParameter(), 0.5 * (form.FirstVParameter() + form.LastVParameter()), at, du, dv);
    gp_Vec normal = du.Crossed(dv);
    if (wall.Orientation() == TopAbs_REVERSED) {
        normal.Reverse();
    }
    const gp_Vec from_axis = gp_Vec(rim.centre, at) - gp_Vec(out) * gp_Vec(rim.centre, at).Dot(gp_Vec(out));
    rim.post = normal.Dot(from_axis) > 0.0;
    return rim.far_radius >= 0.0;
}

/// The two world axes square to `along`, when it is one of them: the settled numbers are then the ones a person reads.
bool world_plane(const gp_Dir& along, gp_Vec& u, gp_Vec& v) {
    const gp_Dir axes[3] = {gp_Dir(1, 0, 0), gp_Dir(0, 1, 0), gp_Dir(0, 0, 1)};
    for (int i = 0; i < 3; ++i) {
        if (along.IsParallel(axes[i], 1.0e-9)) {
            u = gp_Vec(axes[(i + 1) % 3]);
            v = gp_Vec(axes[(i + 2) % 3]);
            return true;
        }
    }
    return false;
}

/// What the edges are and what each move will turn. Empty, or why they cannot be moved. A rim whose flat face runs into a
/// round goes outward all the same, and only `whole` asks for the round to come off for its way up and down.
std::string read_move(const TopoDS_Shape& solid, const std::vector<TopoDS_Edge>& edges, bool whole, Move& move) {
    for (const TopoDS_Edge& edge : edges) {
        const std::vector<TopoDS_Face> beside = faces_beside(solid, edge);
        if (beside.size() != 2 || BRep_Tool::Degenerated(edge)) {
            return kNotMovable;
        }
        const BRepAdaptor_Curve curve(edge);
        if (curve.GetType() == GeomAbs_Circle) {
            if (edges.size() > 1) {
                return kNotParallel;
            }
            const int flat = is_flat(beside[0]) ? 0 : 1;
            Rim rim;
            if (!is_flat(beside[flat]) || is_flat(beside[1 - flat]) || !read_rim(beside[flat], beside[1 - flat], curve.Circle(), rim)) {
                return kNotMovable;
            }
            if (runs_into_a_round(solid, rim.wall) || (whole && runs_into_a_round(solid, rim.flat))) {
                return kBesideRound;
            }
            const gp_Pnt middle = curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter()));
            move.u = gp_Vec(rim.centre, middle).Normalized();
            move.v = gp_Vec(rim.out);
            move.rim = rim;
            continue;
        }
        if (curve.GetType() != GeomAbs_Line || !is_flat(beside[0]) || !is_flat(beside[1])) {
            return kNotMovable;
        }
        for (const TopoDS_Face& face : beside) {
            Side side;
            if (!read_side(edge, face, curve.Line(), side)) {
                return kNotMovable;
            }
            for (const Side& have : move.sides) {
                if (have.face.IsSame(face)) {
                    return kShareFace;
                }
                if (!have.along.IsParallel(side.along, 1.0e-7)) {
                    return kNotParallel;
                }
            }
            if (runs_into_a_round(solid, face)) {
                return kBesideRound;
            }
            move.sides.push_back(side);
        }
    }
    if (!move.rim) {
        const Side& first = move.sides.front();
        if (!world_plane(first.along, move.u, move.v)) {
            move.u = gp_Vec(first.in);
            move.v = gp_Vec(first.out);
        }
    }
    return {};
}

/// Below this sine of the angle between them, a face's side at the end that stays runs too nearly along the edge to turn on.
constexpr double kLeastSide = 0.2;

/// Reads which end of the one `edge` stays, the nearest to `stay`, and what each face turns about there. Empty, or why it
/// cannot be tilted.
std::string read_tilt(const TopoDS_Shape& solid, const TopoDS_Edge& edge, const gp_Pnt& stay, Move& move) {
    if (move.rim) {
        return kTiltRim;
    }
    TopoDS_Vertex fixed;
    TopoDS_Vertex other;
    TopExp::Vertices(edge, fixed, other);
    if (fixed.IsNull() || other.IsNull()) {
        return kNotMovable;
    }
    if (BRep_Tool::Pnt(other).Distance(stay) < BRep_Tool::Pnt(fixed).Distance(stay)) {
        std::swap(fixed, other);
    }
    Tilt tilt;
    tilt.stays = BRep_Tool::Pnt(fixed);
    tilt.goes = BRep_Tool::Pnt(other);
    tilt.along = gp_Dir(gp_Vec(tilt.stays, tilt.goes));
    int at_end = 0;
    for (TopExp_Explorer face(solid, TopAbs_FACE); face.More(); face.Next()) {
        const bool beside = std::any_of(move.sides.begin(), move.sides.end(), [&](const Side& side) { return side.face.IsSame(face.Current()); });
        bool touches = false;
        for (TopExp_Explorer corner(face.Current(), TopAbs_VERTEX); corner.More() && !beside && !touches; corner.Next()) {
            touches = corner.Current().IsSame(other);
        }
        if (!touches) {
            continue;
        }
        at_end += 1;
        const BRepAdaptor_Surface form(TopoDS::Face(face.Current()));
        if (form.GetType() == GeomAbs_Plane && std::abs(form.Plane().Axis().Direction().Dot(tilt.along)) > kLeastSide) {
            tilt.slides = form.Plane();
        }
    }
    if (at_end != 1) {
        tilt.slides.reset();
    }
    for (Side& side : move.sides) {
        side.away = tilt.along;
        for (TopExp_Explorer exp(side.face, TopAbs_EDGE); exp.More(); exp.Next()) {
            const TopoDS_Edge next = TopoDS::Edge(exp.Current());
            TopoDS_Vertex a;
            TopoDS_Vertex b;
            TopExp::Vertices(next, a, b);
            if (next.IsSame(edge) || BRep_Tool::Degenerated(next) || (!a.IsSame(fixed) && !b.IsSame(fixed))) {
                continue;
            }
            const BRepAdaptor_Curve curve(next);
            if (curve.GetType() != GeomAbs_Line) {
                continue;
            }
            gp_Dir square = side.out.Crossed(curve.Line().Direction());
            if (square.Dot(tilt.along) < 0.0) {
                square.Reverse();
            }
            if (square.Dot(tilt.along) > kLeastSide) {
                side.away = square;
            }
        }
    }
    move.tilt = tilt;
    return {};
}

double shortest_edge(const TopoDS_Shape& solid) {
    double least = 1.0e100;
    for (TopExp_Explorer exp(solid, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(exp.Current());
        if (!BRep_Tool::Degenerated(edge)) {
            least = std::min(least, GCPnts_AbscissaPoint::Length(BRepAdaptor_Curve(edge)));
        }
    }
    return least;
}

/// Open CASCADE's draft. Its own `Add` leaves an angle of a ten-thousandth or less out without a word: 0.02 mm on a face
/// 200 mm long, and the turn of a cone back into a cylinder.
class Drafts : public BRepOffsetAPI_DraftAngle {
public:
    explicit Drafts(const TopoDS_Shape& solid)
        : BRepOffsetAPI_DraftAngle(solid) {}

    /// `face` turned about its line in `plane`, to `angle` from `pull`. False when that face cannot turn.
    bool turn(const TopoDS_Face& face, const gp_Dir& pull, double angle, const gp_Pln& plane) {
        occ::down_cast<Draft_Modification>(myModification)->Add(face, pull, angle, plane, true);
        return AddDone();
    }
};

/// The faces a move makes.
struct Wanted {
    std::vector<gp_Pln> planes;
    std::vector<gp_Cone> cones;
    std::vector<gp_Cylinder> cylinders;
};

/// Every flat, cylinder and cone of `out` is one `solid` had or one this move makes, and each of those is there.
/// Freeform faces are not compared.
bool only_these_changed(const TopoDS_Shape& solid, const Wanted& wanted, const TopoDS_Shape& out) {
    std::vector<gp_Pln> flats = wanted.planes;
    std::vector<gp_Cylinder> rounds = wanted.cylinders;
    std::vector<gp_Cone> slopes = wanted.cones;
    std::vector<bool> flat_seen(flats.size(), false);
    std::vector<bool> round_seen(rounds.size(), false);
    std::vector<bool> slope_seen(slopes.size(), false);
    const auto among = [](const auto& have, std::vector<bool>& seen, const auto& same) {
        bool any = false;
        for (size_t i = 0; i < have.size(); ++i) {
            if (same(have[i])) {
                any = true;
                if (i < seen.size()) {
                    seen[i] = true;
                }
            }
        }
        return any;
    };
    for (TopExp_Explorer exp(solid, TopAbs_FACE); exp.More(); exp.Next()) {
        const BRepAdaptor_Surface form(TopoDS::Face(exp.Current()));
        if (form.GetType() == GeomAbs_Plane) {
            flats.push_back(form.Plane());
        } else if (form.GetType() == GeomAbs_Cylinder) {
            rounds.push_back(form.Cylinder());
        } else if (form.GetType() == GeomAbs_Cone) {
            slopes.push_back(form.Cone());
        }
    }
    for (TopExp_Explorer exp(out, TopAbs_FACE); exp.More(); exp.Next()) {
        const BRepAdaptor_Surface form(TopoDS::Face(exp.Current()));
        bool known = true;
        if (form.GetType() == GeomAbs_Plane) {
            const gp_Pln plane = form.Plane();
            known = among(flats, flat_seen, [&](const gp_Pln& have) {
                return plane.Axis().IsParallel(have.Axis(), 1.0e-6) && have.Distance(plane.Location()) <= kSame;
            });
        } else if (form.GetType() == GeomAbs_Cylinder) {
            const gp_Cylinder cylinder = form.Cylinder();
            known = among(rounds, round_seen, [&](const gp_Cylinder& have) {
                return std::abs(cylinder.Radius() - have.Radius()) <= kSame && cylinder.Axis().IsParallel(have.Axis(), 1.0e-6)
                    && gp_Lin(have.Axis()).Distance(cylinder.Location()) <= kSame;
            });
        } else if (form.GetType() == GeomAbs_Cone) {
            const gp_Cone cone = form.Cone();
            known = among(slopes, slope_seen, [&](const gp_Cone& have) {
                return cone.Apex().Distance(have.Apex()) <= 10.0 * kSame && cone.Axis().IsParallel(have.Axis(), 1.0e-6)
                    && std::abs(std::abs(cone.SemiAngle()) - std::abs(have.SemiAngle())) <= 1.0e-6;
            });
        }
        if (!known) {
            return false;
        }
    }
    const auto all = [](const std::vector<bool>& seen) { return std::all_of(seen.begin(), seen.end(), [](bool one) { return one; }); };
    return all(flat_seen) && all(round_seen) && all(slope_seen);
}

/// Tries places for one move. A place is good when the result is one closed solid with the faces the part had, sound and
/// not crossing itself, and nothing moved but the faces beside the edge.
class Places {
public:
    Places(const TopoDS_Shape& solid, const Move& move, const WithoutRounds* rounds)
        : solid_(solid)
        , move_(move)
        , rounds_(rounds)
        , faces_(count_of(solid, TopAbs_FACE))
        , least_(std::min(kLeastEdge, 0.999 * shortest_edge(solid))) {}

    /// The part with the edge at `a`, `b` in the move's plane. Null where it cannot go.
    TopoDS_Shape at(double a, double b) const {
        try {
            LIME_CATCH_FAULTS;
            Wanted wanted;
            const gp_Vec offset = move_.u * a + move_.v * b;
            const TopoDS_Shape out = move_.turn ? turned_by(*move_.turn, a, wanted) : move_.rim ? rim_at(*move_.rim, a, b, wanted) : move_.tilt ? tilted_at(*move_.tilt, offset, wanted) : sides_at(offset, wanted);
            if (out.IsNull() || !has_solid(out)) {
                return {};
            }
            const TopoDS_Shape solid = as_solid(out);
            if (count_of(solid, TopAbs_SOLID) != 1 || count_of(solid, TopAbs_FACE) != faces_ || !BRepCheck_Analyzer(solid, true, true).IsValid()
                || !(volume_of(solid) > 1.0e-6) || shortest_edge(solid) < least_ || !only_these_changed(solid_, wanted, solid)
                || damaged_solid(solid)) {
                return {};
            }
            return rounds_ == nullptr ? solid : rounded(solid);
        } catch (const Standard_Failure&) {
            return {};
        }
    }

private:
    /// The moved sharp part with its rounds on again. Where two rounds meet at a corner that is not square, the kernel
    /// lays an edge of a few hundredths, as any fillet there does: the least length is asked of the sharp part alone.
    TopoDS_Shape rounded(const TopoDS_Shape& sharp) const {
        const TopoDS_Shape out = round_again(sharp, *rounds_);
        return !out.IsNull() && BRepCheck_Analyzer(out, true, true).IsValid() && volume_of(out) > 1.0e-6 && !damaged_solid(out) ? out : TopoDS_Shape();
    }

    TopoDS_Shape turned_by(const Turn& turn, double degrees, Wanted& wanted) const {
        const double angle = degrees * M_PI / 180.0;
        wanted.planes.emplace_back(turn.at, gp_Dir(gp_Vec(turn.out) * std::cos(angle) - gp_Vec(turn.pull) * std::sin(angle)));
        Drafts draft(solid_);
        // A positive draft takes material off the side it is pulled to.
        if (!draft.turn(turn.face, turn.pull, -angle, gp_Pln(turn.at, turn.pull))) {
            return {};
        }
        draft.Build();
        return draft.IsDone() ? draft.Shape() : TopoDS_Shape();
    }

    TopoDS_Shape sides_at(const gp_Vec& offset, Wanted& wanted) const {
        Drafts draft(solid_);
        for (const Side& side : move_.sides) {
            const double rise = offset.Dot(gp_Vec(side.out));
            const double run = side.reach - offset.Dot(gp_Vec(side.in));
            if (run < kLeastEdge) {
                return {};
            }
            if (std::abs(rise) <= 1.0e-9) {
                continue;
            }
            const gp_Pnt hinge = side.at.Translated(gp_Vec(side.in) * side.reach);
            const gp_Dir pull = side.in.Reversed();
            wanted.planes.emplace_back(hinge, gp_Dir(gp_Vec(side.out) * run - gp_Vec(pull) * rise));
            // A positive draft takes material off the side it is pulled to.
            if (!draft.turn(side.face, pull, -std::atan2(rise, run), gp_Pln(hinge, pull))) {
                return {};
            }
        }
        draft.Build();
        return draft.IsDone() ? draft.Shape() : TopoDS_Shape();
    }

    TopoDS_Shape tilted_at(const Tilt& tilt, const gp_Vec& offset, Wanted& wanted) const {
        Drafts draft(solid_);
        const gp_Vec to(tilt.stays, tilt.landed(offset));
        for (const Side& side : move_.sides) {
            const double rise = to.Dot(gp_Vec(side.out));
            const double run = to.Dot(gp_Vec(side.away));
            if (run < kLeastEdge) {
                return {};
            }
            if (std::abs(rise) <= 1.0e-9) {
                continue;
            }
            wanted.planes.emplace_back(tilt.stays, gp_Dir(gp_Vec(side.out) * run - gp_Vec(side.away) * rise));
            if (!draft.turn(side.face, side.away, -std::atan2(rise, run), gp_Pln(tilt.stays, side.away))) {
                return {};
            }
        }
        draft.Build();
        return draft.IsDone() ? draft.Shape() : TopoDS_Shape();
    }

    TopoDS_Shape rim_at(const Rim& rim, double outward, double up, Wanted& wanted) const {
        const double radius = rim.radius + outward;
        const double run = rim.reach + up * (rim.down.IsOpposite(rim.out, 1.0e-6) ? 1.0 : -1.0);
        if (radius < kLeastEdge || run < kLeastEdge) {
            return {};
        }
        TopoDS_Shape out = solid_;
        TopoDS_Face flat = rim.flat;
        const double slope = (radius - rim.far_radius) / run;
        const double was = (rim.radius - rim.far_radius) / rim.reach;
        if (std::abs(slope - was) > 1.0e-9) {
            const gp_Pnt foot = rim.centre.Translated(gp_Vec(rim.down) * rim.reach);
            const gp_Dir pull = rim.down.Reversed();
            Drafts draft(solid_);
            // Absolute: the angle between the wall and the pull. Positive takes material off the pulled side.
            if (!draft.turn(rim.wall, pull, std::atan(slope) * (rim.post ? -1.0 : 1.0), gp_Pln(foot, pull))) {
                return {};
            }
            draft.Build();
            if (!draft.IsDone()) {
                return {};
            }
            out = as_solid(draft.Shape());
            for (const TopoDS_Shape& made : draft.Modified(rim.flat)) {
                flat = TopoDS::Face(made);
            }
            if (std::abs(slope) > 1.0e-9) {
                wanted.cones.emplace_back(gp_Ax3(foot, pull), std::atan(slope), rim.far_radius);
            } else {
                wanted.cylinders.emplace_back(gp_Ax3(foot, pull), rim.far_radius);
            }
        }
        if (std::abs(up) > 1.0e-9) {
            double volume = 0.0;
            bool slid = false;
            std::string error;
            FaceOffset row;
            row.face = flat;
            row.distance = up;
            out = build_move_faces(out, volume_of(out), {row}, volume, error, slid);
            if (!error.empty()) {
                return {};
            }
            wanted.planes.emplace_back(rim.centre.Translated(gp_Vec(rim.out) * up), rim.out);
        }
        return out;
    }

    const TopoDS_Shape& solid_;
    const Move& move_;
    const WithoutRounds* rounds_;
    int faces_;
    double least_;
};

/// `edge` of the part on the part without its rounds: the corner between the same two faces, on the same line or circle.
TopoDS_Edge sharp_edge(const TopoDS_Shape& solid, const TopoDS_Edge& edge, const WithoutRounds& rounds) {
    const std::vector<TopoDS_Face> beside = faces_beside(solid, edge);
    if (beside.size() != 2) {
        return {};
    }
    const TopoDS_Face a = rounds.now(beside[0]);
    const TopoDS_Face b = rounds.now(beside[1]);
    if (a.IsNull() || b.IsNull()) {
        return {};
    }
    const BRepAdaptor_Curve was(edge);
    const gp_Pnt middle = was.Value(0.5 * (was.FirstParameter() + was.LastParameter()));
    for (TopExp_Explorer exp(a, TopAbs_EDGE); exp.More(); exp.Next()) {
        const TopoDS_Edge one = TopoDS::Edge(exp.Current());
        const BRepAdaptor_Curve is(one);
        bool same = false;
        if (was.GetType() == GeomAbs_Line && is.GetType() == GeomAbs_Line) {
            // The old middle lies between the ends of the edge, which only grew.
            const gp_Vec to_first(middle, is.Value(is.FirstParameter()));
            const gp_Vec to_last(middle, is.Value(is.LastParameter()));
            same = is.Line().Distance(middle) <= kSame && to_first.Dot(to_last) < 0.0;
        } else if (was.GetType() == GeomAbs_Circle && is.GetType() == GeomAbs_Circle) {
            same = is.Circle().Location().Distance(was.Circle().Location()) <= kSame && std::abs(is.Circle().Radius() - was.Circle().Radius()) <= kSame;
        }
        if (!same) {
            continue;
        }
        for (const TopoDS_Face& face : faces_beside(rounds.sharp, one)) {
            if (face.IsSame(b)) {
                return one;
            }
        }
    }
    return {};
}

/// Moves an edge of a bevel that runs round a corner as one band, which can only change all the way round: along the face
/// it lies on, the band reaches farther there or less far. Null with no error when the edge is on no such band. `nearest`
/// with a shape says that part of the offset led off that face.
TopoDS_Shape move_band_edge(
    const TopoDS_Shape& solid, const TopoDS_Edge& edge, const gp_Vec& offset, bool tilts, bool may_settle, gp_Vec& placed, bool& nearest, std::string& error) {
    const std::vector<TopoDS_Face> beside = faces_beside(solid, edge);
    if (beside.size() != 2) {
        return {};
    }
    for (int i = 0; i < 2; ++i) {
        BevelBand band;
        if (!band.read(solid, beside[i]) || band.holds(beside[1 - i])) {
            continue;
        }
        if (tilts) {
            error = kBandTilts;
            return {};
        }
        const BRepAdaptor_Curve curve(edge);
        gp_Pnt middle;
        gp_Vec along;
        curve.D1(0.5 * (curve.FirstParameter() + curve.LastParameter()), middle, along);
        along.Normalize();
        gp_Vec away(band.corner(middle), middle);
        away -= along * away.Dot(along);
        const gp_Vec across = offset - along * offset.Dot(along);
        if (away.Magnitude() < 1.0e-6 || !std::isfinite(across.Magnitude()) || across.Magnitude() <= 1.0e-6) {
            error = kNoOffset;
            return {};
        }
        away.Normalize();
        const double by = across.Dot(away);
        const bool on_face = (across - away * by).Magnitude() <= 1.0e-6;
        const bool shared = band.shared.IsSame(beside[1 - i]);
        const auto at = [&](double more) {
            const double on_shared = band.on_shared + (shared ? more : 0.0);
            const double on_other = band.on_other + (shared ? 0.0 : more);
            return on_shared < kLeastEdge || on_other < kLeastEdge ? TopoDS_Shape() : band.at(on_shared, on_other);
        };
        Settled found{std::abs(by) <= 1.0e-6 ? TopoDS_Shape() : at(by), by, 0.0};
        const bool there = !found.shape.IsNull() && on_face;
        if (found.shape.IsNull() && std::abs(by) > 1.0e-6) {
            found = settle_along(at, by);
        }
        if (found.shape.IsNull()) {
            error = kBandGoesAlong;
            return {};
        }
        placed = away * found.a;
        // On a place it did settle at: that is as far as asked along the face, and what was asked across it does not count.
        nearest = !on_face;
        if (!there && !may_settle) {
            nearest = true;
            error = on_face ? kBreaks : kBandGoesAlong;
            return {};
        }
        return found.shape;
    }
    return {};
}

/// The ends a person sees are the ones that stay and go, though the sharp part's edge runs on to its corners.
void seen_ends(const TopoDS_Edge& edge, Tilt& tilt) {
    TopoDS_Vertex a;
    TopoDS_Vertex b;
    TopExp::Vertices(edge, a, b);
    gp_Pnt stays = BRep_Tool::Pnt(a);
    gp_Pnt goes = BRep_Tool::Pnt(b);
    if (goes.Distance(tilt.stays) < stays.Distance(tilt.stays)) {
        std::swap(stays, goes);
    }
    if (goes.Distance(tilt.goes) > kSame) {
        // It ends at a round, which has no place of its own to slide on.
        tilt.slides.reset();
    }
    tilt.stays = stays;
    tilt.goes = goes;
}

} // namespace

Settled settle_near(const std::function<TopoDS_Shape(double, double)>& at, double a, double b) {
    const auto begun = std::chrono::steady_clock::now();
    const auto spent = [&] { return std::chrono::duration<double>(std::chrono::steady_clock::now() - begun).count() > kBudget; };
    std::map<std::pair<long long, long long>, TopoDS_Shape> tried;
    const auto try_at = [&](double x, double y, Settled& to) {
        const std::pair<long long, long long> spot(std::llround(x / kGrid), std::llround(y / kGrid));
        if (spot.first == 0 && spot.second == 0) {
            return false;
        }
        auto found = tried.find(spot);
        if (found == tried.end()) {
            found = tried.emplace(spot, at(static_cast<double>(spot.first) * kGrid, static_cast<double>(spot.second) * kGrid)).first;
        }
        if (found->second.IsNull()) {
            return false;
        }
        to = {found->second, static_cast<double>(spot.first) * kGrid, static_cast<double>(spot.second) * kGrid};
        return true;
    };
    const double whole = std::hypot(a, b);
    Settled best;
    double low = 0.0;
    double high = 1.0;
    while ((high - low) * whole > kNear && !spent()) {
        const double middle = 0.5 * (low + high);
        (try_at(a * middle, b * middle, best) ? low : high) = middle;
    }
    if (best.shape.IsNull()) {
        // Straight there is closed from the start, as along a wall: the walk below starts where the edge is.
        best = {TopoDS_Shape(), 0.0, 0.0};
    }
    constexpr double kTurn = 0.39269908169872414;
    const auto far = [&](const Settled& place) { return std::hypot(a - place.a, b - place.b); };
    const auto walk = [&] {
        for (double step = 0.5 * far(best); step >= 0.5 * kNear && !spent();) {
            const double left = far(best);
            const double towards = std::atan2(b - best.b, a - best.a);
            bool moved = false;
            for (const int turn : {0, 1, -1, 2, -2, 3, -3, 4, -4}) {
                Settled next;
                if (!spent() && try_at(best.a + step * std::cos(towards + turn * kTurn), best.b + step * std::sin(towards + turn * kTurn), next)
                    && far(next) < left - 1.0e-9) {
                    best = next;
                    moved = true;
                    break;
                }
            }
            step *= moved ? 1.0 : 0.5;
        }
    };
    walk();
    // The places that work need not be one round patch, and the walk can end in a dent of it. So look around the release,
    // nearer than the best place so far, and walk on from the first that works.
    for (const double part : {0.3, 0.6, 0.85}) {
        const double radius = part * far(best);
        for (int turn = 0; turn < 12 && radius > kNear && !spent(); ++turn) {
            Settled next;
            const double angle = turn * 0.5235987755982988;
            if (try_at(a + radius * std::cos(angle), b + radius * std::sin(angle), next)) {
                best = next;
                walk();
                break;
            }
        }
    }
    return best;
}

Settled settle_along(const std::function<TopoDS_Shape(double)>& at, double a) {
    const auto begun = std::chrono::steady_clock::now();
    Settled best;
    double low = 0.0;
    double high = 1.0;
    while ((high - low) * std::abs(a) > 0.5 * kNear && std::chrono::duration<double>(std::chrono::steady_clock::now() - begun).count() < kBudget) {
        const double middle = 0.5 * (low + high);
        const double spot = std::round(a * middle / kGrid) * kGrid;
        const TopoDS_Shape found = spot == 0.0 ? TopoDS_Shape() : at(spot);
        if (found.IsNull()) {
            high = middle;
        } else {
            low = middle;
            best = {found, spot, 0.0};
        }
    }
    return best;
}

TopoDS_Shape move_flats_by_turns(const TopoDS_Shape& solid, const std::vector<FaceOffset>& rows) {
    try {
        TopoDS_Shape current = solid;
        // A turn keeps the faces in their order, so each is followed by its place.
        std::vector<int> places;
        ShapeNumbers there;
        TopExp::MapShapes(current, TopAbs_FACE, there);
        for (const FaceOffset& row : rows) {
            places.push_back(there.FindIndex(row.face));
        }
        Wanted wanted;
        for (size_t i = 0; i < rows.size(); ++i) {
            gp_Dir out;
            if (places[i] == 0) {
                return {};
            }
            const TopoDS_Face face = TopoDS::Face(there(places[i]));
            if (!is_flat(face) || !outward_normal(face, out)) {
                return {};
            }
            const gp_Pln plane = BRepAdaptor_Surface(face).Plane();
            const gp_Pnt middle = plane.Location();
            const gp_Dir across = plane.XAxis().Direction();
            const double high = farthest(face, middle, across);
            const double low = -farthest(face, middle, across.Reversed());
            const double span = high - low;
            const double by = rows[i].distance;
            if (!(span > kLeastEdge)) {
                return {};
            }
            wanted.planes.emplace_back(middle.Translated(gp_Vec(out) * by), out);
            // The side at `high` goes first, about the one at `low`; then that one follows, about the first at its new place.
            const gp_Pnt first = middle.Translated(gp_Vec(across) * low);
            const gp_Pnt second = middle.Translated(gp_Vec(across) * high + gp_Vec(out) * by);
            for (const bool back : {false, true}) {
                Drafts draft(current);
                const gp_Dir pull = back ? across.Reversed() : across;
                // The second turn ends with the face along `pull` again.
                if (!draft.turn(TopoDS::Face(there(places[i])), pull, back ? 0.0 : -std::atan2(by, span), gp_Pln(back ? second : first, pull))) {
                    return {};
                }
                draft.Build();
                if (!draft.IsDone()) {
                    return {};
                }
                current = as_solid(draft.Shape());
                const int before = there.Extent();
                there.Clear();
                TopExp::MapShapes(current, TopAbs_FACE, there);
                if (there.Extent() != before) {
                    return {};
                }
            }
        }
        const bool sound = count_of(current, TopAbs_SOLID) == 1 && count_of(current, TopAbs_FACE) == count_of(solid, TopAbs_FACE)
            && BRepCheck_Analyzer(current, true, true).IsValid() && volume_of(current) > 1.0e-6 && only_these_changed(solid, wanted, current) && !damaged_solid(current);
        return sound ? current : TopoDS_Shape();
    } catch (const Standard_Failure&) {
        return {};
    }
}

TopoDS_Shape build_move_edges(
    const TopoDS_Shape& current,
    const std::vector<TopoDS_Edge>& edges,
    const gp_Vec& offset,
    const gp_Pnt* stay,
    bool may_settle,
    gp_Vec& placed,
    bool& nearest,
    double& volume,
    std::string& error) {
    nearest = false;
    placed = gp_Vec(0.0, 0.0, 0.0);
    if (edges.empty()) {
        error = "Pick an edge to move.";
        return {};
    }
    if (count_of(current, TopAbs_SOLID) != 1) {
        error = "An edge move works on a part of one body.";
        return {};
    }
    TopoDS_Shape solid = as_solid(current);
    Move move;
    if (stay != nullptr && edges.size() != 1) {
        error = kTiltOne;
        return {};
    }
    error = read_move(solid, edges, true, move);
    WithoutRounds rounds;
    bool beside_rounds = error == kBesideRound;
    std::vector<TopoDS_Edge> moved = edges;
    if (!error.empty() && edges.size() == 1) {
        std::string why;
        const TopoDS_Shape out = move_band_edge(solid, edges.front(), offset, stay != nullptr, may_settle, placed, nearest, why);
        if (!out.IsNull() || !why.empty()) {
            error = why;
            volume = out.IsNull() ? 0.0 : volume_of(out);
            return out;
        }
    }
    if (beside_rounds) {
        std::vector<TopoDS_Face> around;
        for (const TopoDS_Edge& edge : edges) {
            for (const TopoDS_Face& face : faces_beside(solid, edge)) {
                around.push_back(face);
            }
        }
        beside_rounds = take_rounds_off(solid, around, rounds);
        for (TopoDS_Edge& edge : moved) {
            edge = beside_rounds ? sharp_edge(solid, edge, rounds) : edge;
            beside_rounds = beside_rounds && !edge.IsNull();
        }
        if (beside_rounds) {
            solid = rounds.sharp;
        } else {
            moved = edges;
        }
        move = Move();
        error = read_move(solid, moved, false, move);
    }
    if (error.empty() && stay != nullptr) {
        error = read_tilt(solid, moved.front(), *stay, move);
        if (error.empty() && beside_rounds) {
            seen_ends(edges.front(), *move.tilt);
        }
    }
    if (!error.empty()) {
        return {};
    }
    const double a = offset.Dot(move.u);
    const double b = offset.Dot(move.v);
    if (!std::isfinite(a) || !std::isfinite(b) || std::hypot(a, b) <= 1.0e-6) {
        error = kNoOffset;
        return {};
    }
    note_build();
    const Places places(solid, move, beside_rounds ? &rounds : nullptr);
    Settled found{places.at(a, b), a, b};
    const bool there = !found.shape.IsNull();
    if (!there) {
        found = settle_near([&](double x, double y) { return places.at(x, y); }, a, b);
    }
    if (found.shape.IsNull()) {
        error = kNowhere;
        return {};
    }
    placed = move.u * found.a + move.v * found.b;
    if (!there && !may_settle) {
        nearest = true;
        error = kBreaks;
        return {};
    }
    volume = volume_of(found.shape);
    return found.shape;
}

TopoDS_Shape build_turn_face(
    const TopoDS_Shape& current,
    const TopoDS_Face& picked,
    const gp_Pnt& point,
    const gp_Dir& axis,
    double degrees,
    bool may_settle,
    double& placed,
    bool& nearest,
    double& volume,
    std::string& error) {
    nearest = false;
    placed = 0.0;
    if (count_of(current, TopAbs_SOLID) != 1) {
        error = "Turning a face works on a part of one body.";
        return {};
    }
    gp_Dir out;
    if (!is_flat(picked) || !outward_normal(picked, out)) {
        error = "Only a flat face can be turned.";
        return {};
    }
    const gp_Vec in_face = gp_Vec(axis) - gp_Vec(out) * gp_Vec(axis).Dot(gp_Vec(out));
    const gp_Pln plane = BRepAdaptor_Surface(picked).Plane();
    if (in_face.Magnitude() < 0.999 || plane.Distance(point) > 1.0e-2) {
        error = "The line a face turns about has to lie in the face.";
        return {};
    }
    if (!std::isfinite(degrees) || std::abs(degrees) < 1.0e-4 || std::abs(degrees) > 85.0) {
        error = "A face turns by an angle up to 85 degrees, and not 0.";
        return {};
    }
    TopoDS_Shape solid = as_solid(current);
    Turn turn;
    turn.face = picked;
    turn.out = out;
    turn.pull = out.Crossed(gp_Dir(in_face));
    turn.at = point.Translated(gp_Vec(out) * gp_Vec(point, plane.Location()).Dot(gp_Vec(out)));
    WithoutRounds rounds;
    const bool beside_rounds = runs_into_a_round(solid, picked);
    if (beside_rounds) {
        if (!take_rounds_off(solid, {picked}, rounds) || rounds.now(picked).IsNull() || runs_into_a_round(rounds.sharp, rounds.now(picked))) {
            error = "This face runs into a round that cannot be taken off and put back here. Change the round in its own step first.";
            return {};
        }
        turn.face = rounds.now(picked);
        solid = rounds.sharp;
    }
    note_build();
    Move move;
    move.turn = turn;
    const Places places(solid, move, beside_rounds ? &rounds : nullptr);
    Settled found{places.at(degrees, 0.0), degrees, 0.0};
    const bool there = !found.shape.IsNull();
    if (!there) {
        found = settle_along([&](double angle) { return places.at(angle, 0.0); }, degrees);
    }
    if (found.shape.IsNull()) {
        error = "This face cannot turn that way: the part would break or cross itself.";
        return {};
    }
    placed = found.a;
    if (!there && !may_settle) {
        nearest = true;
        error = "This face cannot turn that far: the part would break or cross itself.";
        return {};
    }
    volume = volume_of(found.shape);
    return found.shape;
}

} // namespace lime_occt
