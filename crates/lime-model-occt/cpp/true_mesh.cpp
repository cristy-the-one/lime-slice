// Holds the mesh of a curved face to its surface. This file is Lime Slice (MIT).
// Open CASCADE cuts a face's edges to within the chord and joins the points it has. Whether the triangles between them
// stay near the surface it checks on free-form surfaces only. On a cylinder, a cone, a sphere and a torus it takes that
// for granted, and it is not so where a face has windows: a bore through eight rings on a spine is one cylinder with
// seven, and its mesh had triangles that reached across a ring from one side of the bore to the other, 1 mm inside it.
// On a face that closes on itself it can go wrong altogether, free-form or not: the two sides of the seam are one line in
// space, a triangle from one to the other is flat, and flat triangles are never looked at again. Two thirds of the skin
// of a long loft with a point at one end lay on its seam, and all of one with a point at both ends.
// Such meshes close, so no other check sees them: the hole prints too small, and the loft with its skin missing.

#include "kernel.h"

#include <BRepAdaptor_Surface.hxx>
#include <BRep_Tool.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <Poly_Triangulation.hxx>
#include <Standard_Failure.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <functional>
#include <queue>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace lime_occt {
namespace {

/// How far a point beside a surface is from it. Exact for the round shapes. On any other surface it is the distance
/// along the normal at the parameters given, which leaves out how unevenly the parameters run.
class Beside {
public:
    explicit Beside(const TopoDS_Face& bare) : surface_(bare, false), type_(surface_.GetType()) {}

    GeomAbs_SurfaceType type() const { return type_; }
    gp_Pnt on(const gp_XY& uv) const { return surface_.Value(uv.X(), uv.Y()); }

    double away(const gp_XYZ& at, const gp_XY& uv) const {
        switch (type_) {
            case GeomAbs_Cylinder: {
                const gp_Cylinder round = surface_.Cylinder();
                double height = 0.0;
                return std::abs(off_axis(round.Position(), at, height) - round.Radius());
            }
            case GeomAbs_Cone: {
                const gp_Cone round = surface_.Cone();
                double height = 0.0;
                const double off = off_axis(round.Position(), at, height);
                return std::abs(off - std::abs(round.RefRadius() + height * std::tan(round.SemiAngle()))) * std::cos(round.SemiAngle());
            }
            case GeomAbs_Sphere: {
                const gp_Sphere round = surface_.Sphere();
                return std::abs((at - round.Location().XYZ()).Modulus() - round.Radius());
            }
            case GeomAbs_Torus: {
                const gp_Torus round = surface_.Torus();
                double height = 0.0;
                const double off = off_axis(round.Position(), at, height);
                return std::abs(std::hypot(off - round.MajorRadius(), height) - round.MinorRadius());
            }
            default: {
                gp_Pnt place;
                gp_Vec along;
                gp_Vec across;
                surface_.D1(uv.X(), uv.Y(), place, along, across);
                const gp_Vec normal = along.Crossed(across);
                const double size = normal.Magnitude();
                return size < 1e-12 ? 0.0 : std::abs(gp_Vec(place, gp_Pnt(at)).Dot(normal)) / size;
            }
        }
    }

private:
    static double off_axis(const gp_Ax3& frame, const gp_XYZ& at, double& height) {
        const gp_XYZ from = at - frame.Location().XYZ();
        height = from.Dot(frame.Direction().XYZ());
        return (from - height * frame.Direction().XYZ()).Modulus();
    }

