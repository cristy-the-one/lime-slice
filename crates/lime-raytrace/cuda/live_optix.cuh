// Live RT on an RTX card: samples add up on the card, and NVIDIA's OptiX denoiser, which the graphics driver brings, makes
// a picture of them. While the camera moves it also doubles each side (one pixel in four is traced) and holds the frames
// together by where each point was before, on a part that moved too. Built only with LIME_OPTIX and NVIDIA's OptiX headers; nothing of NVIDIA's is
// shipped. Without it, and on other cards, src/live.rs adds the samples up and Lime's own filter cleans them.

#ifdef LIME_OPTIX
#include <optix.h>
#include <optix_function_table_definition.h>
#include <optix_stubs.h>
#endif

struct LiveFrame {
    uint32_t start;    // forget the samples so far
    uint32_t moving;   // the camera moves: trace one pixel in four, and use the frame before
    uint32_t quiet;    // only add the samples
    float blend;       // how much of the noisy picture to leave, 0 to 1
    uint32_t width, height; // out: the picture's size
};

struct LiveView {
    uint32_t width, height, samples;
    float4 *sum, *color, *albedo, *normal;
    float2* flow;
    float4* shown[2];
    uchar4* rgba;
    void* guide[2];
    uint32_t current;
    bool has_before;
    GpuRenderParams before;
    // The parts as they stood in the frame before.
    GpuPart* was;
    uint32_t was_count;
#ifdef LIME_OPTIX
    OptixDenoiser denoiser;
    void *state, *scratch;
    OptixDenoiserSizes sizes;
#endif
};

// Where a point of the scene stood in a picture, in pixels.
__device__ __forceinline__ float2 place_in(const GpuRenderParams& p, f3 d) {
    float z = fmaxf(1e-6f, dot3(d, mk3(p.fwd_x, p.fwd_y, p.fwd_z)));
    float sx = dot3(d, mk3(p.right_x, p.right_y, p.right_z)) / (z * p.half_w);
    float sy = dot3(d, mk3(p.up_x, p.up_y, p.up_z)) / (z * p.half_h);
    return make_float2((sx + 1.0f) * 0.5f * (float)p.width, (1.0f - sy) * 0.5f * (float)p.height);
}

__global__ void live_trace(
    GpuRenderParams p, Scene s,
    bool start, uint32_t taken, float4* sum, float4* color
) {
    uint32_t x = blockIdx.x * blockDim.x + threadIdx.x, y = blockIdx.y * blockDim.y + threadIdx.y;
    if (x >= p.width || y >= p.height) return;
    size_t i = (size_t)y * p.width + x;
    float squares;
    f3 acc = sample_pixel(p, s, x, y, squares);
    float4 all = start ? make_float4(0.0f, 0.0f, 0.0f, 0.0f) : sum[i];
    all.x += acc.x; all.y += acc.y; all.z += acc.z;
    sum[i] = all;
    float k = p.exposure / (float)taken;
    color[i] = make_float4(all.x * k, all.y * k, all.z * k, 1.0f);
}

// What the denoiser goes by: the colour and direction of the surface seen, and how far it moved since the frame before.
__global__ void live_guides(
    GpuRenderParams p, GpuRenderParams before, Scene s, const GpuPart* was,
    float4* albedo, float4* normal, float2* flow
) {
    uint32_t x = blockIdx.x * blockDim.x + threadIdx.x, y = blockIdx.y * blockDim.y + threadIdx.y;
    if (x >= p.width || y >= p.height) return;
    size_t i = (size_t)y * p.width + x;
    Ray ray = camera_ray(p, (float)x + 0.5f, (float)y + 0.5f);
    Hit hit;
    f3 base = splat3(0.0f), facing = splat3(0.0f), point = scale3(ray.dir, 1e6f);
    if (scene_hit(s, ray, 1e-3f, 1e18f, hit)) {
        const GpuMaterial mat = surface_at(s, hit);
        f3 glow = mk3(mat.emit_r, mat.emit_g, mat.emit_b);
        base = max_comp3(glow) > 0.0f ? clamp_max3(glow, 1.0f) : lerp3(surface_albedo(mat, hit.point), splat3(1.0f), mat.transmission);
        facing = hit.normal;
        point = was ? carry3(was[hit.part].out, carry3(s.parts[hit.part].back, hit.point)) : hit.point;
        point = sub3(point, mk3(before.eye_x, before.eye_y, before.eye_z));
    }
    albedo[i] = make_float4(base.x, base.y, base.z, 1.0f);
    normal[i] = make_float4(facing.x, facing.y, facing.z, 0.0f);
    float2 seen = place_in(before, point);
    flow[i] = make_float2((float)x + 0.5f - seen.x, (float)y + 0.5f - seen.y);
}

__global__ void live_develop(const float4* linear, uchar4* out, uint32_t width, uint32_t height) {
    uint32_t x = blockIdx.x * blockDim.x + threadIdx.x, y = blockIdx.y * blockDim.y + threadIdx.y;
    if (x >= width || y >= height) return;
    size_t i = (size_t)y * width + x;
    float threshold = ((float)(rng_seed(pixel_seed(x, y)) >> 48) + 0.5f) / 65536.0f;
    out[i] = make_uchar4(to_srgb_u8(linear[i].x, threshold), to_srgb_u8(linear[i].y, threshold), to_srgb_u8(linear[i].z, threshold), 255);
}

