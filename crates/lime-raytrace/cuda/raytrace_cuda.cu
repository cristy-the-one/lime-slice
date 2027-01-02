// CUDA GPU raytracing backend for lime-raytrace (Cycles + EEVEE).
// Compiled to lime_raytrace_cuda.dll and loaded dynamically by crates/lime-raytrace.

#include <cuda_runtime.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>

#ifdef _WIN32
#define LIME_EXPORT extern "C" __declspec(dllexport)
#else
#define LIME_EXPORT extern "C"
#endif

// Flat C-ABI structs matching crates/lime-raytrace/src/cuda.rs exactly.

struct GpuVec3 {
    float x, y, z;
};

struct GpuBvhNode {
    float lo_x, lo_y, lo_z;
    float hi_x, hi_y, hi_z;
    uint32_t first;
    uint32_t count;
};

struct GpuTriangle {
    float v0x, v0y, v0z;
    float v1x, v1y, v1z;
    float v2x, v2y, v2z;
    float n0x, n0y, n0z;
    float n1x, n1y, n1z;
    float n2x, n2y, n2z;
    float gnx, gny, gnz;
    uint32_t mat_id;
};

struct GpuMaterial {
    float base_r, base_g, base_b;
    float metallic;
    float roughness;
    float ior;
    float transmission;
    float clearcoat;
    float clearcoat_roughness;
    float emit_r, emit_g, emit_b;
    uint32_t is_bed_grid;
    // A pattern: its steps, how far apart its bump is read, the part's own colour, and the way into the part's frame.
    uint32_t first_step, steps;
    float reach;
    float own_r, own_g, own_b;
    float frame[12];
    float glow;
};

struct GpuLight {
    float px, py, pz;
    float cr, cg, cb;
    float intensity;
    float radius;
    uint32_t first, count;
};

struct GpuEmitterFace {
    uint32_t triangle;
    float cumulative_area;
};

struct LightSet {
    const GpuLight* lights;
    uint32_t count;
    const GpuEmitterFace* faces;
    // The patterns' steps, which the same places need.
    const float* steps;
};

struct GpuRenderParams {
    uint32_t width;
    uint32_t height;
    uint32_t samples;
    uint32_t max_bounces;
    uint32_t engine; // 0 = Cycles, 1 = EEVEE
    float exposure;
    float env_strength;
    float ao_radius;
    float eye_x, eye_y, eye_z;
    float right_x, right_y, right_z;
    float up_x, up_y, up_z;
    float fwd_x, fwd_y, fwd_z;
    float half_w;
    float half_h;
    float lens_radius;
    float focus_dist;
    float light_tint[3];
    float backdrop[3];
    // Live: which samples these are, whether they go through the middle of the pixel, and what keeps bright specks out of
    // the first ones (the most light after a bounce, the least roughness once the light has scattered). All 0 for a still.
    uint32_t first;
    uint32_t centred;
    float clamp_bounced;
    float blur_glossy;
};

// ---------------- Device vector math ----------------

struct f3 {
    float x, y, z;
};