    BRepAdaptor_Surface surface_;
    GeomAbs_SurfaceType type_;
};

std::uint64_t key_of(int a, int b) {
    if (b < a) std::swap(a, b);
    return (static_cast<std::uint64_t>(static_cast<std::uint32_t>(a)) << 32) | static_cast<std::uint32_t>(b);
}

/// A face's own lines, as pairs of its mesh's points: its outline, and any edge with the face on both sides.
struct Lines {
    std::vector<int> outline;
    std::vector<int> inside;
    std::unordered_set<std::uint64_t> all;
};

/// One face's triangles, changed only inside the face: its outline, which the faces beside it share, keeps every point.
class Triangles {
public:
    Triangles(const Beside& beside, const Handle(Poly_Triangulation)& mesh, double limit)
        : beside_(beside), mesh_(mesh), limit_(limit) {
        points_.reserve(static_cast<size_t>(mesh->NbNodes()));
        uvs_.reserve(static_cast<size_t>(mesh->NbNodes()));
        offs_.reserve(static_cast<size_t>(mesh->NbNodes()));
        for (int n = 1; n <= mesh->NbNodes(); ++n) {
            points_.push_back(mesh->Node(n).XYZ());
            uvs_.push_back(mesh->UVNode(n).XY());
            offs_.push_back(beside.away(points_.back(), uvs_.back()));
        }
        corners_.reserve(static_cast<size_t>(mesh->NbTriangles()));
        for (int t = 1; t <= mesh->NbTriangles(); ++t) {
            int a = 0, b = 0, c = 0;
            mesh->Triangle(t).Get(a, b, c);
            corners_.push_back({a - 1, b - 1, c - 1});
        }
    }

    /// The points of an edge that is one point in space (the tip of a cone or of a pointed loft, a pole): along it the
    /// parameter is free, so a side that ends there is looked at along its other end's.
    void tip(const Handle(Poly_PolygonOnTriangulation)& line) {
        const gp_XY across = uvs_[static_cast<size_t>(line->Node(line->NbNodes()) - 1)] - uvs_[static_cast<size_t>(line->Node(1) - 1)];
        for (int n = 1; n <= line->NbNodes(); ++n) tips_[line->Node(n) - 1] = std::abs(across.X()) > std::abs(across.Y());
    }

    /// The farthest a side between two triangles strays, and whether any goes half round the surface or more.
    double worst(bool* round = nullptr) const {
        double most = 0.0;
        for (const auto& row : uses()) {
            if (row.second != 2) continue;
            const Side side = side_of(static_cast<int>(row.first >> 32), static_cast<int>(row.first & 0xffffffffu));
            most = std::max(most, side.away);
            if (round != nullptr && side.round) *round = true;
        }
        return most;
    }

    /// How often each side is used: once on the face's outline, twice inside it.
    std::unordered_map<std::uint64_t, int> uses() const {
        std::unordered_map<std::uint64_t, int> uses;
        uses.reserve(corners_.size() * 2);
        for (const auto& t : corners_) for (int k = 0; k < 3; ++k) uses[key_of(t[k], t[(k + 1) % 3])] += 1;
        return uses;
    }