static void free_view(LiveView* v) {
    void* held[] = {v->sum, v->color, v->albedo, v->normal, v->flow, v->shown[0], v->shown[1], v->rgba, v->guide[0], v->guide[1], v->was};
    for (void* one : held) if (one) cudaFree(one);
#ifdef LIME_OPTIX
    if (v->denoiser) optixDenoiserDestroy(v->denoiser);
    if (v->state) cudaFree(v->state);
    if (v->scratch) cudaFree(v->scratch);
#endif
    *v = LiveView{};
}

static void drop_live(ResidentCudaScene* s) {
    for (LiveView*& view : s->live) {
        if (!view) continue;
        free_view(view);
        delete view;
        view = nullptr;
    }
}

// A scene that changed goes on with the picture of the one before.
LIME_EXPORT void lime_cuda_scene_go_on(void* next, void* before) {
    for (int i = 0; i < 2; i++) {
        LiveView* view = ((ResidentCudaScene*)before)->live[i];
        ((ResidentCudaScene*)before)->live[i] = ((ResidentCudaScene*)next)->live[i];
        ((ResidentCudaScene*)next)->live[i] = view;
    }
}

#ifdef LIME_OPTIX
// Where the parts stand now, for the frame after this one. Without the memory for it a part that moves smears.
static void remember(LiveView* v, const ResidentCudaScene* s) {
    size_t size = s->part_count * sizeof(GpuPart);
    if (v->was_count != s->part_count) {
        if (v->was) cudaFree(v->was);
        v->was = nullptr;
        v->was_count = cudaMalloc((void**)&v->was, size) == cudaSuccess ? s->part_count : 0;
    }
    if (v->was_count) cudaMemcpy(v->was, s->scene.parts, size, cudaMemcpyDeviceToDevice);
}

// The one context of the process, or null where the card or its driver has no OptiX for these headers.
static OptixDeviceContext optix_context() {
    static OptixDeviceContext context = []() -> OptixDeviceContext {
        OptixDeviceContext made = nullptr;
        if (lime_cuda_available() == 0 || cudaSetDevice(0) != cudaSuccess || cudaFree(nullptr) != cudaSuccess) return nullptr;
        if (optixInit() != OPTIX_SUCCESS) return nullptr;
        OptixDeviceContextOptions options = {};
        return optixDeviceContextCreate(0, &options, &made) == OPTIX_SUCCESS ? made : nullptr;
    }();
    return context;
}

static OptixImage2D picture(const void* data, uint32_t width, uint32_t height, uint32_t size, OptixPixelFormat format) {
    return OptixImage2D{(CUdeviceptr)data, width, height, width * size, size, format};
}

// The buffers and the denoiser for pictures of this size.
static bool prepare(LiveView* v, uint32_t width, uint32_t height, bool moving) {
    if (v->denoiser && v->width == width && v->height == height) return true;
    free_view(v);
    v->width = width; v->height = height;
    uint32_t big = moving ? 2 : 1;
    size_t n = (size_t)width * height, m = n * big * big;
    OptixDenoiserOptions options = {};
    options.guideAlbedo = 1;
    options.guideNormal = 1;
    OptixDenoiserModelKind kind = moving ? OPTIX_DENOISER_MODEL_KIND_TEMPORAL_UPSCALE2X : OPTIX_DENOISER_MODEL_KIND_AOV;
    if (optixDenoiserCreate(optix_context(), kind, &options, &v->denoiser) != OPTIX_SUCCESS) { v->denoiser = nullptr; return false; }
    if (optixDenoiserComputeMemoryResources(v->denoiser, width * big, height * big, &v->sizes) != OPTIX_SUCCESS) return false;
    auto take = [](auto** to, size_t bytes) { return cudaMalloc((void**)to, bytes) == cudaSuccess; };
    bool ok = take(&v->sum, n * sizeof(float4)) && take(&v->color, n * sizeof(float4))
        && take(&v->albedo, n * sizeof(float4)) && take(&v->normal, n * sizeof(float4)) && take(&v->flow, n * sizeof(float2))
        && take(&v->shown[0], m * sizeof(float4)) && take(&v->rgba, m * sizeof(uchar4))
        && take(&v->state, v->sizes.stateSizeInBytes) && take(&v->scratch, v->sizes.withoutOverlapScratchSizeInBytes);
    if (ok && moving) {
        size_t guide = m * v->sizes.internalGuideLayerPixelSizeInBytes;
        ok = take(&v->shown[1], m * sizeof(float4)) && take(&v->guide[0], guide) && take(&v->guide[1], guide)
            && cudaMemset(v->guide[0], 0, guide) == cudaSuccess && cudaMemset(v->guide[1], 0, guide) == cudaSuccess;
    }
    return ok && optixDenoiserSetup(v->denoiser, 0, width, height, (CUdeviceptr)v->state, v->sizes.stateSizeInBytes,
        (CUdeviceptr)v->scratch, v->sizes.withoutOverlapScratchSizeInBytes) == OPTIX_SUCCESS;
}
#endif

