//! Lime Slice core: mesh in, strategy-blended FDM toolpaths and G-code out.

mod adaptive;
mod audit;
mod belt;
mod calibrate;
mod cancel;
mod gcode;
pub mod gcode_skeleton;
mod gcode_time;
mod gyroid;
mod index;
mod lightning;
mod inner_prof;
mod load;
mod mesh;
mod meshes;
mod modifiers;
mod poly;
mod progress;
mod reinforcement;
mod slice;
mod reply_parts;
mod skp;
mod skp_job;
mod slice_cache;
mod step;
mod strategy;
mod support;
mod toolpath;

pub use audit::{
    audit_slice, HoldPatch, PartHold, SliceAudit, Stand, SupportColumn, SupportOnlyLayer,
    SupportStability, SHORT_LAYER_S, SLENDER_LIMIT,
};
pub use calibrate::{
    calibration_json, flow_from_request, flow_tower, pressure_advance_from_request, pressure_advance_tower,
    retract_from_request, retract_tower, temperature_from_request, temperature_tower, FlowBand,
    FlowCalib, FlowCalibOutput, FlowCalibRequest, PaBand, PaCalib, PaCalibOutput, PaCalibRequest,
    PaFirmware, RetractBand, RetractCalib, RetractCalibOutput, RetractCalibRequest, TempBand,
    TempCalib, TempCalibOutput, TempCalibRequest,
};
pub use cancel::{cancel_all, Job};
pub use gcode::{Bead, GcodeText};
pub use gcode_time::estimate_gcode_seconds;
pub use toolpath::PathKind;
pub use inner_prof::{
    enabled as inner_profile_on, report as inner_profile, reset as reset_inner_profile,
    set_enabled as set_inner_profile,
};
pub use load::{
    load_mesh, load_slice_mesh, load_slice_mesh_tol, mesh_preview, mesh_preview_tol, MeshPreview,
};
pub use mesh::Mesh;
pub use meshes::{mesh_id, PayloadError, HELD_BYTES};
pub use progress::{fraction, Progress, Stage, Status, Watch};
pub use reinforcement::Region;
pub use slice::{
    contour_times, keep_support_bases, outline_tolerance_mm, pareto_estimates, pareto_request,
    slice_configured,
    slice_beads, slice_configured_watched, slice_request, slice_request_watched,
    slice_with_baseline,
    BeadLayer, BeltCopies, BlendScore, CompareEstimate, EditOutcomeView, FeatureEstimate, HeightRangeSpec,
    ModifierVolumeSpec, PaintDiskSpec, ParetoPoint, PreviewLayer, PrintEstimate, RigidPose,
    SiteSpec,     AdhesionType, LayerAction, LayerActionKind, SliceRequest, SliceResponse, SliceSettings, SlicedBeads, SupportEditSpec,
    SurfacePattern, VelocityCap, VolumeKind,
};
pub use reply_parts::{take_reply_part, PART_BYTES};
pub use skp::{
    load_skp, SkpError, SkpImport, SkpLeftOut, SkpOptions, SkpPart, SkpProgress, SKP_PART_LIMIT,
    SKP_TRIANGLE_LIMIT,
};
pub use skp_job::{skp_job_cancel, skp_job_poll, skp_job_start, SKP_JOB_KEEP};
pub use slice_cache::{slice_payload, slice_payload_watched, SliceCache};
pub use step::{
    load_step, load_step_timed, resolve_step_tolerance, set_step_mesher, StepMesher, StepTimings, STEP_TOLERANCE_DEFAULT_MM,
    STEP_TOLERANCE_MAX_MM, STEP_TOLERANCE_MIN_MM,
};
pub use strategy::{
    strategy_card, Axis, BlendMode, Firmware, FuzzySkin, Gyroid3d, Ironing, PrinterProfile,
    PrinterSpeeds,
    ScarfSeam, SeamPlacement, StrategyCard, StrategyId, ZHopMode,
};
pub use support::edit::{EditStatus, SupportEdit, TipSite};
pub use support::paint::{PaintDisk, PaintKind, PaintTally};
pub use support::skeleton::SupportSkeleton;
pub use support::{CoverageGap, InAir, SupportSource, SupportStyle, TiltedGap};