    /// The face meshed again from its outline alone, with points inside it on a grid as fine as the surface bends, by the
    /// exact constrained triangulation (src/flat_mesh.rs). False when that gives no mesh; nothing has changed then.
    bool again(const Lines& lines) {
        const FlatFaceMesh mesher = flat_face_mesh();
        if (mesher == nullptr || lines.outline.empty()) return false;
        std::vector<char> on_line(points_.size(), 0);
        for (const auto* list : {&lines.outline, &lines.inside}) for (const int n : *list) on_line[static_cast<size_t>(n)] = 1;
        gp_XY low(1e300, 1e300), top(-1e300, -1e300);
        for (size_t n = 0; n < uvs_.size(); ++n) {
            if (!on_line[n]) continue;
            low = {std::min(low.X(), uvs_[n].X()), std::min(low.Y(), uvs_[n].Y())};
            top = {std::max(top.X(), uvs_[n].X()), std::max(top.Y(), uvs_[n].Y())};
        }
        if (!(top.X() > low.X()) || !(top.Y() > low.Y())) return false;
        double wide = 0.0, high = 0.0;
        const std::vector<double> us = steps(low, top, false, lines.outline, wide), vs = steps(low, top, true, lines.outline, high);
        if (us.empty() || vs.empty() || us.size() * vs.size() > 400000) return false;
        // The plane it is triangulated in: the parameters, as long each way as the surface is on average.
        const auto flat = [&](const gp_XY& uv) { return gp_XY((uv.X() - low.X()) / (top.X() - low.X()) * wide, (uv.Y() - low.Y()) / (top.Y() - low.Y()) * high); };
        std::vector<int> from;  // Of each point handed over: which of ours it is, or -1 for a new one.
        std::vector<int> place(points_.size(), -1);
        std::vector<gp_XY> at, fresh;
        for (size_t n = 0; n < points_.size(); ++n) {
            if (!on_line[n]) continue;
            place[n] = static_cast<int>(at.size());
            from.push_back(static_cast<int>(n));
            at.push_back(flat(uvs_[n]));
        }
        const auto placed = [&](const std::vector<int>& list) {
            std::vector<int> out;
            out.reserve(list.size());
            for (const int n : list) out.push_back(place[static_cast<size_t>(n)]);
            return out;
        };
        const std::vector<int> outline = placed(lines.outline), inside = placed(lines.inside);
        for (size_t i = 0; i < us.size(); ++i) {
            for (size_t j = 0; j < vs.size(); ++j) {
                const gp_XY uv(us[i], vs[j]), here = flat(uv);
                // Not on the outline, nor so near that it would make a sliver there.
                const auto step = [](const std::vector<double>& list, size_t k, double lo, double hi) { return std::min(list[k] - (k > 0 ? list[k - 1] : lo), (k + 1 < list.size() ? list[k + 1] : hi) - list[k]); };
                const double room = 0.35 * std::min(step(us, i, low.X(), top.X()) / (top.X() - low.X()) * wide, step(vs, j, low.Y(), top.Y()) / (top.Y() - low.Y()) * high);
                if (near(here, at, outline, room) || near(here, at, inside, room)) continue;
                fresh.push_back(uv);
            }
        }
        for (const gp_XY& uv : fresh) {
            from.push_back(-1);
            at.push_back(flat(uv));
        }
        std::vector<double> xy;
        xy.reserve(2 * at.size());
        for (const gp_XY& p : at) {
            xy.push_back(p.X());
            xy.push_back(p.Y());
        }
        const int capacity = 2 * static_cast<int>(at.size());
        std::vector<int> found(3 * static_cast<size_t>(capacity));
        const int count = mesher(xy.data(), static_cast<int>(at.size()), outline.data(), static_cast<int>(outline.size() / 2), inside.data(), static_cast<int>(inside.size() / 2), found.data(), capacity);
        if (count <= 0 || count > capacity) return false;
        // The outline's points keep their numbers, which the edges' own lines name; the new ones take the places left.
        double turn = 0.0;
        for (const auto& t : corners_) turn += area(t[0], t[1], t[2]);
        std::vector<int> number(at.size(), -1);
        size_t open = 0;
        const size_t first_fresh = at.size() - fresh.size();
        for (int k = 0; k < 3 * count; ++k) {
            const size_t n = static_cast<size_t>(found[static_cast<size_t>(k)]);
            if (number[n] >= 0) continue;
            if (from[n] >= 0) {
                number[n] = from[n];
                continue;
            }
            while (open < on_line.size() && on_line[open]) ++open;
            if (open == on_line.size()) {
                on_line.push_back(1);
                points_.emplace_back();
                uvs_.emplace_back();
                offs_.push_back(0.0);
            }
            on_line[open] = 1;
            const gp_XY uv = fresh[n - first_fresh];
            points_[open] = beside_.on(uv).XYZ();
            uvs_[open] = uv;
            offs_[open] = 0.0;
            number[n] = static_cast<int>(open);
        }
        corners_.clear();
        for (int t = 0; t < count; ++t) {
            std::array<int, 3> corner;
            for (size_t k = 0; k < 3; ++k) corner[k] = number[static_cast<size_t>(found[3 * static_cast<size_t>(t) + k])];
            if (turn < 0.0) std::swap(corner[1], corner[2]);
            corners_.push_back(corner);
        }
        // Places nothing took, at the end.
        while (!on_line.empty() && !on_line.back()) {
            on_line.pop_back();
            points_.pop_back();
            uvs_.pop_back();
            offs_.pop_back();
        }
        return true;
    }