__device__ __forceinline__ f3 mk3(float x, float y, float z) { return {x, y, z}; }
__device__ __forceinline__ f3 splat3(float v) { return {v, v, v}; }
__device__ __forceinline__ f3 add3(f3 a, f3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
__device__ __forceinline__ f3 sub3(f3 a, f3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
__device__ __forceinline__ f3 mul3(f3 a, f3 b) { return {a.x * b.x, a.y * b.y, a.z * b.z}; }
__device__ __forceinline__ f3 scale3(f3 a, float s) { return {a.x * s, a.y * s, a.z * s}; }
__device__ __forceinline__ f3 neg3(f3 a) { return {-a.x, -a.y, -a.z}; }
__device__ __forceinline__ float dot3(f3 a, f3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
__device__ __forceinline__ f3 cross3(f3 a, f3 b) {
    return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x};
}
__device__ __forceinline__ float len_sq3(f3 a) { return dot3(a, a); }
__device__ __forceinline__ float len3(f3 a) { return sqrtf(len_sq3(a)); }
__device__ __forceinline__ f3 norm3(f3 a) {
    float l = len3(a);
    return l > 1e-8f ? scale3(a, 1.0f / l) : mk3(0.0f, 0.0f, 1.0f);
}
__device__ __forceinline__ f3 lerp3(f3 a, f3 b, float t) {
    return {a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t};
}
__device__ __forceinline__ float clampf(float x, float lo, float hi) {
    return fminf(hi, fmaxf(lo, x));
}
__device__ __forceinline__ f3 clamp_max3(f3 a, float hi) {
    return {fminf(a.x, hi), fminf(a.y, hi), fminf(a.z, hi)};
}
__device__ __forceinline__ float max_comp3(f3 a) {
    return fmaxf(a.x, fmaxf(a.y, a.z));
}
__device__ __forceinline__ f3 reflect3(f3 v, f3 n) {
    return sub3(v, scale3(n, 2.0f * dot3(v, n)));
}

static constexpr float PI_F = 3.14159265358979323846f;
static constexpr float TAU_F = 6.28318530717958647692f;
static constexpr float INV_PI_F = 0.31830988618379067154f;

// ---------------- Device PRNG ----------------

__device__ __forceinline__ uint64_t rng_seed(uint64_t s) {
    uint64_t z = s + 0x9e3779b97f4a7c15ULL;
    z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
    z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
    z = z ^ (z >> 31);
    return z == 0ULL ? 0xdeadbeefcafebabeULL : z;
}

__device__ __forceinline__ float rng_next(uint64_t& st) {
    uint64_t x = st;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    st = x;
    uint64_t r = x * 0x2545f4914f6cdd1dULL;
    return (float)(r >> 40) * (1.0f / 16777216.0f);
}

struct Onb {
    f3 u, v, w;
};

__device__ __forceinline__ Onb make_onb(f3 n) {
    f3 w = norm3(n);
    f3 h = fabsf(w.x) > 0.9f ? mk3(0.0f, 1.0f, 0.0f) : mk3(1.0f, 0.0f, 0.0f);
    f3 v = norm3(cross3(w, h));
    f3 u = cross3(v, w);
    return {u, v, w};
}

__device__ __forceinline__ f3 onb_world(const Onb& b, f3 local) {
    return add3(add3(scale3(b.u, local.x), scale3(b.v, local.y)), scale3(b.w, local.z));
}

__device__ __forceinline__ f3 sample_cosine_hemi(uint64_t& rng) {
    float r1 = rng_next(rng);
    float r2 = rng_next(rng);
    float phi = TAU_F * r1;
    float r = sqrtf(r2);
    return mk3(cosf(phi) * r, sinf(phi) * r, sqrtf(fmaxf(0.0f, 1.0f - r2)));
}

__device__ __forceinline__ void sample_disk(uint64_t& rng, float& dx, float& dy) {
    float r = sqrtf(rng_next(rng));
    float phi = TAU_F * rng_next(rng);
    dx = r * cosf(phi);
    dy = r * sinf(phi);
}

// ---------------- Ray & BVH ----------------

struct Ray {
    f3 orig, dir, inv_dir;
    // The axis it runs along most, and how far it slants aside: hit_tri looks at a triangle along the ray.
    int far;
    float slant_u, slant_v;
};

__device__ __forceinline__ float axis3(f3 v, int i) { return i == 0 ? v.x : i == 1 ? v.y : v.z; }

__device__ __forceinline__ Ray make_ray(f3 orig, f3 dir) {
    f3 d = norm3(dir);
    f3 inv = {
        fabsf(d.x) > 1e-8f ? 1.0f / d.x : 1e8f,
        fabsf(d.y) > 1e-8f ? 1.0f / d.y : 1e8f,
        fabsf(d.z) > 1e-8f ? 1.0f / d.z : 1e8f,
    };
    int far = fabsf(d.x) > fabsf(d.y) ? (fabsf(d.x) > fabsf(d.z) ? 0 : 2) : (fabsf(d.y) > fabsf(d.z) ? 1 : 2);
    float deep = axis3(d, far);
    return {orig, d, inv, far, axis3(d, (far + 1) % 3) / deep, axis3(d, (far + 2) % 3) / deep};
}

// What a box is grown by along the ray: see lib.rs.
constexpr float GROW = 1.0000004f;

__device__ __forceinline__ bool hit_aabb(const GpuBvhNode& n, const Ray& r, float t_min, float t_max) {
    float tx0 = (n.lo_x - r.orig.x) * r.inv_dir.x;
    float tx1 = (n.hi_x - r.orig.x) * r.inv_dir.x;
    float tmin = fmaxf(t_min, fminf(tx0, tx1));
    float tmax = fminf(t_max, fmaxf(tx0, tx1) * GROW);
    if (tmax < tmin) return false;

    float ty0 = (n.lo_y - r.orig.y) * r.inv_dir.y;
    float ty1 = (n.hi_y - r.orig.y) * r.inv_dir.y;
    tmin = fmaxf(tmin, fminf(ty0, ty1));
    tmax = fminf(tmax, fmaxf(ty0, ty1) * GROW);
    if (tmax < tmin) return false;

    float tz0 = (n.lo_z - r.orig.z) * r.inv_dir.z;
    float tz1 = (n.hi_z - r.orig.z) * r.inv_dir.z;
    tmin = fmaxf(tmin, fminf(tz0, tz1));
    tmax = fminf(tmax, fmaxf(tz0, tz1) * GROW);
    return tmax >= tmin;
}

struct Hit {
    float t;
    f3 point;
    f3 normal;
    f3 geo_normal;
    bool front_face;
    uint32_t mat_id;
};

// A corner as the ray sees it, and one side of a triangle between two of them. The rounded products are written out, or the
// compiler fuses one of the two, and the triangles beside a side no longer agree on it.
struct Flat { float u, v; };
__device__ __forceinline__ Flat flat_of(const Ray& r, float x, float y, float z) {
    f3 to = sub3(mk3(x, y, z), r.orig);
    float deep = axis3(to, r.far);
    return {__fsub_rn(axis3(to, (r.far + 1) % 3), __fmul_rn(r.slant_u, deep)), __fsub_rn(axis3(to, (r.far + 2) % 3), __fmul_rn(r.slant_v, deep))};
}
__device__ __forceinline__ float side_of(Flat p, Flat q) { return __fsub_rn(__fmul_rn(p.u, q.v), __fmul_rn(p.v, q.u)); }

__device__ __forceinline__ bool hit_tri(
    const GpuTriangle& tri,
    const GpuMaterial* mats,
    const Ray& r,
    float t_min,
    float t_max,
    Hit& out
) {
    f3 gn = mk3(tri.gnx, tri.gny, tri.gnz);
    float dir_dot_gn = dot3(r.dir, gn);
    // Floor surfaces (is_bed_grid != 0) are one-sided so viewing from below the floor is transparent.
    if (mats[tri.mat_id].is_bed_grid != 0 && dir_dot_gn >= 0.0f) return false;

    f3 v0 = mk3(tri.v0x, tri.v0y, tri.v0z);
    // Two triangles that share a side agree on it, so no ray falls through between them: see lib.rs.
    Flat a = flat_of(r, tri.v0x, tri.v0y, tri.v0z), b = flat_of(r, tri.v1x, tri.v1y, tri.v1z), c = flat_of(r, tri.v2x, tri.v2y, tri.v2z);
    float wa = side_of(c, b), wb = side_of(a, c), wc = side_of(b, a);
    if ((wa < 0.0f || wb < 0.0f || wc < 0.0f) && (wa > 0.0f || wb > 0.0f || wc > 0.0f)) return false;
    float whole = wa + wb + wc;
    if (whole == 0.0f) return false;

    // From the plane, not from the sides: see hit_tri in lib.rs.
    float t = dot3(sub3(v0, r.orig), gn) / dir_dot_gn;
    if (!(t >= t_min && t <= t_max)) return false;
    f3 along = add3(r.orig, scale3(r.dir, t));

    float w = wa / whole, u = wb / whole, v = wc / whole;
    f3 n0 = mk3(tri.n0x, tri.n0y, tri.n0z);
    f3 n1 = mk3(tri.n1x, tri.n1y, tri.n1z);
    f3 n2 = mk3(tri.n2x, tri.n2y, tri.n2z);
    f3 interp = norm3(add3(add3(scale3(n0, w), scale3(n1, u)), scale3(n2, v)));
    bool front = dir_dot_gn < 0.0f;
    f3 geo_n = front ? gn : neg3(gn);
    f3 shade_n = dot3(interp, geo_n) < 0.0f ? neg3(interp) : interp;

    out.t = t;
    out.point = sub3(along, scale3(gn, dot3(sub3(along, v0), gn)));
    out.normal = shade_n;
    out.geo_normal = geo_n;
    out.front_face = front;
    out.mat_id = tri.mat_id;
    return true;
}

__device__ bool bvh_intersect(
    const GpuBvhNode* nodes, uint32_t node_count,
    const GpuTriangle* tris, const GpuMaterial* mats, const Ray& r, float t_min, float t_max, Hit& best
) {
    if (node_count == 0 || !hit_aabb(nodes[0], r, t_min, t_max)) return false;
    uint32_t stack[64];
    int sp = 1;
    stack[0] = 0;
    bool found = false;
    float closest = t_max;

    while (sp > 0) {
        uint32_t idx = stack[--sp];
        const GpuBvhNode& node = nodes[idx];
        if (!hit_aabb(node, r, t_min, closest)) continue;
        if (node.count > 0) {
            uint32_t end = node.first + node.count;
            for (uint32_t i = node.first; i < end; ++i) {
                Hit cand;
                if (hit_tri(tris[i], mats, r, t_min, closest, cand)) {
                    closest = cand.t;
                    best = cand;
                    found = true;
                }
            }
        } else {
            uint32_t left = node.first;
            uint32_t right = left + 1;
            bool hl = hit_aabb(nodes[left], r, t_min, closest);
            bool hr = hit_aabb(nodes[right], r, t_min, closest);
            if (hl && hr) {
                f3 cl = mk3(0.5f * (nodes[left].lo_x + nodes[left].hi_x),
                            0.5f * (nodes[left].lo_y + nodes[left].hi_y),
                            0.5f * (nodes[left].lo_z + nodes[left].hi_z));
                f3 cr = mk3(0.5f * (nodes[right].lo_x + nodes[right].hi_x),
                            0.5f * (nodes[right].lo_y + nodes[right].hi_y),
                            0.5f * (nodes[right].lo_z + nodes[right].hi_z));
                float dl = len_sq3(sub3(cl, r.orig));
                float dr = len_sq3(sub3(cr, r.orig));
                if (dl <= dr) {
                    if (sp + 2 <= 64) { stack[sp++] = right; stack[sp++] = left; }
                } else {
                    if (sp + 2 <= 64) { stack[sp++] = left; stack[sp++] = right; }
                }
            } else if (hl) {
                if (sp < 64) stack[sp++] = left;
            } else if (hr) {
                if (sp < 64) stack[sp++] = right;
            }
        }
    }
    return found;
}

__device__ bool bvh_occluded(
    const GpuBvhNode* nodes, uint32_t node_count,
    const GpuTriangle* tris, const GpuMaterial* mats, const Ray& r, float t_min, float t_max
) {
    if (node_count == 0 || !hit_aabb(nodes[0], r, t_min, t_max)) return false;
    uint32_t stack[64];
    int sp = 1;
    stack[0] = 0;
    while (sp > 0) {
        uint32_t idx = stack[--sp];
        const GpuBvhNode& node = nodes[idx];
        if (!hit_aabb(node, r, t_min, t_max)) continue;
        if (node.count > 0) {
            uint32_t end = node.first + node.count;
            for (uint32_t i = node.first; i < end; ++i) {
                Hit dummy;
                if (hit_tri(tris[i], mats, r, t_min, t_max, dummy)) return true;
            }
        } else {
            uint32_t left = node.first;
            uint32_t right = left + 1;
            if (hit_aabb(nodes[right], r, t_min, t_max) && sp < 64) stack[sp++] = right;
            if (hit_aabb(nodes[left], r, t_min, t_max) && sp < 64) stack[sp++] = left;
        }
    }
    return false;
}

// ---------------- Principled BSDF & Environment ----------------

__device__ __forceinline__ f3 light_tint(const GpuRenderParams& p) {
    return mk3(p.light_tint[0], p.light_tint[1], p.light_tint[2]);
}

__device__ f3 sample_env(f3 dir, const GpuRenderParams& p, bool primary = false) {
    if (primary && p.backdrop[0] >= 0.0f) {
        return mk3(p.backdrop[0], p.backdrop[1], p.backdrop[2]);
    }
    f3 d = norm3(dir);
    float t = clampf(d.z * 0.5f + 0.5f, 0.0f, 1.0f);
    f3 ground = mk3(0.05f, 0.055f, 0.065f);
    f3 horizon = mk3(0.24f, 0.26f, 0.30f);
    f3 zenith = mk3(0.42f, 0.48f, 0.58f);
    f3 base = t < 0.5f ? lerp3(ground, horizon, t * 2.0f) : lerp3(horizon, zenith, (t - 0.5f) * 2.0f);

    float top_dot = fmaxf(0.0f, dot3(d, norm3(mk3(0.32f, -0.36f, 0.88f))));
    float fill_dot = fmaxf(0.0f, dot3(d, norm3(mk3(-0.82f, -0.28f, 0.50f))));
    float rim_dot = fmaxf(0.0f, dot3(d, norm3(mk3(-0.25f, 0.86f, 0.44f))));

    f3 acc = add3(base, scale3(mk3(1.0f, 0.96f, 0.90f), powf(top_dot, 22.0f) * 3.2f));
    acc = add3(acc, scale3(mk3(0.75f, 0.88f, 1.0f), powf(fill_dot, 16.0f) * 1.4f));
    acc = add3(acc, scale3(mk3(0.95f, 0.98f, 1.0f), powf(rim_dot, 28.0f) * 1.8f));
    return mul3(scale3(acc, p.env_strength), light_tint(p));
}

__device__ f3 surface_albedo(const GpuMaterial& m, f3 pt) {
    f3 base = mk3(m.base_r, m.base_g, m.base_b);
    if (m.is_bed_grid != 1) return base;
    float gx = fabsf(pt.x - roundf(pt.x / 10.0f) * 10.0f);
    float gy = fabsf(pt.y - roundf(pt.y / 10.0f) * 10.0f);
    float mx = fabsf(pt.x - roundf(pt.x / 50.0f) * 50.0f);
    float my = fabsf(pt.y - roundf(pt.y / 50.0f) * 50.0f);
    if (mx < 0.25f || my < 0.25f) return mk3(0.18f, 0.24f, 0.20f);
    if (gx < 0.14f || gy < 0.14f) return mk3(0.11f, 0.13f, 0.14f);
    return base;
}

// ---------------- Patterns: `pattern.rs`, step for step ----------------

#define STEP_SIZE 9
#define MAX_SLOTS 96

__device__ __forceinline__ uint32_t pattern_hash(int32_t x, int32_t y, int32_t z) {
    uint32_t h = (uint32_t)x * 0x8da6b343u ^ (uint32_t)y * 0xd8163841u ^ (uint32_t)z * 0xcb1ab31fu;
    h = (h ^ (h >> 13)) * 0x5bd1e995u;
    return h ^ (h >> 15);
}

__device__ __forceinline__ float pattern_corner(int32_t x, int32_t y, int32_t z, float gx, float gy, float gz) {
    uint32_t h = pattern_hash(x, y, z) & 15u;
    float u = h < 8u ? gx : gy;
    float v = h < 4u ? gy : (h == 12u || h == 14u) ? gx : gz;
    return ((h & 1u) ? -u : u) + ((h & 2u) ? -v : v);
}

__device__ float pattern_noise(f3 p) {
    float fx = floorf(p.x), fy = floorf(p.y), fz = floorf(p.z);
    int32_t ix = (int32_t)fx, iy = (int32_t)fy, iz = (int32_t)fz;
    float x = p.x - fx, y = p.y - fy, z = p.z - fz;
    float u = x * x * x * (x * (x * 6.0f - 15.0f) + 10.0f);
    float v = y * y * y * (y * (y * 6.0f - 15.0f) + 10.0f);
    float w = z * z * z * (z * (z * 6.0f - 15.0f) + 10.0f);
    float r[4];
    for (int n = 0; n < 4; ++n) {
        int j = n & 1, k = n >> 1;
        float a = pattern_corner(ix, iy + j, iz + k, x, y - j, z - k);
        float b = pattern_corner(ix + 1, iy + j, iz + k, x - 1.0f, y - j, z - k);
        r[n] = a + (b - a) * u;
    }
    float lo = r[0] + (r[1] - r[0]) * v, hi = r[2] + (r[3] - r[2]) * v;
    return lo + (hi - lo) * w;
}

__device__ __forceinline__ float pattern_wave(float v) { return 1.0f - fabsf(2.0f * (v - floorf(v)) - 1.0f); }

__device__ float pattern_cell(f3 p) {
    int32_t bx = (int32_t)floorf(p.x), by = (int32_t)floorf(p.y), bz = (int32_t)floorf(p.z);
    float best = 1e30f, value = 0.0f;
    for (int k = -1; k <= 1; ++k) for (int j = -1; j <= 1; ++j) for (int i = -1; i <= 1; ++i) {
        int32_t x = bx + i, y = by + j, z = bz + k;
        uint32_t h = pattern_hash(x, y, z);
        f3 at = mk3(x + (h & 1023u) / 1023.0f, y + ((h >> 10) & 1023u) / 1023.0f, z + ((h >> 20) & 1023u) / 1023.0f);
        float d = len_sq3(sub3(at, p));
        if (d < best) {
            best = d;
            value = (pattern_hash(z, x, y) & 65535u) / 65535.0f;
        }
    }
    return value;
}

// How far to the edge of the cell: the nearest plane halfway to another cell's point.
__device__ float pattern_edge(f3 p) {
    int32_t bx = (int32_t)floorf(p.x), by = (int32_t)floorf(p.y), bz = (int32_t)floorf(p.z);
    f3 points[27], near = splat3(0.0f);
    float best = 1e30f, away = 1e30f;
    int n = 0;
    for (int k = -1; k <= 1; ++k) for (int j = -1; j <= 1; ++j) for (int i = -1; i <= 1; ++i) {
        int32_t x = bx + i, y = by + j, z = bz + k;
        uint32_t h = pattern_hash(x, y, z);
        f3 to = sub3(mk3(x + (h & 1023u) / 1023.0f, y + ((h >> 10) & 1023u) / 1023.0f, z + ((h >> 20) & 1023u) / 1023.0f), p);
        points[n++] = to;
        if (len_sq3(to) < best) { best = len_sq3(to); near = to; }
    }
    for (n = 0; n < 27; ++n) {
        f3 across = sub3(points[n], near);
        float far = len_sq3(across);
        if (far > 1e-8f) away = fminf(away, 0.5f * dot3(across, add3(points[n], near)) / sqrtf(far));
    }
    return clampf(2.0f * away, 0.0f, 1.0f);
}

struct Said {
    f3 value[6];
    uint32_t has;
};

__device__ Said pattern_run(const float* code, uint32_t steps, f3 at, f3 own) {
    f3 held[MAX_SLOTS];
    held[0] = splat3(0.0f);
    Said said;
    said.has = 0;
    for (uint32_t i = 0; i < steps; ++i, code += STEP_SIZE) {
        f3 a = held[(int)code[2]], b = held[(int)code[3]], c = held[(int)code[4]];
        const float* k = code + 5;
        f3 r = at;
        switch ((int)code[0]) {
            case 0: r = mk3(k[0], k[1], k[2]); break;
            case 1: break;
            case 2: r = own; break;
            case 3: r = mk3(a.x / k[0], a.y / k[1], a.z / k[2]); break;
            case 4: {
                f3 p = scale3(a, 1.0f / fmaxf(b.x, 1e-4f));
                r = add3(a, scale3(mk3(pattern_noise(p), pattern_noise(add3(p, mk3(17.3f, 0.0f, 0.0f))), pattern_noise(add3(p, mk3(0.0f, 31.7f, 0.0f)))), c.x));
                break;
            }
            case 5: {
                f3 p = scale3(a, 1.0f / fmaxf(b.x, 1e-4f));
                float sum = 0.0f, weight = 1.0f, total = 0.0f;
                int rounds = (int)clampf(roundf(c.x), 0.0f, 6.0f);
                for (int n = 0; n < rounds; ++n) {
                    sum += weight * pattern_noise(p);
                    total += weight;
                    weight *= 0.5f;
                    p = add3(scale3(p, 2.0f), mk3(5.1f, 1.7f, 9.2f));
                }
                r = splat3(clampf(0.5f + 0.8f * sum / fmaxf(total, 1e-4f), 0.0f, 1.0f));
                break;
            }
            case 6: {
                float u = k[0] == 0.0f ? a.y : a.x, v = k[0] == 2.0f ? a.y : a.z;
                r = splat3(pattern_wave(sqrtf(u * u + v * v) / fmaxf(b.x, 1e-4f)));
                break;
            }
            case 7: r = splat3(pattern_wave((k[0] == 0.0f ? a.x : k[0] == 1.0f ? a.y : a.z) / fmaxf(b.x, 1e-4f))); break;
            case 8: {
                f3 p = scale3(a, 1.0f / fmaxf(b.x, 1e-4f));
                r = splat3((float)(((int32_t)floorf(p.x) + (int32_t)floorf(p.y) + (int32_t)floorf(p.z)) & 1));
                break;
            }
            case 9: {
                float row = floorf(a.z / k[1]);
                float along = (a.x + a.y) / k[0] + 0.5f * (float)((int32_t)row & 1);
                bool gap = (along - floorf(along)) * k[0] < k[2] || (a.z / k[1] - row) * k[1] < k[2];
                r = splat3(gap ? 0.0f : 1.0f);
                break;
            }
            case 10: r = splat3(pattern_cell(scale3(a, 1.0f / fmaxf(b.x, 1e-4f)))); break;
            case 11: r = lerp3(b, c, clampf((a.x - k[0]) / fmaxf(k[1] - k[0], 1e-5f), 0.0f, 1.0f)); break;
            case 12: r = lerp3(a, b, clampf(c.x, 0.0f, 1.0f)); break;
            case 13: {
                float v = 0.0f;
                switch ((int)k[0]) {
                    case 0: v = a.x + b.x; break;
                    case 1: v = a.x - b.x; break;
                    case 2: v = a.x * b.x; break;
                    case 3: v = a.x / (fabsf(b.x) < 1e-6f ? 1e-6f : b.x); break;
                    case 4: v = fminf(a.x, b.x); break;
                    case 5: v = fmaxf(a.x, b.x); break;
                    default: v = powf(fmaxf(a.x, 0.0f), b.x); break;
                }
                r = splat3(v);
                break;
            }
            case 14: r = splat3(b.x + (c.x - b.x) * clampf(a.x, 0.0f, 1.0f)); break;
            case 16: r = mk3(a.x - k[0], a.y - k[1], a.z - k[2]); break;
            case 17: {
                f3 d = mk3(a.x - k[0], a.y - k[1], a.z - k[2]);
                int mode = (int)k[3];
                float v;
                if (mode > 3) v = mode == 4 ? d.x : mode == 5 ? d.y : d.z;
                else v = sqrtf((mode == 1 ? 0.0f : d.x * d.x) + (mode == 2 ? 0.0f : d.y * d.y) + (mode == 3 ? 0.0f : d.z * d.z));
                r = splat3(v / fmaxf(b.x, 1e-4f));
                break;
            }
            case 18: {
                float u = k[0] == 0.0f ? a.y : a.x, v = k[0] == 2.0f ? a.y : a.z;
                float turn = atan2f(v, u) / (2.0f * PI_F);
                r = splat3((turn < 0.0f ? turn + 1.0f : turn) * b.x);
                break;
            }
            case 19: {
                float v = a.x / fmaxf(b.x, 1e-4f);
                switch ((int)k[0]) {
                    case 0: v = pattern_wave(v); break;
                    case 1: v = v - floorf(v); break;
                    case 2: v = 0.5f - 0.5f * cosf(2.0f * PI_F * v); break;
                    default: v = v >= 1.0f ? 1.0f : 0.0f; break;
                }
                r = splat3(v);
                break;
            }
            case 20: r = splat3(pattern_edge(scale3(a, 1.0f / fmaxf(b.x, 1e-4f)))); break;
            default:
                said.value[(int)k[0]] = a;
                said.has |= 1u << (int)k[0];
                continue;
        }
        held[(int)code[1]] = r;
    }
    return said;
}

__device__ f3 in_part(const GpuMaterial& m, f3 p) {
    const float* f = m.frame;
    return mk3(f[0] * p.x + f[1] * p.y + f[2] * p.z + f[3], f[4] * p.x + f[5] * p.y + f[6] * p.z + f[7], f[8] * p.x + f[9] * p.y + f[10] * p.z + f[11]);
}

// The light a glowing pattern gives at a place: its colour there, as bright as the part glows.
__device__ f3 pattern_light(const GpuMaterial& m, const float* steps, f3 point) {
    Said said = pattern_run(steps + m.first_step * STEP_SIZE, m.steps, in_part(m, point), mk3(m.own_r, m.own_g, m.own_b));
    f3 c = (said.has & 1u) ? said.value[0] : mk3(m.base_r, m.base_g, m.base_b);
    return scale3(mk3(clampf(c.x, 0.0f, 1.0f), clampf(c.y, 0.0f, 1.0f), clampf(c.z, 0.0f, 1.0f)), m.glow);
}

// The material at a hit, with what its pattern says there, and the hit turned by its bump.
__device__ GpuMaterial surface_at(const GpuMaterial* mats, const float* steps, Hit& hit) {
    GpuMaterial m = mats[hit.mat_id];
    if (m.steps == 0) return m;
    const float* code = steps + m.first_step * STEP_SIZE;
    f3 own = mk3(m.own_r, m.own_g, m.own_b), at = in_part(m, hit.point);
    Said said = pattern_run(code, m.steps, at, own);
    if (said.has & 1u) {
        m.base_r = clampf(said.value[0].x, 0.0f, 1.0f);
        m.base_g = clampf(said.value[0].y, 0.0f, 1.0f);
        m.base_b = clampf(said.value[0].z, 0.0f, 1.0f);
    }
    m.emit_r = m.base_r * m.glow;
    m.emit_g = m.base_g * m.glow;
    m.emit_b = m.base_b * m.glow;
    if (said.has & 2u) m.roughness = clampf(said.value[1].x, 0.02f, 1.0f);
    if (said.has & 4u) m.metallic = clampf(said.value[2].x, 0.0f, 1.0f);
    if (said.has & 8u) m.clearcoat = clampf(said.value[3].x, 0.0f, 1.0f);
    if (said.has & 16u) m.transmission = clampf(said.value[4].x, 0.0f, 1.0f);
    if ((said.has & 32u) && m.reach > 0.0f) {
        float here = said.value[5].x;
        float gx = (pattern_run(code, m.steps, add3(at, mk3(m.reach, 0.0f, 0.0f)), own).value[5].x - here) / m.reach;
        float gy = (pattern_run(code, m.steps, add3(at, mk3(0.0f, m.reach, 0.0f)), own).value[5].x - here) / m.reach;
        float gz = (pattern_run(code, m.steps, add3(at, mk3(0.0f, 0.0f, m.reach)), own).value[5].x - here) / m.reach;
        const float* f = m.frame;
        f3 g = mk3(f[0] * gx + f[4] * gy + f[8] * gz, f[1] * gx + f[5] * gy + f[9] * gz, f[2] * gx + f[6] * gy + f[10] * gz);
        f3 turned = norm3(sub3(hit.normal, sub3(g, scale3(hit.normal, dot3(g, hit.normal)))));
        if (dot3(turned, hit.geo_normal) > 0.05f) hit.normal = turned;
    }
    return m;
}

__device__ __forceinline__ f3 fresnel_schlick(float cos_theta, f3 f0) {
    float m = clampf(1.0f - cos_theta, 0.0f, 1.0f);
    float m2 = m * m;
    float m5 = m2 * m2 * m;
    return add3(f0, scale3(mk3(1.0f - f0.x, 1.0f - f0.y, 1.0f - f0.z), m5));
}

__device__ __forceinline__ float fresnel_dielectric(float cos_theta, float ior) {
    float r0 = (1.0f - ior) / (1.0f + ior);
    r0 *= r0;
    float m = clampf(1.0f - cos_theta, 0.0f, 1.0f);
    float m2 = m * m;
    return r0 + (1.0f - r0) * (m2 * m2 * m);
}

__device__ __forceinline__ float ggx_d(float ndh, float alpha) {
    float a2 = alpha * alpha;
    float d = ndh * ndh * (a2 - 1.0f) + 1.0f;
    return a2 / (PI_F * d * d + 1e-7f);
}

__device__ __forceinline__ float smith_g1(float ndx, float k) {
    return ndx / (ndx * (1.0f - k) + k + 1e-7f);
}

__device__ f3 eval_direct_bsdf(const GpuMaterial& mat, f3 albedo, f3 n, f3 v, f3 l) {
    float ndl = dot3(n, l);
    float ndv = dot3(n, v);
    if (ndl <= 0.0f || ndv <= 0.0f) return splat3(0.0f);
    f3 h = norm3(add3(v, l));
    float ndh = fmaxf(0.0f, dot3(n, h));
    float vdh = fmaxf(0.0f, dot3(v, h));

    float r = clampf(mat.roughness, 0.04f, 1.0f);
    float alpha = r * r;
    float k = (r + 1.0f) * (r + 1.0f) * 0.125f;

    f3 f0 = lerp3(splat3(0.04f), albedo, mat.metallic);
    f3 f = fresnel_schlick(vdh, f0);
    float d = ggx_d(ndh, alpha);
    float g = smith_g1(ndv, k) * smith_g1(ndl, k);
    f3 spec = scale3(f, d * g / (4.0f * ndv * ndl + 1e-6f));

    float kd_scale = (1.0f - mat.metallic) * (1.0f - mat.transmission);
    f3 kd = scale3(mk3(1.0f - f.x, 1.0f - f.y, 1.0f - f.z), kd_scale);
    f3 diff = scale3(mul3(kd, albedo), INV_PI_F);
    f3 out = add3(diff, spec);

    if (mat.clearcoat > 0.001f) {
        float cr = clampf(mat.clearcoat_roughness, 0.04f, 1.0f);
        float ca = cr * cr;
        float ck = (cr + 1.0f) * (cr + 1.0f) * 0.125f;
        float cf = fresnel_dielectric(vdh, 1.5f);
        float cd = ggx_d(ndh, ca);
        float cg = smith_g1(ndv, ck) * smith_g1(ndl, ck);
        out = add3(out, splat3(mat.clearcoat * cf * cd * cg / (4.0f * ndv * ndl + 1e-6f)));
    }
    return scale3(out, ndl);
}

__device__ f3 sample_ggx_half(f3 n, float roughness, uint64_t& rng) {
    float a = roughness * roughness;
    float r1 = rng_next(rng);
    float r2 = rng_next(rng);
    float phi = TAU_F * r1;
    float cos_t = sqrtf((1.0f - r2) / (1.0f + (a * a - 1.0f) * r2 + 1e-7f));
    float sin_t = sqrtf(fmaxf(0.0f, 1.0f - cos_t * cos_t));
    Onb basis = make_onb(n);
    return norm3(onb_world(basis, mk3(sin_t * cosf(phi), sin_t * sinf(phi), cos_t)));
}

__device__ bool refract_vec(f3 uv, f3 n, float eta, f3& out) {
    float cos_t = fminf(dot3(neg3(uv), n), 1.0f);
    float sin2_t = eta * eta * fmaxf(0.0f, 1.0f - cos_t * cos_t);
    if (sin2_t > 1.0f) return false;
    f3 r_perp = scale3(add3(uv, scale3(n, cos_t)), eta);
    f3 r_par = scale3(n, -sqrtf(fmaxf(0.0f, 1.0f - len_sq3(r_perp))));
    out = norm3(add3(r_perp, r_par));
    return true;
}

// Keep the sampling distribution in sync with mesh_light in lib.rs.
constexpr uint32_t STUDIO_LIGHTS = 3;
// From here on a part counts as clear glass. Keep in sync with CLEAR in lib.rs.
constexpr float CLEAR = 0.85f;

__device__ __forceinline__ float lamp_weight(const GpuLight& lt, f3 orig) {
    f3 d = sub3(mk3(lt.px, lt.py, lt.pz), orig);
    return lt.intensity * fmaxf(lt.cr, fmaxf(lt.cg, lt.cb)) / (len_sq3(d) + lt.radius * lt.radius);
}

__device__ float lamp_total(LightSet set, f3 orig) {
    float total = 0.0f;
    for (uint32_t i = STUDIO_LIGHTS; i < set.count; ++i) total += lamp_weight(set.lights[i], orig);
    return total;
}

// How much of a lamp's light comes straight through: none past anything solid, tinted by every clear surface on the way.
__device__ f3 let_through(
    const GpuBvhNode* nodes, uint32_t node_count,
    const GpuTriangle* tris, const GpuMaterial* mats, const Ray& r, float t_min, float t_max
) {
    f3 light = splat3(1.0f);
    if (node_count == 0 || !hit_aabb(nodes[0], r, t_min, t_max)) return light;
    uint32_t stack[64];
    int sp = 1;
    stack[0] = 0;
    while (sp > 0) {
        const GpuBvhNode& node = nodes[stack[--sp]];
        if (node.count > 0) {
            uint32_t end = node.first + node.count;
            for (uint32_t i = node.first; i < end; ++i) {
                Hit hit;
                if (!hit_tri(tris[i], mats, r, t_min, t_max, hit)) continue;
                const GpuMaterial& mat = mats[hit.mat_id];
                if (mat.transmission < CLEAR) return splat3(0.0f);
                float share = mat.transmission * (1.0f - fresnel_dielectric(fabsf(dot3(hit.normal, r.dir)), mat.ior));
                light = mul3(light, scale3(mk3(mat.base_r, mat.base_g, mat.base_b), share));
            }
        } else {
            for (uint32_t child = node.first; child < node.first + 2; ++child) {
                if (sp < 64 && hit_aabb(nodes[child], r, t_min, t_max)) stack[sp++] = child;
            }
        }
    }
    return light;
}

// A point of a lamp that a surface point sees: the way to it, its light, and how likely mesh_light was to pick it.
struct Lamp {
    f3 dir;
    f3 light;
    float pdf;
};

__device__ bool mesh_light(
    const GpuBvhNode* nodes, uint32_t node_count, const GpuTriangle* tris, const GpuMaterial* mats,
    LightSet set, const Hit& hit, f3 orig, uint64_t& rng, Lamp& out
) {
    float total = lamp_total(set, orig);
    if (total <= 0.0f) return false;
    float pick = total * rng_next(rng);
    uint32_t selected = STUDIO_LIGHTS;
    for (; selected + 1 < set.count; ++selected) {
        pick -= lamp_weight(set.lights[selected], orig);
        if (pick <= 0.0f) break;
    }
    const GpuLight& lt = set.lights[selected];
    float area = rng_next(rng) * lt.intensity;
    uint32_t lo = lt.first, hi = lo + lt.count - 1;
    while (lo < hi) {
        uint32_t mid = lo + (hi - lo) / 2;
        if (set.faces[mid].cumulative_area < area) lo = mid + 1;
        else hi = mid;
    }
    const GpuTriangle& t = tris[set.faces[lo].triangle];
    float u = sqrtf(rng_next(rng));
    float v = u * rng_next(rng);
    f3 point = add3(add3(scale3(mk3(t.v0x, t.v0y, t.v0z), 1.0f - u),
                         scale3(mk3(t.v1x, t.v1y, t.v1z), u - v)),
                    scale3(mk3(t.v2x, t.v2y, t.v2z), v));
    f3 delta = sub3(point, orig);
    float d2 = len_sq3(delta);
    if (d2 <= 1e-6f) return false;
    Ray ray = make_ray(orig, delta);
    float facing = fabsf(dot3(mk3(t.gnx, t.gny, t.gnz), ray.dir));
    if (dot3(hit.normal, ray.dir) <= 0.0f || facing <= 0.0f) return false;
    f3 through = let_through(nodes, node_count, tris, mats, ray, 1e-3f, sqrtf(d2) - 2e-3f);
    if (max_comp3(through) <= 0.0f) return false;
    out.dir = ray.dir;
    const GpuMaterial& glows = mats[t.mat_id];
    out.light = mul3(glows.steps > 0 ? pattern_light(glows, set.steps, point) : mk3(lt.cr, lt.cg, lt.cb), through);
    out.pdf = lamp_weight(lt, orig) * d2 / (total * lt.intensity * facing);
    return true;
}

// How likely mesh_light was to pick the way a ray took from `orig` to the lamp it hit.
__device__ float lamp_pdf(const GpuTriangle* tris, LightSet set, f3 orig, f3 dir, const Hit& hit) {
    for (uint32_t i = STUDIO_LIGHTS; i < set.count; ++i) {
        const GpuLight& lt = set.lights[i];
        if (tris[set.faces[lt.first].triangle].mat_id != hit.mat_id) continue;
        float facing = fmaxf(1e-6f, fabsf(dot3(hit.geo_normal, dir)));
        return lamp_weight(lt, orig) * len_sq3(sub3(hit.point, orig)) / (lamp_total(set, orig) * lt.intensity * facing);
    }
    return 0.0f;
}

// The chance that sample_ggx_half turns a ray seen along `v` into `l`, per solid angle.
__device__ float ggx_pdf(f3 n, f3 v, f3 l, float roughness) {
    f3 h = norm3(add3(v, l));
    float ndh = dot3(n, h), vdh = dot3(v, h);
    if (ndh <= 0.0f || vdh <= 0.0f) return 0.0f;
    float a2 = roughness * roughness * roughness * roughness;
    float d = ndh * ndh * (a2 - 1.0f) + 1.0f;
    return a2 / (PI_F * d * d) * ndh / (4.0f * vdh);
}

// The two glossy layers of a surface, and how often a path follows each. Keep in sync with Gloss in lib.rs.
struct Gloss {
    float coat, coat_roughness, base, roughness;
    f3 f0;
};

__device__ __forceinline__ float opaque_part(const GpuMaterial& mat) {
    return 1.0f - (mat.transmission > 0.01f ? mat.transmission : 0.0f);
}

__device__ Gloss gloss_of(const GpuMaterial& mat, f3 albedo, float ndv) {
    Gloss g;
    float coat = mat.clearcoat * fresnel_dielectric(ndv, 1.5f) * 0.5f;
    g.f0 = lerp3(splat3(0.04f), albedo, mat.metallic);
    g.coat = coat > 0.01f ? coat : 0.0f;
    g.coat_roughness = clampf(mat.clearcoat_roughness, 0.04f, 1.0f);
    g.base = clampf(fmaxf(mat.metallic, max_comp3(fresnel_schlick(ndv, g.f0))), 0.05f, 0.98f);
    g.roughness = clampf(mat.roughness, 0.03f, 1.0f);
    return g;
}

// The highlight a lamp leaves by its shadow ray; trace_cycles shares it with the glossy rays, by how likely each was.
__device__ f3 highlight(const Gloss& g, const GpuMaterial& mat, f3 n, f3 v, const Lamp& lamp) {
    float coat = opaque_part(mat) * g.coat * ggx_pdf(n, v, lamp.dir, g.coat_roughness);
    float base = opaque_part(mat) * (1.0f - g.coat) * g.base * ggx_pdf(n, v, lamp.dir, g.roughness);
    float vdh = fmaxf(1e-5f, dot3(v, norm3(add3(v, lamp.dir))));
    f3 seen = scale3(fresnel_schlick(vdh, g.f0), base / (g.base * (lamp.pdf + base)));
    return mul3(lamp.light, add3(seen, splat3(coat / (lamp.pdf + coat))));
}

// The most one shadow ray may count, and a lamp or its highlight once the light has scattered on the way to the eye.
constexpr float BRIGHTEST = 12.0f;

// With `gloss`, also the lamps' highlights on the glossy layers; without, a mirror ray has to find those.
__device__ f3 direct_lighting(
    const GpuBvhNode* nodes, uint32_t node_count, const GpuTriangle* tris, const GpuMaterial* mats,
    LightSet set, const GpuRenderParams& p,
    const Hit& hit, const GpuMaterial& mat, f3 albedo, f3 v, const Gloss* gloss, uint64_t& rng
) {
    f3 total = splat3(0.0f);
    f3 orig = add3(hit.point, scale3(hit.geo_normal, 1e-3f));

    // In clear glass the sky shows the studio's lights already.
    uint32_t studio = mat.transmission < CLEAR ? STUDIO_LIGHTS : 0;
    for (uint32_t i = 0; i < studio && i < set.count; ++i) {
        const GpuLight& lt = set.lights[i];
        f3 lp = mk3(lt.px, lt.py, lt.pz);
        Onb lb = make_onb(norm3(sub3(lp, orig)));
        float dx, dy;
        sample_disk(rng, dx, dy);
        f3 sp = add3(lp, add3(scale3(lb.u, dx * lt.radius), scale3(lb.v, dy * lt.radius)));
        f3 to_l = sub3(sp, orig);
        float d2 = len_sq3(to_l);
        if (d2 < 1e-6f) continue;
        float dist = sqrtf(d2);
        f3 l = scale3(to_l, 1.0f / dist);
        if (dot3(hit.normal, l) <= 0.0f) continue;

        Ray sray = make_ray(orig, l);
        if (!bvh_occluded(nodes, node_count, tris, mats, sray, 1e-3f, dist - 2e-3f)) {
            f3 bsdf = eval_direct_bsdf(mat, albedo, hit.normal, v, l);
            f3 rad = scale3(mk3(lt.cr, lt.cg, lt.cb), lt.intensity / d2);
            total = add3(total, mul3(bsdf, rad));
        }
    }
    total = mul3(total, light_tint(p));
    f3 shine = splat3(0.0f);
    Lamp lamp;
    if (set.count > STUDIO_LIGHTS && mesh_light(nodes, node_count, tris, mats, set, hit, orig, rng, lamp)) {
        float matt = (1.0f - mat.metallic) * (1.0f - mat.transmission) / PI_F;
        total = add3(total, scale3(mul3(lamp.light, albedo), matt * dot3(hit.normal, lamp.dir) / lamp.pdf));
        if (gloss) shine = highlight(*gloss, mat, hit.normal, v, lamp);
    }
    return gloss ? add3(clamp_max3(total, BRIGHTEST), shine) : total;
}

__device__ f3 trace_cycles(
    const GpuRenderParams& p,
    const GpuBvhNode* nodes, uint32_t node_count,
    const GpuTriangle* tris, const GpuMaterial* mats,
    LightSet set,
    Ray ray, uint64_t& rng
) {
    f3 radiance = splat3(0.0f);
    f3 throughput = splat3(1.0f);
    // How likely the last glossy bounce was to take this way. Below 0 for the camera and for glass: only they find a lamp.
    float glossy = -1.0f;
    bool sampled_diffuse = false;
    bool scattered = false;
    // The ray as it left the last surface that was not passed straight through: the shadow rays to the lamps began there.
    Ray from = ray;
    // Light that reached the eye over a bounce is held to a limit in Live: early samples have no others to hide a speck in.
    auto seen_light = [&p](f3 light, uint32_t bounce) { return bounce > 0 && p.clamp_bounced > 0.0f ? clamp_max3(light, p.clamp_bounced) : light; };

    for (uint32_t bounce = 0; bounce <= p.max_bounces; ++bounce) {
        Hit hit;
        if (!bvh_intersect(nodes, node_count, tris, mats, ray, 1e-3f, 1e18f, hit)) {
            radiance = add3(radiance, seen_light(mul3(throughput, sample_env(ray.dir, p, bounce == 0)), bounce));
            break;
        }
        const GpuMaterial mat = surface_at(mats, set.steps, hit);
        f3 albedo = surface_albedo(mat, hit.point);
        f3 v = neg3(ray.dir);
        f3 emit = mk3(mat.emit_r, mat.emit_g, mat.emit_b);
        if (!sampled_diffuse && max_comp3(emit) > 0.0f) {
            float share = glossy < 0.0f ? 1.0f : glossy / (glossy + lamp_pdf(tris, set, from.orig, from.dir, hit));
            f3 seen = scale3(mul3(throughput, emit), share);
            radiance = add3(radiance, seen_light(scattered ? clamp_max3(seen, BRIGHTEST) : seen, bounce));
        }
        float asked_glossy = glossy;
        bool asked_diffuse = sampled_diffuse;
        glossy = -1.0f;
        sampled_diffuse = false;
        float ndv = clampf(dot3(hit.normal, v), 1e-5f, 1.0f);
        Gloss gloss = gloss_of(mat, albedo, ndv);
        if (scattered) {
            gloss.roughness = fmaxf(gloss.roughness, p.blur_glossy);
            gloss.coat_roughness = fmaxf(gloss.coat_roughness, p.blur_glossy);
        }
        // What is not clear in glass asks the lamps too, or each one it finds by chance leaves a white speck.
        bool direct = mat.transmission < 0.9995f;
        if (direct) {
            f3 dir_l = direct_lighting(nodes, node_count, tris, mats, set, p, hit, mat, albedo, v, &gloss, rng);
            radiance = add3(radiance, seen_light(mul3(throughput, scattered ? clamp_max3(dir_l, BRIGHTEST) : dir_l), bounce));
        }
        if (bounce >= p.max_bounces) break;

        float r = gloss.roughness;
        f3 next_dir;
        f3 weight;
        bool is_trans = false;

        if (mat.transmission > 0.01f && rng_next(rng) < mat.transmission) {
            float eta = hit.front_face ? (1.0f / mat.ior) : mat.ior;
            f3 h = r > 0.04f ? sample_ggx_half(hit.normal, r, rng) : hit.normal;
            float cos_i = clampf(dot3(v, h), 0.0f, 1.0f);
            if (rng_next(rng) < fresnel_dielectric(cos_i, mat.ior)) {
                next_dir = norm3(reflect3(ray.dir, h));
                weight = splat3(1.0f);
            } else if (refract_vec(ray.dir, h, eta, next_dir)) {
                weight = albedo;
                is_trans = true;
            } else {
                next_dir = norm3(reflect3(ray.dir, h));
                weight = splat3(1.0f);
            }
        } else {
            // A lamp's shadow ray covered its highlight here: this ray shares it, by how likely it was.
            if (gloss.coat > 0.0f && rng_next(rng) < gloss.coat) {
                f3 h = sample_ggx_half(hit.normal, gloss.coat_roughness, rng);
                next_dir = norm3(reflect3(ray.dir, h));
                if (dot3(next_dir, hit.normal) <= 0.0f) break;
                if (direct) glossy = opaque_part(mat) * gloss.coat * ggx_pdf(hit.normal, v, next_dir, gloss.coat_roughness);
                weight = splat3(1.0f);
            } else if (rng_next(rng) < gloss.base) {
                f3 h = sample_ggx_half(hit.normal, gloss.roughness, rng);
                next_dir = norm3(reflect3(ray.dir, h));
                if (dot3(next_dir, hit.normal) <= 0.0f) break;
                if (direct) glossy = opaque_part(mat) * (1.0f - gloss.coat) * gloss.base * ggx_pdf(hit.normal, v, next_dir, gloss.roughness);
                weight = scale3(fresnel_schlick(fmaxf(1e-5f, dot3(v, h)), gloss.f0), 1.0f / gloss.base);
            } else {
                sampled_diffuse = direct;
                scattered = true;
                Onb basis = make_onb(hit.normal);
                next_dir = norm3(onb_world(basis, sample_cosine_hemi(rng)));
                weight = scale3(albedo, (1.0f - mat.metallic) / (1.0f - gloss.base));
            }
        }

        throughput = clamp_max3(mul3(throughput, weight), 8.0f);
        if (bounce >= 2) {
            float rr = clampf(max_comp3(throughput), 0.08f, 0.95f);
            if (rng_next(rng) > rr) break;
            throughput = scale3(throughput, 1.0f / rr);
        }
        f3 off_n = is_trans ? neg3(hit.geo_normal) : hit.geo_normal;
        ray = make_ray(add3(hit.point, scale3(off_n, 1e-3f)), next_dir);
        // A lamp behind clear glass has shone through it already.
        if (is_trans && mat.transmission >= CLEAR) {
            glossy = asked_glossy;
            sampled_diffuse = asked_diffuse;
        } else {
            from = ray;
        }
    }
    return (isfinite(radiance.x) && isfinite(radiance.y) && isfinite(radiance.z)) ? radiance : splat3(0.0f);
}

__device__ f3 trace_eevee(
    const GpuRenderParams& p,
    const GpuBvhNode* nodes, uint32_t node_count,
    const GpuTriangle* tris, const GpuMaterial* mats,
    LightSet set,
    Ray primary, uint64_t& rng
) {
    Hit hit;
    if (!bvh_intersect(nodes, node_count, tris, mats, primary, 1e-3f, 1e18f, hit)) {
        return sample_env(primary.dir, p, true);
    }
    const GpuMaterial mat = surface_at(mats, set.steps, hit);
    f3 albedo = surface_albedo(mat, hit.point);
    f3 v = neg3(primary.dir);
    f3 orig = add3(hit.point, scale3(hit.geo_normal, 1e-3f));

    f3 color = add3(
        mk3(mat.emit_r, mat.emit_g, mat.emit_b),
        direct_lighting(nodes, node_count, tris, mats, set, p, hit, mat, albedo, v, nullptr, rng)
    );

    Onb basis = make_onb(hit.normal);
    float ao_open = 0.0f;
    for (int k = 0; k < 4; ++k) {
        f3 d = norm3(onb_world(basis, sample_cosine_hemi(rng)));
        if (!bvh_occluded(nodes, node_count, tris, mats, make_ray(orig, d), 1e-3f, p.ao_radius)) {
            ao_open += 0.25f;
        }
    }
    float ao = 0.22f + 0.78f * ao_open;
    f3 env_amb = sample_env(hit.normal, p);
    color = add3(color, scale3(mul3(albedo, env_amb), (1.0f - mat.metallic) * (1.0f - mat.transmission) * ao * 0.55f));

    float refl_str = fmaxf(mat.metallic, fmaxf(mat.clearcoat * 0.6f, (1.0f - mat.roughness) * 0.35f));
    if (refl_str > 0.08f) {
        f3 rdir = norm3(reflect3(primary.dir, hit.normal));
        Ray rray = make_ray(orig, rdir);
        Hit rh;
        f3 rcol;
        if (bvh_intersect(nodes, node_count, tris, mats, rray, 1e-3f, 1e18f, rh)) {
            const GpuMaterial rmat = surface_at(mats, set.steps, rh);
            f3 ralb = surface_albedo(rmat, rh.point);
            f3 rd = direct_lighting(nodes, node_count, tris, mats, set, p, rh, rmat, ralb, neg3(rray.dir), nullptr, rng);
            f3 ra = scale3(mul3(ralb, sample_env(rh.normal, p)), 0.35f);
            rcol = add3(mk3(rmat.emit_r, rmat.emit_g, rmat.emit_b), add3(rd, ra));
        } else {
            rcol = sample_env(rdir, p);
        }
        float ndv = clampf(dot3(hit.normal, v), 0.0f, 1.0f);
        f3 f0 = lerp3(splat3(0.04f), albedo, mat.metallic);
        color = add3(color, scale3(mul3(rcol, fresnel_schlick(ndv, f0)), 1.0f - mat.roughness * 0.7f));
    }

    if (mat.transmission > 0.1f) {
        float eta = hit.front_face ? (1.0f / mat.ior) : mat.ior;
        f3 tdir;
        if (!refract_vec(primary.dir, hit.normal, eta, tdir)) {
            tdir = norm3(reflect3(primary.dir, hit.normal));
        }
        Ray tray = make_ray(sub3(hit.point, scale3(hit.geo_normal, 1e-3f)), tdir);
        Hit th;
        f3 behind;
        if (bvh_intersect(nodes, node_count, tris, mats, tray, 1e-3f, 1e18f, th)) {
            const GpuMaterial tmat = surface_at(mats, set.steps, th);
            f3 talb = surface_albedo(tmat, th.point);
            f3 td = direct_lighting(nodes, node_count, tris, mats, set, p, th, tmat, talb, neg3(tray.dir), nullptr, rng);
            f3 ta = scale3(mul3(talb, sample_env(th.normal, p)), 0.45f);
            behind = add3(mk3(tmat.emit_r, tmat.emit_g, tmat.emit_b), add3(td, ta));
        } else {
            behind = sample_env(tdir, p);
        }
        color = add3(color, scale3(mul3(behind, albedo), mat.transmission));
    }
    return (isfinite(color.x) && isfinite(color.y) && isfinite(color.z)) ? color : splat3(0.0f);
}

__device__ __forceinline__ uint8_t to_srgb_u8(float x, float threshold) {
    float v = fmaxf(0.0f, x);
    float mapped = clampf((v * (2.51f * v + 0.03f)) / (v * (2.43f * v + 0.59f) + 0.14f), 0.0f, 1.0f);
    float s = mapped <= 0.0031308f ? 12.92f * mapped : (1.055f * powf(mapped, 1.0f / 2.4f) - 0.055f);
    return (uint8_t)clampf(s * 255.0f + threshold, 0.0f, 255.0f);
}

__device__ __forceinline__ float brightness(f3 c) { return dot3(c, mk3(0.2126f, 0.7152f, 0.0722f)); }

// Where in and about a pixel a sample goes. Keep in sync with soft_offset in lib.rs.
__device__ float soft_offset(uint64_t& rng) {
    for (int i = 0; i < 16; ++i) {
        float u = rng_next(rng);
        float a = TAU_F * u;
        float window = 0.35875f - 0.48829f * cosf(a) + 0.14128f * cosf(2.0f * a) - 0.01168f * cosf(3.0f * a);
        if (rng_next(rng) < window) return 0.5f + 1.5f * (u - 0.5f);
    }
    return 0.5f;
}

__device__ __forceinline__ uint64_t pixel_seed(uint32_t x, uint32_t y) {
    return ((uint64_t)y * 1973ULL + (uint64_t)x * 9277ULL + 26699ULL) * 6364136223846793005ULL + 1ULL;
}

__device__ Ray camera_ray(const GpuRenderParams& p, float px, float py) {
    float sx = (2.0f * px * (1.0f / (float)p.width) - 1.0f) * p.half_w;
    float sy = (1.0f - 2.0f * py * (1.0f / (float)p.height)) * p.half_h;
    f3 dir = add3(mk3(p.fwd_x, p.fwd_y, p.fwd_z), add3(scale3(mk3(p.right_x, p.right_y, p.right_z), sx), scale3(mk3(p.up_x, p.up_y, p.up_z), sy)));
    return make_ray(mk3(p.eye_x, p.eye_y, p.eye_z), norm3(dir));
}

// The samples of one pixel, added up, with the squares of their brightness.
__device__ f3 sample_pixel(
    const GpuRenderParams& p, const GpuBvhNode* nodes, uint32_t node_count,
    const GpuTriangle* tris, const GpuMaterial* mats, LightSet set, uint32_t x, uint32_t y, float& squares
) {
    uint64_t rng = rng_seed(pixel_seed(x, y) ^ ((uint64_t)p.first * 0x9E3779B97F4A7C15ULL));
    uint32_t samples = p.samples > 0 ? p.samples : 1;
    bool soft = (samples > 1 || p.first > 0) && !p.centred;
    f3 acc = splat3(0.0f);
    squares = 0.0f;
    for (uint32_t s = 0; s < samples; ++s) {
        float jx = soft ? soft_offset(rng) : 0.5f;
        float jy = soft ? soft_offset(rng) : 0.5f;
        Ray ray = camera_ray(p, (float)x + jx, (float)y + jy);
        if (p.lens_radius > 1e-6f) {
            f3 focus_pt = add3(ray.orig, scale3(ray.dir, p.focus_dist));
            float dx, dy;
            sample_disk(rng, dx, dy);
            f3 orig = add3(ray.orig, add3(scale3(mk3(p.right_x, p.right_y, p.right_z), dx * p.lens_radius), scale3(mk3(p.up_x, p.up_y, p.up_z), dy * p.lens_radius)));
            ray = make_ray(orig, sub3(focus_pt, orig));
        }
        f3 col = (p.engine == 0)
            ? trace_cycles(p, nodes, node_count, tris, mats, set, ray, rng)
            : trace_eevee(p, nodes, node_count, tris, mats, set, ray, rng);
        acc = add3(acc, col);
        float bright = brightness(col);
        squares += bright * bright;
    }
    return acc;
}

__global__ void render_kernel(
    GpuRenderParams p,
    const GpuBvhNode* nodes, uint32_t node_count,
    const GpuTriangle* tris,
    const GpuMaterial* mats,
    LightSet set,
    uint8_t* out_rgb, // one of the two: finished pixels,
    float* out_linear // or linear light and its grain, for Denoise
) {
    uint32_t x = blockIdx.x * blockDim.x + threadIdx.x;
    uint32_t y = blockIdx.y * blockDim.y + threadIdx.y;
    if (x >= p.width || y >= p.height) return;

    uint64_t seed = pixel_seed(x, y);
    uint32_t samples = p.samples > 0 ? p.samples : 1;
    float squares;
    f3 acc = sample_pixel(p, nodes, node_count, tris, mats, set, x, y, squares);

    f3 exposed = scale3(acc, p.exposure / (float)samples);
    size_t pixel = (size_t)y * (size_t)p.width + (size_t)x;
    if (out_linear) {
        // The variance of the mean, from how much the samples differ.
        float mean = brightness(exposed);
        float grain = fmaxf(0.0f, squares * p.exposure * p.exposure / (float)samples - mean * mean) / fmaxf(1.0f, (float)samples - 1.0f);
        out_linear[pixel * 4 + 0] = exposed.x;
        out_linear[pixel * 4 + 1] = exposed.y;
        out_linear[pixel * 4 + 2] = exposed.z;
        out_linear[pixel * 4 + 3] = grain;
        return;
    }
    size_t idx = pixel * 3;
    float threshold = ((float)(rng_seed(seed) >> 48) + 0.5f) / 65536.0f;
    out_rgb[idx + 0] = to_srgb_u8(exposed.x, threshold);
    out_rgb[idx + 1] = to_srgb_u8(exposed.y, threshold);
    out_rgb[idx + 2] = to_srgb_u8(exposed.z, threshold);
}

// ---------------- Exported C-ABI ----------------

LIME_EXPORT int32_t lime_cuda_available(void) {
    int count = 0;
    cudaError_t err = cudaGetDeviceCount(&count);
    return (err == cudaSuccess && count > 0) ? 1 : 0;
}

// The Rust one-shot and Live paths both use this resident-scene API.
// Version the changed signatures so an old app cannot upload incompatible structs.

struct ResidentCudaScene {
    GpuBvhNode* d_nodes;
    uint32_t node_count;
    GpuTriangle* d_tris;
    uint32_t tri_count;
    GpuMaterial* d_mats;
    uint32_t mat_count;
    GpuLight* d_lights;
    uint32_t light_count;
    GpuEmitterFace* d_faces;
    float* d_steps;
    void* d_out;
    size_t out_cap;
    // Live: at rest, and while the camera moves.
    struct LiveView* live[2];
};

static void drop_live(ResidentCudaScene* s);

LIME_EXPORT void* lime_cuda_scene_create_v4(
    const GpuBvhNode* nodes, uint64_t node_count,
    const GpuTriangle* tris, uint64_t tri_count,
    const GpuMaterial* mats, uint64_t mat_count,
    const GpuLight* lights, uint64_t light_count,
    const GpuEmitterFace* faces, uint64_t face_count,
    const float* steps, uint64_t step_floats
) {
    if (lime_cuda_available() == 0) return nullptr;
    ResidentCudaScene* s = new ResidentCudaScene();
    s->d_nodes = nullptr;
    s->node_count = (uint32_t)node_count;
    s->d_tris = nullptr;
    s->tri_count = (uint32_t)tri_count;
    s->d_mats = nullptr;
    s->mat_count = (uint32_t)mat_count;
    s->d_lights = nullptr;
    s->light_count = (uint32_t)light_count;
    s->d_faces = nullptr;
    s->d_steps = nullptr;
    s->d_out = nullptr;
    s->out_cap = 0;
    s->live[0] = s->live[1] = nullptr;

    size_t nodes_sz = (size_t)node_count * sizeof(GpuBvhNode);
    size_t tris_sz = (size_t)tri_count * sizeof(GpuTriangle);
    size_t mats_sz = (size_t)mat_count * sizeof(GpuMaterial);
    size_t lights_sz = (size_t)light_count * sizeof(GpuLight);
    size_t faces_sz = (size_t)face_count * sizeof(GpuEmitterFace);
    size_t steps_sz = (size_t)step_floats * sizeof(float);

    bool ok = true;
    if (nodes_sz > 0) ok = ok && (cudaMalloc(&s->d_nodes, nodes_sz) == cudaSuccess) && (cudaMemcpy(s->d_nodes, nodes, nodes_sz, cudaMemcpyHostToDevice) == cudaSuccess);
    if (tris_sz > 0) ok = ok && (cudaMalloc(&s->d_tris, tris_sz) == cudaSuccess) && (cudaMemcpy(s->d_tris, tris, tris_sz, cudaMemcpyHostToDevice) == cudaSuccess);
    if (mats_sz > 0) ok = ok && (cudaMalloc(&s->d_mats, mats_sz) == cudaSuccess) && (cudaMemcpy(s->d_mats, mats, mats_sz, cudaMemcpyHostToDevice) == cudaSuccess);
    if (lights_sz > 0) ok = ok && (cudaMalloc(&s->d_lights, lights_sz) == cudaSuccess) && (cudaMemcpy(s->d_lights, lights, lights_sz, cudaMemcpyHostToDevice) == cudaSuccess);
    if (faces_sz > 0) ok = ok && (cudaMalloc(&s->d_faces, faces_sz) == cudaSuccess) && (cudaMemcpy(s->d_faces, faces, faces_sz, cudaMemcpyHostToDevice) == cudaSuccess);
    if (steps_sz > 0) ok = ok && (cudaMalloc(&s->d_steps, steps_sz) == cudaSuccess) && (cudaMemcpy(s->d_steps, steps, steps_sz, cudaMemcpyHostToDevice) == cudaSuccess);

    if (!ok) {
        if (s->d_nodes) cudaFree(s->d_nodes);
        if (s->d_tris) cudaFree(s->d_tris);
        if (s->d_mats) cudaFree(s->d_mats);
        if (s->d_lights) cudaFree(s->d_lights);
        if (s->d_faces) cudaFree(s->d_faces);
        if (s->d_steps) cudaFree(s->d_steps);
        delete s;
        return nullptr;
    }
    return (void*)s;
}

static int32_t render_scene(void* handle, const GpuRenderParams* params, void* out, size_t pixel_size, bool linear) {
    if (!handle || !params || !out || params->width == 0 || params->height == 0) return -1;
    ResidentCudaScene* s = (ResidentCudaScene*)handle;
    size_t size = (size_t)params->width * (size_t)params->height * pixel_size;
    if (size > s->out_cap) {
        if (s->d_out) cudaFree(s->d_out);
        s->d_out = nullptr;
        s->out_cap = 0;
        if (cudaMalloc(&s->d_out, size) != cudaSuccess) return -7;
        s->out_cap = size;
    }
    dim3 block(16, 16);
    dim3 grid((params->width + block.x - 1) / block.x, (params->height + block.y - 1) / block.y);
    render_kernel<<<grid, block>>>(
        *params, s->d_nodes, s->node_count, s->d_tris, s->d_mats,
        LightSet{s->d_lights, s->light_count, s->d_faces, s->d_steps},
        linear ? nullptr : (uint8_t*)s->d_out, linear ? (float*)s->d_out : nullptr
    );
    if (cudaGetLastError() != cudaSuccess) return -12;
    if (cudaDeviceSynchronize() != cudaSuccess) return -13;
    if (cudaMemcpy(out, s->d_out, size, cudaMemcpyDeviceToHost) != cudaSuccess) return -14;
    return 0;
}

LIME_EXPORT int32_t lime_cuda_scene_render_v3(void* handle, const GpuRenderParams* params, uint8_t* out_rgb) {
    return render_scene(handle, params, out_rgb, 3, false);
}

// Four floats a pixel: exposed linear light, and the variance of its brightness.
LIME_EXPORT int32_t lime_cuda_scene_linear_v2(void* handle, const GpuRenderParams* params, float* out_linear) {
    return render_scene(handle, params, out_linear, 4 * sizeof(float), true);
}

LIME_EXPORT void lime_cuda_scene_destroy(void* handle) {
    if (!handle) return;
    ResidentCudaScene* s = (ResidentCudaScene*)handle;
    if (s->d_nodes) cudaFree(s->d_nodes);
    if (s->d_tris) cudaFree(s->d_tris);
    if (s->d_mats) cudaFree(s->d_mats);
    if (s->d_lights) cudaFree(s->d_lights);
    if (s->d_faces) cudaFree(s->d_faces);
    if (s->d_steps) cudaFree(s->d_steps);
    if (s->d_out) cudaFree(s->d_out);
    drop_live(s);
    delete s;
}

#include "live_optix.cuh"
