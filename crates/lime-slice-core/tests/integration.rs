// Consolidated integration-test binary for lime-slice-core (CI C3).
//
// Rules (enforced by tools/ci/slice-suite.test.mjs):
// 1. Every .rs file in tests/suite/ must have a matching `mod <name>;` line here;
//    otherwise Cargo will not compile or run it.
// 2. No file in tests/suite/ may call `keep_support_bases` or `set_step_mesher`,
//    which mutate process-wide state and break parallel `cargo test`. Tests that
//    use those hooks stay as standalone binaries directly under tests/.

#[path = "suite/adhesion.rs"]
mod adhesion;
#[path = "suite/arc_fit.rs"]
mod arc_fit;
#[path = "suite/belt_anchors.rs"]
mod belt_anchors;
#[path = "suite/belt_contact.rs"]
mod belt_contact;
#[path = "suite/belt_slice.rs"]
mod belt_slice;
#[path = "suite/bridge_tune.rs"]
mod bridge_tune;
#[path = "suite/cartesian_lock.rs"]
mod cartesian_lock;
#[path = "suite/combined_infill.rs"]
mod combined_infill;
#[path = "suite/e2e_fixtures.rs"]
mod e2e_fixtures;
#[path = "suite/estimate_matches_klipper.rs"]
mod estimate_matches_klipper;
#[path = "suite/fan.rs"]
mod fan;
#[path = "suite/firmware_arcs.rs"]
mod firmware_arcs;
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
#[path = "suite/layer_actions.rs"]
mod layer_actions;
#[path = "suite/many_layers.rs"]
mod many_layers;
#[path = "suite/min_layer_time.rs"]
mod min_layer_time;
#[path = "suite/modifiers.rs"]
mod modifiers;
#[path = "suite/object_overrides.rs"]
mod object_overrides;
#[path = "suite/open_air_travel.rs"]
mod open_air_travel;
#[path = "suite/part_hold.rs"]
mod part_hold;
#[path = "suite/pipeline_profile.rs"]
mod pipeline_profile;
#[path = "suite/plate.rs"]
mod plate;
#[path = "suite/printer_speeds.rs"]
mod printer_speeds;
#[path = "suite/profile.rs"]
mod profile;
#[path = "suite/region_skin.rs"]
mod region_skin;
#[path = "suite/reinforcement.rs"]
mod reinforcement;
#[path = "suite/retract.rs"]
mod retract;
#[path = "suite/seam.rs"]
mod seam;
#[path = "suite/seam_paint.rs"]
mod seam_paint;
#[path = "suite/short_bridges.rs"]
mod short_bridges;
#[path = "suite/skp_import.rs"]
mod skp_import;
#[path = "suite/slice_beads.rs"]
mod slice_beads;
#[path = "suite/slice_cache.rs"]
mod slice_cache;
#[path = "suite/slice_cube.rs"]
mod slice_cube;
#[path = "suite/solid_infill_speed.rs"]
mod solid_infill_speed;
#[path = "suite/step_load.rs"]
mod step_load;
#[path = "suite/support_edits.rs"]
mod support_edits;
#[path = "suite/support_interface.rs"]
mod support_interface;
#[path = "suite/support_paint.rs"]
mod support_paint;
#[path = "suite/support_stability.rs"]
mod support_stability;
#[path = "suite/surface_pattern.rs"]
mod surface_pattern;
#[path = "suite/tree_foot.rs"]
mod tree_foot;
#[path = "suite/xy_comp.rs"]
mod xy_comp;