    /// Turns sides that stray, worst first, to the other diagonal of their two triangles when that one is nearer, and
    /// cuts in two on the surface what turning does not bring within the limit.
    void hold(const std::unordered_set<std::uint64_t>& fixed) {
        fixed_ = &fixed;
        for (size_t t = 0; t < corners_.size(); ++t) note(static_cast<int>(t));
        for (const auto& row : sides_) look(row.first);
        std::vector<std::array<int, 3>> uncut;
        const size_t first_points = points_.size();
        const size_t most_points = first_points + first_points / 10 + 200;
        while (true) {
            while (!turn_.empty()) {
                const Stray next = turn_.top();
                turn_.pop();
                if (still(next) && !turned(next.side)) cut_.push(next);
            }
            // Only sides that cannot be turned as they lie now are left.
            if (uncut.empty()) uncut = corners_;
            bool cut = false;
            while (!cut_.empty() && !cut) {
                const Stray next = cut_.top();
                cut_.pop();
                if (!still(next)) continue;
                if (turned(next.side)) { cut = true; break; }
                if (points_.size() >= most_points) {
                    // Cutting does not get there: the triangles as they were before the first cut.
                    corners_ = std::move(uncut);
                    points_.resize(first_points);
                    uvs_.resize(first_points);
                    offs_.resize(first_points);
                    return;
                }
                cut = halved(next.side);
            }
            if (!cut) return;
        }
    }

    /// The same face as it was handed over, with its tips.
    Triangles untouched() const {
        Triangles same(beside_, mesh_, limit_);
        same.tips_ = tips_;
        return same;
    }

    int turns() const { return turns_; }
    int added() const { return static_cast<int>(points_.size()) - mesh_->NbNodes(); }

    void write() const {
        const int nodes = static_cast<int>(points_.size()), triangles = static_cast<int>(corners_.size());
        if (nodes != mesh_->NbNodes()) mesh_->ResizeNodes(nodes, false);
        if (triangles != mesh_->NbTriangles()) mesh_->ResizeTriangles(triangles, false);
        for (int n = 0; n < nodes; ++n) {
            mesh_->SetNode(n + 1, gp_Pnt(points_[static_cast<size_t>(n)]));
            mesh_->SetUVNode(n + 1, gp_Pnt2d(uvs_[static_cast<size_t>(n)]));
        }
        for (int t = 0; t < triangles; ++t) {
            const auto& corner = corners_[static_cast<size_t>(t)];
            mesh_->SetTriangle(t + 1, Poly_Triangle(corner[0] + 1, corner[1] + 1, corner[2] + 1));
        }
    }

private:
    struct Stray {
        double away;
        std::uint64_t side;
        bool operator<(const Stray& other) const { return away != other.away ? away < other.away : side < other.side; }
    };

    struct Side {
        /// How far its middle strays from the surface.
        double away = 0.0;
        /// Whether it goes half round the surface or more: the middle of a shorter arc is nearer to the middle of its
        /// chord than the chord's ends are.
        bool round = false;
    };

    /// A side strays by what it is off the surface beyond its ends: a point of the outline is on the edge's own curve,
    /// which a solid lets lie beside the surface by its tolerance, and no cut mends that. A side no longer than twice the
    /// limit cannot stray that far from its ends.
    Side side_of(int a, int b) const {
        const size_t from = static_cast<size_t>(a), to = static_cast<size_t>(b);
        const gp_XYZ middle = 0.5 * (points_[from] + points_[to]);
        gp_XY start = uvs_[from], end = uvs_[to];
        if (!tips_.empty()) {
            const auto one = tips_.find(a), other = tips_.find(b);
            if (one != tips_.end()) (one->second ? start.SetX(end.X()) : start.SetY(end.Y()));
            else if (other != tips_.end()) (other->second ? end.SetX(start.X()) : end.SetY(start.Y()));
        }
        const gp_XY uv = 0.5 * (start + end);
        const double half = 0.5 * (points_[from] - points_[to]).Modulus(), ends = 0.5 * (offs_[from] + offs_[to]);
        const bool round = (beside_.on(uv).XYZ() - middle).Modulus() > half + 2.0 * ends + limit_;
        if (half <= limit_) return {0.0, round};
        return {std::max(0.0, beside_.away(middle, uv) - ends), round};
    }

