// Holds the mesh of a curved face to its surface. This file is Lime Slice (MIT).
// Open CASCADE cuts a face's edges to within the chord and joins the points it has. Whether the triangles between them
// stay near the surface it checks on free-form surfaces only. On a cylinder, a cone, a sphere and a torus it takes that
// for granted, and it is not so where a face has windows: a bore through eight rings on a spine is one cylinder with
// seven, and its mesh had triangles that reached across a ring from one side of the bore to the other, 1 mm inside it.
// Such a mesh closes, so no other check sees it, and the hole prints too small.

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

/// One face's triangles, changed only inside the face: its outline, which the faces beside it share, keeps every point.
class Triangles {
public:
    Triangles(const Beside& beside, const Handle(Poly_Triangulation)& mesh, double limit)
        : beside_(beside), mesh_(mesh), limit_(limit) {
        points_.reserve(static_cast<size_t>(mesh->NbNodes()));
        uvs_.reserve(static_cast<size_t>(mesh->NbNodes()));
        for (int n = 1; n <= mesh->NbNodes(); ++n) {
            points_.push_back(mesh->Node(n).XYZ());
            uvs_.push_back(mesh->UVNode(n).XY());
        }
        corners_.reserve(static_cast<size_t>(mesh->NbTriangles()));
        for (int t = 1; t <= mesh->NbTriangles(); ++t) {
            int a = 0, b = 0, c = 0;
            mesh->Triangle(t).Get(a, b, c);
            corners_.push_back({a - 1, b - 1, c - 1});
        }
    }

    /// The farthest the middle of a side between two triangles is from the surface.
    double worst() const {
        double most = 0.0;
        std::unordered_map<std::uint64_t, int> uses;
        uses.reserve(corners_.size() * 2);
        for (const auto& t : corners_) for (int k = 0; k < 3; ++k) uses[key_of(t[k], t[(k + 1) % 3])] += 1;
        for (const auto& row : uses) {
            if (row.second == 2) most = std::max(most, away(static_cast<int>(row.first >> 32), static_cast<int>(row.first & 0xffffffffu)));
        }
        return most;
    }

    /// Turns sides that stray, worst first, to the other diagonal of their two triangles when that one is nearer, and
    /// cuts in two on the surface what turning does not bring within the limit.
    void hold(const std::unordered_set<std::uint64_t>& fixed) {
        fixed_ = &fixed;
        for (size_t t = 0; t < corners_.size(); ++t) note(static_cast<int>(t));
        for (const auto& row : sides_) look(row.first);
        const size_t most_points = points_.size() + 4 * corners_.size() + 1000;
        while (true) {
            while (!turn_.empty()) {
                const Stray next = turn_.top();
                turn_.pop();
                if (still(next) && !turned(next.side)) cut_.push(next);
            }
            // Only sides that cannot be turned as they lie now are left.
            bool cut = false;
            while (!cut_.empty() && !cut) {
                const Stray next = cut_.top();
                cut_.pop();
                if (!still(next)) continue;
                if (turned(next.side)) { cut = true; break; }
                if (points_.size() >= most_points) return;
                cut = halved(next.side);
            }
            if (!cut) return;
        }
    }

    int turns() const { return turns_; }
    int added() const { return static_cast<int>(points_.size()) - mesh_->NbNodes(); }

    void write() const {
        const int nodes = mesh_->NbNodes();
        const int triangles = mesh_->NbTriangles();
        if (static_cast<int>(points_.size()) > nodes) {
            mesh_->ResizeNodes(static_cast<int>(points_.size()), true);
            for (size_t n = static_cast<size_t>(nodes); n < points_.size(); ++n) {
                mesh_->SetNode(static_cast<int>(n) + 1, gp_Pnt(points_[n]));
                mesh_->SetUVNode(static_cast<int>(n) + 1, gp_Pnt2d(uvs_[n]));
            }
        }
        if (static_cast<int>(corners_.size()) > triangles) mesh_->ResizeTriangles(static_cast<int>(corners_.size()), true);
        for (size_t t = 0; t < corners_.size(); ++t) {
            mesh_->SetTriangle(static_cast<int>(t) + 1, Poly_Triangle(corners_[t][0] + 1, corners_[t][1] + 1, corners_[t][2] + 1));
        }
    }

private:
    struct Stray {
        double away;
        std::uint64_t side;
        bool operator<(const Stray& other) const { return away != other.away ? away < other.away : side < other.side; }
    };

    double away(int a, int b) const {
        const size_t from = static_cast<size_t>(a), to = static_cast<size_t>(b);
        return beside_.away(0.5 * (points_[from] + points_[to]), 0.5 * (uvs_[from] + uvs_[to]));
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
    std::vector<std::array<int, 3>> corners_;
    std::unordered_map<std::uint64_t, std::array<int, 2>> sides_;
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
    held.before = held.after = triangles.worst();
    if (held.before <= chord) return held;
    std::unordered_set<std::uint64_t> fixed;
    for (TopExp_Explorer edges(bare, TopAbs_EDGE); edges.More(); edges.Next()) {
        const TopoDS_Edge edge = TopoDS::Edge(edges.Current());
        const Handle(Poly_PolygonOnTriangulation)& line = BRep_Tool::PolygonOnTriangulation(edge, mesh, TopLoc_Location());
        if (line.IsNull()) continue;
        for (int n = 1; n < line->NbNodes(); ++n) fixed.insert(key_of(line->Node(n) - 1, line->Node(n + 1) - 1));
    }
    triangles.hold(fixed);
    held.turned = triangles.turns();
    held.added = triangles.added();
    if (held.turned + held.added > 0) triangles.write();
    held.after = triangles.worst();
    return held;
} catch (const Standard_Failure&) {
    // A surface that cannot be asked at some place: the mesh stays as Open CASCADE made it.
    return {};
}

}  // namespace lime_occt
