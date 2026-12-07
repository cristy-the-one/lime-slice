// Consolidated integration-test binary for lime-slice-core (CI C3).
// All 70 integration test modules run in one compiled binary instead of 70 separate
// opt-level=2 binaries, cutting ~700 CPU-s (~3 min wall-clock) of test compile/link time.

#[path = "suite/adhesion.rs"]
mod adhesion;
#[path = "suite/arc_fit.rs"]
mod arc_fit;
#[path = "suite/belt_anchors.rs"]
mod belt_anchors;
#[path = "suite/belt_paint_stages.rs"]
mod belt_paint_stages;
#[path = "suite/belt_part_frame.rs"]
mod belt_part_frame;
#[path = "suite/belt_preview.rs"]
mod belt_preview;
#[path = "suite/belt_slice.rs"]
mod belt_slice;
#[path = "suite/belt_support_edits.rs"]
mod belt_support_edits;
#[path = "suite/bridge_tune.rs"]
mod bridge_tune;
#[path = "suite/cartesian_lock.rs"]
mod cartesian_lock;
#[path = "suite/combined_infill.rs"]
mod combined_infill;
#[path = "suite/disk_kept.rs"]
mod disk_kept;
#[path = "suite/e2e_fixtures.rs"]
mod e2e_fixtures;
#[path = "suite/early_preview.rs"]
mod early_preview;
#[path = "suite/estimate_matches_klipper.rs"]
mod estimate_matches_klipper;
#[path = "suite/fan.rs"]
mod fan;
#[path = "suite/firmware_arcs.rs"]
mod firmware_arcs;
#[path = "suite/firmware_arcs_kept.rs"]
mod firmware_arcs_kept;
#[path = "suite/flow.rs"]
mod flow;
#[path = "suite/fuzzy_skin.rs"]
mod fuzzy_skin;
#[path = "suite/gentle_supports.rs"]
mod gentle_supports;
#[path = "suite/hole_regression.rs"]
mod hole_regression;
#[path = "suite/infill_density.rs"]
mod infill_density;
#[path = "suite/ironing.rs"]
mod ironing;
#[path = "suite/ironing_replan.rs"]
mod ironing_replan;
#[path = "suite/layer_actions.rs"]
mod layer_actions;
#[path = "suite/local_edit_reuse.rs"]
mod local_edit_reuse;
#[path = "suite/many_layers.rs"]
mod many_layers;
#[path = "suite/mesh_refs.rs"]
mod mesh_refs;
#[path = "suite/min_layer_time.rs"]
mod min_layer_time;
#[path = "suite/modifier_stages.rs"]
mod modifier_stages;
#[path = "suite/modifiers.rs"]
mod modifiers;
#[path = "suite/object_overrides.rs"]
mod object_overrides;
#[path = "suite/open_air_travel.rs"]
mod open_air_travel;
#[path = "suite/part_frame.rs"]
mod part_frame;
#[path = "suite/part_hold.rs"]
mod part_hold;
#[path = "suite/partial_replan.rs"]
mod partial_replan;
#[path = "suite/pipeline_profile.rs"]
mod pipeline_profile;
#[path = "suite/plate.rs"]
mod plate;
#[path = "suite/plate_moves.rs"]
mod plate_moves;
#[path = "suite/plate_supports.rs"]
mod plate_supports;
#[path = "suite/plate_trees.rs"]
mod plate_trees;
#[path = "suite/preview_patch.rs"]
mod preview_patch;
#[path = "suite/printer_speeds.rs"]
mod printer_speeds;
#[path = "suite/region_skin.rs"]
mod region_skin;
#[path = "suite/reinforcement.rs"]
mod reinforcement;
#[path = "suite/reinforcement_stages.rs"]
mod reinforcement_stages;
#[path = "suite/retract.rs"]
mod retract;
#[path = "suite/seam.rs"]
mod seam;
#[path = "suite/seam_paint.rs"]
mod seam_paint;
#[path = "suite/sequential.rs"]
mod sequential;
#[path = "suite/short_bridges.rs"]
mod short_bridges;
#[path = "suite/slice_beads.rs"]
mod slice_beads;
#[path = "suite/slice_cache.rs"]
mod slice_cache;
#[path = "suite/slice_cube.rs"]
mod slice_cube;
#[path = "suite/slice_progress.rs"]
mod slice_progress;
#[path = "suite/solid_infill_speed.rs"]
mod solid_infill_speed;
#[path = "suite/speed_cap_stages.rs"]
mod speed_cap_stages;
#[path = "suite/staged_cache.rs"]
mod staged_cache;
#[path = "suite/step_backend.rs"]
mod step_backend;
#[path = "suite/step_load.rs"]
mod step_load;
#[path = "suite/support_edit_reuse.rs"]
mod support_edit_reuse;
#[path = "suite/support_edits.rs"]
mod support_edits;
#[path = "suite/support_interface.rs"]
mod support_interface;
#[path = "suite/support_paint.rs"]
mod support_paint;
#[path = "suite/support_paint_stages.rs"]
mod support_paint_stages;
#[path = "suite/support_stability.rs"]
mod support_stability;
#[path = "suite/surface_pattern.rs"]
mod surface_pattern;
#[path = "suite/tree_foot.rs"]
mod tree_foot;
#[path = "suite/xy_comp.rs"]
mod xy_comp;