    double away(int a, int b) const { return side_of(a, b).away; }

    /// Where a grid line goes across the face, one way: through every point of the outline that lies on a line the other
    /// way, such as a seam or an end, so no fan of triangles spreads from it, and between those close enough that the
    /// surface bends by half the limit at most from one to the next, at any of nine places the other way. `length` is how
    /// long the surface is that way, on average.
    std::vector<double> steps(const gp_XY& low, const gp_XY& top, bool along_v, const std::vector<int>& outline, double& length) const {
        const double lo = along_v ? low.Y() : low.X(), hi = along_v ? top.Y() : top.X();
        const auto at = [&](double t, int k) {
            const double other = along_v ? low.X() + (top.X() - low.X()) * k / 8.0 : low.Y() + (top.Y() - low.Y()) * k / 8.0;
            return beside_.on(along_v ? gp_XY(other, t) : gp_XY(t, other)).XYZ();
        };
        std::vector<double> ends;
        const std::function<void(double, double, int)> part = [&](double a, double b, int depth) {
            const double m = 0.5 * (a + b);
            bool bends = depth == 0 && b - a > 0.25 * (hi - lo);
            for (int k = 0; !bends && depth < 12 && k <= 8; ++k) {
                const gp_XYZ from = at(a, k), chord = at(b, k) - from, up = at(m, k) - from;
                const double size = chord.SquareModulus();
                const double t = size > 0.0 ? std::clamp(up.Dot(chord) / size, 0.0, 1.0) : 0.0;
                bends = (up - t * chord).Modulus() > 0.5 * limit_;
            }
            if (bends) {
                part(a, m, depth + 1);
                part(m, b, depth + 1);
            } else {
                ends.push_back(b);
            }
        };
        std::vector<double> through{lo, hi};
        for (size_t k = 0; k + 1 < outline.size(); k += 2) {
            const gp_XY one = uvs_[static_cast<size_t>(outline[k])], two = uvs_[static_cast<size_t>(outline[k + 1])];
            const double across = along_v ? std::abs(one.X() - two.X()) / (top.X() - low.X()) : std::abs(one.Y() - two.Y()) / (top.Y() - low.Y());
            if (across > 1e-9) continue;
            through.push_back(along_v ? one.Y() : one.X());
            through.push_back(along_v ? two.Y() : two.X());
        }
        std::sort(through.begin(), through.end());
        double last_line = lo;
        for (const double t : through) {
            if (t < hi ? (t - last_line < 1e-3 * (hi - lo) || hi - t < 1e-3 * (hi - lo)) : last_line >= hi) continue;
            part(last_line, t, 0);
            last_line = t;
        }
        length = 0.0;
        for (int k = 0; k <= 8; ++k) {
            gp_XYZ last = at(lo, k);
            for (const double t : ends) {
                const gp_XYZ next = at(t, k);
                length += (next - last).Modulus() / 9.0;
                last = next;
            }
        }
        length = std::max(length, 1e-6);
        ends.pop_back();
        return ends;
    }

    /// Whether `here` is within `room` of one of the lines, pairs of `at`.
    static bool near(const gp_XY& here, const std::vector<gp_XY>& at, const std::vector<int>& lines, double room) {
        for (size_t k = 0; k + 1 < lines.size(); k += 2) {
            const gp_XY from = at[static_cast<size_t>(lines[k])], line = at[static_cast<size_t>(lines[k + 1])] - from, up = here - from;
            const double size = line.SquareModulus();
            const double t = size > 0.0 ? std::clamp(up.Dot(line) / size, 0.0, 1.0) : 0.0;
            if ((up - t * line).SquareModulus() < room * room) return true;
        }
        return false;
    }

    double area(int a, int b, int c) const {
        const gp_XY from = uvs_[static_cast<size_t>(a)];
        return (uvs_[static_cast<size_t>(b)] - from).Crossed(uvs_[static_cast<size_t>(c)] - from);
    }