LIME_EXPORT int32_t lime_cuda_optix(void) {
#ifdef LIME_OPTIX
    return optix_context() ? 1 : 0;
#else
    return 0;
#endif
}

// One frame of Live, finished: 4 bytes a pixel in `out`, which holds `capacity` bytes.
LIME_EXPORT int32_t lime_cuda_scene_live(void* handle, const GpuRenderParams* params, LiveFrame* frame, uint8_t* out, uint64_t capacity) {
#ifdef LIME_OPTIX
    if (!handle || !params || !frame || !out || params->width == 0 || params->height == 0) return -1;
    if (!optix_context() || cudaSetDevice(0) != cudaSuccess) return -2;
    ResidentCudaScene* s = (ResidentCudaScene*)handle;
    GpuRenderParams p = *params;
    bool moving = frame->moving != 0;
    LiveView*& view = s->live[moving];
    if (!view) view = new LiveView();
    LiveView* v = view;
    if (!prepare(v, p.width, p.height, moving)) { drop_live(s); return -7; }
    bool start = frame->start != 0 || v->samples == 0;
    uint32_t big = moving ? 2 : 1, w = p.width * big, h = p.height * big;
    if (!frame->quiet && (uint64_t)w * h * 4 > capacity) return -3;
    v->samples = (start ? 0 : v->samples) + (p.samples > 0 ? p.samples : 1);
    dim3 block(16, 16);
    auto grid = [&](uint32_t gw, uint32_t gh) { return dim3((gw + block.x - 1) / block.x, (gh + block.y - 1) / block.y); };
    live_trace<<<grid(p.width, p.height), block>>>(p, s->scene, start, v->samples, v->sum, v->color);
    if (start) {
        live_guides<<<grid(p.width, p.height), block>>>(p, v->has_before ? v->before : p, s->scene, v->was_count == s->part_count ? v->was : nullptr, v->albedo, v->normal, v->flow);
    }
    if (cudaGetLastError() != cudaSuccess) return -12;
    if (frame->quiet) {
        frame->width = frame->height = 0;
        return cudaDeviceSynchronize() == cudaSuccess ? 0 : -13;
    }

    uint32_t next = moving ? 1 - v->current : 0;
    OptixDenoiserParams how = {};
    how.blendFactor = frame->blend;
    how.temporalModeUsePreviousLayers = moving && v->has_before ? 1 : 0;
    OptixDenoiserGuideLayer guide = {};
    guide.albedo = picture(v->albedo, p.width, p.height, sizeof(float4), OPTIX_PIXEL_FORMAT_FLOAT4);
    guide.normal = picture(v->normal, p.width, p.height, sizeof(float4), OPTIX_PIXEL_FORMAT_FLOAT4);
    OptixDenoiserLayer layer = {};
    layer.input = picture(v->color, p.width, p.height, sizeof(float4), OPTIX_PIXEL_FORMAT_FLOAT4);
    layer.output = picture(v->shown[next], w, h, sizeof(float4), OPTIX_PIXEL_FORMAT_FLOAT4);
    if (moving) {
        uint32_t size = (uint32_t)v->sizes.internalGuideLayerPixelSizeInBytes;
        guide.flow = picture(v->flow, p.width, p.height, sizeof(float2), OPTIX_PIXEL_FORMAT_FLOAT2);
        guide.previousOutputInternalGuideLayer = picture(v->guide[v->current], w, h, size, OPTIX_PIXEL_FORMAT_INTERNAL_GUIDE_LAYER);
        guide.outputInternalGuideLayer = picture(v->guide[next], w, h, size, OPTIX_PIXEL_FORMAT_INTERNAL_GUIDE_LAYER);
        layer.previousOutput = v->has_before ? picture(v->shown[v->current], w, h, sizeof(float4), OPTIX_PIXEL_FORMAT_FLOAT4) : layer.output;
    }
    OptixResult done = optixDenoiserInvoke(v->denoiser, 0, &how, (CUdeviceptr)v->state, v->sizes.stateSizeInBytes, &guide, &layer, 1, 0, 0,
        (CUdeviceptr)v->scratch, v->sizes.withoutOverlapScratchSizeInBytes);
    if (done != OPTIX_SUCCESS) { fprintf(stderr, "OptiX denoiser: %s\n", optixGetErrorName(done)); drop_live(s); return -20; }
    live_develop<<<grid(w, h), block>>>(v->shown[next], v->rgba, w, h);
    if (cudaGetLastError() != cudaSuccess || cudaDeviceSynchronize() != cudaSuccess) return -13;
    if (cudaMemcpy(out, v->rgba, (size_t)w * h * 4, cudaMemcpyDeviceToHost) != cudaSuccess) return -14;
    v->current = next;
    v->before = p;
    if (moving) remember(v, s);
    v->has_before = true;
    frame->width = w;
    frame->height = h;
    return 0;
#else
    (void)handle; (void)params; (void)frame; (void)out; (void)capacity;
    return -2;
#endif
}