    void note(int t) {
        for (int k = 0; k < 3; ++k) {
            auto& two = sides_.try_emplace(key_of(corners_[t][k], corners_[t][(k + 1) % 3]), std::array<int, 2>{-1, -1}).first->second;
            if (two[0] < 0) two[0] = t;
            else if (two[1] < 0) two[1] = t;
            else two[0] = two[1] = -2;
        }
    }

    void forget(int t) {
        for (int k = 0; k < 3; ++k) {
            const auto at = sides_.find(key_of(corners_[t][k], corners_[t][(k + 1) % 3]));
            if (at == sides_.end()) continue;
            if (at->second[0] == t) { at->second[0] = at->second[1]; at->second[1] = -1; }
            else if (at->second[1] == t) at->second[1] = -1;
            if (at->second[0] == -1) sides_.erase(at);
        }
    }

    void look(std::uint64_t side) {
        const auto at = sides_.find(side);
        if (at == sides_.end() || at->second[0] < 0 || at->second[1] < 0 || fixed_->count(side) != 0) return;
        const double off = away(static_cast<int>(side >> 32), static_cast<int>(side & 0xffffffffu));
        if (off > limit_) turn_.push({off, side});
    }

    bool still(const Stray& stray) const {
        const auto at = sides_.find(stray.side);
        return at != sides_.end() && at->second[0] >= 0 && at->second[1] >= 0;
    }

    /// The two triangles of a side as a, b, c and b, a, d, turned as they are in the face.
    bool around(std::uint64_t side, int& one, int& two, int& a, int& b, int& c, int& d) const {
        const auto& at = sides_.at(side);
        one = at[0];
        two = at[1];
        const int low = static_cast<int>(side >> 32), high = static_cast<int>(side & 0xffffffffu);
        for (int k = 0; k < 3; ++k) {
            const int from = corners_[static_cast<size_t>(one)][k], to = corners_[static_cast<size_t>(one)][(k + 1) % 3];
            if (key_of(from, to) != side) continue;
            a = from;
            b = to;
            c = corners_[static_cast<size_t>(one)][(k + 2) % 3];
        }
        d = -1;
        bool other_way = false;
        for (int k = 0; k < 3; ++k) {
            const int at_two = corners_[static_cast<size_t>(two)][k];
            if (at_two != low && at_two != high) d = at_two;
            if (at_two == b && corners_[static_cast<size_t>(two)][(k + 1) % 3] == a) other_way = true;
        }
        return d >= 0 && c != d && other_way;
    }

    bool turned(std::uint64_t side) {
        int one = 0, two = 0, a = 0, b = 0, c = 0, d = 0;
        if (!around(side, one, two, a, b, c, d) || sides_.count(key_of(c, d)) != 0) return false;
        const double first = area(a, d, c), second = area(d, b, c), all = area(a, b, c) + area(b, a, d);
        const double least = 1e-6 * std::abs(all);
        if (all > 0 ? (first <= least || second <= least) : (first >= -least || second >= -least)) return false;
        if (away(c, d) >= 0.999 * away(a, b)) return false;
        forget(one);
        forget(two);
        corners_[static_cast<size_t>(one)] = {a, d, c};
        corners_[static_cast<size_t>(two)] = {d, b, c};
        note(one);
        note(two);
        turns_ += 1;
        for (const std::uint64_t next : {key_of(a, d), key_of(d, b), key_of(b, c), key_of(c, a), key_of(c, d)}) look(next);
        return true;
    }

    bool halved(std::uint64_t side) {
        int one = 0, two = 0, a = 0, b = 0, c = 0, d = 0;
        if (!around(side, one, two, a, b, c, d)) return false;
        const gp_XY uv = 0.5 * (uvs_[static_cast<size_t>(a)] + uvs_[static_cast<size_t>(b)]);
        const int m = static_cast<int>(points_.size());
        points_.push_back(beside_.on(uv).XYZ());
        uvs_.push_back(uv);
        offs_.push_back(0.0);
        forget(one);
        forget(two);
        corners_[static_cast<size_t>(one)] = {a, m, c};
        corners_[static_cast<size_t>(two)] = {b, m, d};
        corners_.push_back({m, b, c});
        corners_.push_back({m, a, d});
        note(one);
        note(two);
        note(static_cast<int>(corners_.size()) - 2);
        note(static_cast<int>(corners_.size()) - 1);
        for (const int end : {a, b, c, d}) look(key_of(m, end));
        for (const std::uint64_t next : {key_of(a, d), key_of(d, b), key_of(b, c), key_of(c, a)}) look(next);
        return true;
    }

    const Beside& beside_;
    const Handle(Poly_Triangulation)& mesh_;
    const double limit_;
    std::vector<gp_XYZ> points_;
    std::vector<gp_XY> uvs_;
    /// How far each point is off the surface itself.
    std::vector<double> offs_;
    std::vector<std::array<int, 3>> corners_;
    std::unordered_map<std::uint64_t, std::array<int, 2>> sides_;
    /// A tip's points, and whether u is the free one there.
    std::unordered_map<int, bool> tips_;
    const std::unordered_set<std::uint64_t>* fixed_ = nullptr;
    std::priority_queue<Stray> turn_;
    std::priority_queue<Stray> cut_;
    int turns_ = 0;
};

}  // namespace

MeshHeld hold_mesh_to_surface(const TopoDS_Face& face, double chord) try {
    MeshHeld held;
    TopLoc_Location location;
    const Handle(Poly_Triangulation)& mesh = BRep_Tool::Triangulation(face, location);
    if (mesh.IsNull() || mesh->NbTriangles() < 2 || !mesh->HasUVNodes()) return held;
    // The mesh is kept in the face's own place, so the surface is asked there too.
    const TopoDS_Face bare = TopoDS::Face(face.Located(TopLoc_Location()));
    const Beside beside(bare);
    held.surface = static_cast<int>(beside.type());
    if (beside.type() == GeomAbs_Plane) return held;
    Triangles triangles(beside, mesh, chord);
    std::vector<Handle(Poly_PolygonOnTriangulation)> edges;
    for (TopExp_Explorer explorer(bare, TopAbs_EDGE); explorer.More(); explorer.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(explorer.Current());
        const Handle(Poly_PolygonOnTriangulation)& line = BRep_Tool::PolygonOnTriangulation(edge, mesh, TopLoc_Location());
        if (line.IsNull()) continue;
        edges.push_back(line);
        if (BRep_Tool::Degenerated(edge)) triangles.tip(line);
    }
    bool round = false;
    held.before = held.after = triangles.worst(&round);
    if (held.before <= chord && !round) return held;
    Lines lines;
    const auto uses = triangles.uses();
    for (const Handle(Poly_PolygonOnTriangulation)& line : edges) {
        for (int n = 1; n < line->NbNodes(); ++n) {
            const int a = line->Node(n) - 1, b = line->Node(n + 1) - 1;
            if (a == b || !lines.all.insert(key_of(a, b)).second) continue;
            const auto used = uses.find(key_of(a, b));
            std::vector<int>& into = used != uses.end() && used->second > 1 ? lines.inside : lines.outline;
            into.push_back(a);
            into.push_back(b);
        }
    }
    held.again = round && triangles.again(lines);
    held.flat = round && !held.again;
    triangles.hold(lines.all);
    held.after = triangles.worst();
    if (!held.again && held.after > chord) {
        // Turning and a few cuts did not get there: the whole face again, when that is nearer.
        Triangles other(triangles.untouched());
        if (other.again(lines)) {
            other.hold(lines.all);
            const double after = other.worst();
            if (after < held.after) {
                held.again = true;
                held.after = after;
                held.turned = other.turns();
                held.added = other.added();
                other.write();
                return held;
            }
        }
    }
    held.turned = triangles.turns();
    held.added = triangles.added();
    if (held.again || held.turned + held.added > 0) triangles.write();
    return held;
} catch (const Standard_Failure&) {
    // A surface that cannot be asked at some place: the mesh stays as Open CASCADE made it.
    return {};
}

}  // namespace lime_occt
